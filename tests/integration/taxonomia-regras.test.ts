import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { importarTaxonomia, listarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { importarRegras, listarRegrasAtivas, listarRegrasNecessitamRevisao } from '../../app/persistence/repositorio-regras.js'
import { obterClassificacao, obterOrigemClassificacao, corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

let tempDir: string
let opened: OpenedDatabase

const TAXONOMIA_SINTETICA = [
  { categoria: 'Alimentação', subcategoria: 'Restaurante' },
  { categoria: 'Alimentação', subcategoria: 'Feira' },
  { categoria: 'Transporte', subcategoria: 'Gasolina' }
]

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-taxonomia-regras-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
    }
  }
})

/** Confirma uma Transacao real de Banco A com a descrição informada — devolve o id da entidade definitiva. */
// Um dia por importação: este teste é de regras, e extratos diferentes no mesmo dia agora aguardam decisão.
let diaDoExtrato = 1
async function confirmarTransacaoComDescricao(db: OpenedDatabase['db'], descricao: string): Promise<number> {
  diaDoExtrato = (diaDoExtrato % 27) + 1
  const linha = [`${String(diaDoExtrato).padStart(2, '0')}/03/2026`, descricao, 'Detalhe Teste', '12345', '-50,00', 'Saída'] as const
  const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linha])
  const processar = criarProcessadorComPersistencia(db)
  await processar(bytes)
  const itens = await buscarItensPropostos(db)
  const itemId = itens[itens.length - 1]!.itemPropostoId
  const resultado = await confirmarItem(db, itemId)
  if (!resultado.confirmado) throw new Error('setup de teste falhou: item não confirmado')
  return resultado.entidadeId
}

describe('taxonomia — seed/import', () => {
  it('import idempotente: reimportar exatamente o mesmo Plano de Contas não duplica entrada', async () => {
    const entradas = [
      { categoria: 'Alimentação', subcategoria: 'Restaurante' },
      { categoria: 'Alimentação', subcategoria: 'Feira' }
    ]
    const primeira = await importarTaxonomia(opened.db, entradas)
    expect(primeira).toEqual({ processadas: 2, inseridas: 2, totalNaTabela: 2 })

    const segunda = await importarTaxonomia(opened.db, entradas)
    expect(segunda).toEqual({ processadas: 2, inseridas: 0, totalNaTabela: 2 })

    expect(await listarTaxonomia(opened.db)).toHaveLength(2)
  })

  it('reimportar sem linha nova NUNCA avança o autoincremento (nem hash do arquivo por engano) — carregar-referencias-aprovadas.ts chama isto a cada abertura do app', async () => {
    const entradas = [
      { categoria: 'Alimentação', subcategoria: 'Restaurante' },
      { categoria: 'Alimentação', subcategoria: 'Feira' }
    ]
    await importarTaxonomia(opened.db, entradas)
    const seqAntes = opened.sqlite.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'categoria_taxonomia'").get() as { seq: number }

    await importarTaxonomia(opened.db, entradas)
    await importarTaxonomia(opened.db, entradas)
    const seqDepois = opened.sqlite.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'categoria_taxonomia'").get() as { seq: number }

    expect(seqDepois.seq).toBe(seqAntes.seq)
  })

  it('import deduplica linhas literalmente repetidas na própria planilha antes de gravar', async () => {
    const resultado = await importarTaxonomia(opened.db, [
      { categoria: 'Casa', subcategoria: 'Energia' },
      { categoria: 'Casa', subcategoria: 'Energia' },
      { categoria: ' Casa ', subcategoria: ' Energia ' } // mesma entrada, espaços nas bordas
    ])
    expect(resultado).toEqual({ processadas: 1, inseridas: 1, totalNaTabela: 1 })
  })
})

describe('regras — seed/import e reconciliação (F3-E §2/§3)', () => {
  beforeEach(async () => {
    await importarTaxonomia(opened.db, TAXONOMIA_SINTETICA)
  })

  it('regra ativa válida entra como ativa e fica disponível para o motor de correspondência', async () => {
    const resultado = await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    expect(resultado).toEqual({ processadas: 1, inseridas: 1, atualizadas: 0, semMudanca: 0, ativas: 1, necessitamRevisao: 0 })

    const ativas = await listarRegrasAtivas(opened.db)
    expect(ativas).toHaveLength(1)
    expect(ativas[0]).toMatchObject({ chaveNormalizada: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante', versao: 1 })
  })

  it('regra fora da taxonomia (categoria inexistente) vira necessita_revisao e não participa da classificação automática', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'xyz', categoria: 'Categoria Inexistente', subcategoria: 'Qualquer' }])
    expect(await listarRegrasAtivas(opened.db)).toHaveLength(0)
    const revisao = await listarRegrasNecessitamRevisao(opened.db)
    expect(revisao).toHaveLength(1)
    expect(revisao[0]).toMatchObject({ palavraChave: 'xyz', motivoRevisao: 'categoria_fora_do_plano' })
  })

  it('placeholder ("Analisar") vira necessita_revisao mesmo com categoria válida', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'desconhecido', categoria: 'Alimentação', subcategoria: 'Analisar' }])
    expect(await listarRegrasAtivas(opened.db)).toHaveLength(0)
    expect((await listarRegrasNecessitamRevisao(opened.db))[0]).toMatchObject({ motivoRevisao: 'placeholder' })
  })

  it('divergência (par categoria/subcategoria fora do Plano) vira necessita_revisao', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'estacionamento x', categoria: 'Alimentação', subcategoria: 'Estacionamento' }])
    expect(await listarRegrasAtivas(opened.db)).toHaveLength(0)
    expect((await listarRegrasNecessitamRevisao(opened.db))[0]).toMatchObject({ motivoRevisao: 'subcategoria_fora_do_plano' })
  })

  it('reimportação idêntica não duplica regra nem incrementa versão', async () => {
    const entradas = [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }]
    await importarRegras(opened.db, entradas)
    const segunda = await importarRegras(opened.db, entradas)
    expect(segunda).toEqual({ processadas: 1, inseridas: 0, atualizadas: 0, semMudanca: 1, ativas: 1, necessitamRevisao: 0 })

    const ativas = await listarRegrasAtivas(opened.db)
    expect(ativas).toHaveLength(1)
    expect(ativas[0]!.versao).toBe(1)
  })

  it('reimportação que muda o estado resolvido (Plano de Contas atualizado) incrementa versão da regra existente, sem duplicar linha', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'milhas x', categoria: 'Investimento', subcategoria: 'Compra de Milhas' }])
    expect(await listarRegrasAtivas(opened.db)).toHaveLength(0) // categoria "Investimento" ainda não existe na taxonomia sintética

    await importarTaxonomia(opened.db, [{ categoria: 'Investimento', subcategoria: 'Compra de Milhas' }])
    const resultado = await importarRegras(opened.db, [{ palavraChave: 'milhas x', categoria: 'Investimento', subcategoria: 'Compra de Milhas' }])
    expect(resultado).toEqual({ processadas: 1, inseridas: 0, atualizadas: 1, semMudanca: 0, ativas: 1, necessitamRevisao: 0 })

    const ativas = await listarRegrasAtivas(opened.db)
    expect(ativas).toHaveLength(1)
    expect(ativas[0]!.versao).toBe(2)
  })
})

describe('classificação automática por regra (F3-E §4/§5) — aplicarClassificacaoPorRegra', () => {
  beforeEach(async () => {
    await importarTaxonomia(opened.db, TAXONOMIA_SINTETICA)
  })

  it('zero matches válidos: não classifica', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    const entidadeId = await confirmarTransacaoComDescricao(opened.db, 'COMPRA MERCADO XYZ')

    const resultado = await aplicarClassificacaoPorRegra(opened.db, entidadeId)
    expect(resultado).toEqual({ tipo: 'nao_aplicado', motivo: 'sem_correspondencia' })
    expect(await obterClassificacao(opened.db, entidadeId)).toMatchObject({ categoria: null, subcategoria: null, versao: 0 })
  })

  it('match único: classifica deterministicamente com origem "regra"', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    const entidadeId = await confirmarTransacaoComDescricao(opened.db, 'PAGAMENTO IFOOD SAO PAULO')

    const resultado = await aplicarClassificacaoPorRegra(opened.db, entidadeId)
    expect(resultado).toEqual({ tipo: 'aplicado', categoria: 'Alimentação', subcategoria: 'Restaurante', tipoEconomico: null, versao: 1 })

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toMatchObject({ categoria: 'Alimentação', subcategoria: 'Restaurante', tipoEconomico: null, carteira: null })

    const origem = await obterOrigemClassificacao(opened.db, entidadeId)
    expect(origem.origem).toBe('regra')
  })

  it('regressão corrigida (auditoria "43,1% -> 29,7%"): "uber" e "uber eats" são keywords de merchant curadas, NENHUMA é contraparte sensível — ambas continuam "ativa"; a colisão é resolvida no motor de correspondência (E2: a decisão mais ESPECÍFICA prevalece; conflito só entre chaves que não se contêm), nunca pela reconciliação apagando as duas', async () => {
    await importarRegras(opened.db, [
      { palavraChave: 'uber', categoria: 'Transporte', subcategoria: 'Gasolina' },
      { palavraChave: 'uber eats', categoria: 'Alimentação', subcategoria: 'Restaurante' }
    ])
    // A 3a passada de `reconciliarRegras` (`contraparte_divergente`) só demove uma chave quando ELA
    // ou a chave colidente está na lista de contrapartes sensíveis (configuração local segura, DPAPI —
    // ver `app/secrets/contrapartes-sensiveis-dev.ts` e) — nunca mais TODAS
    // as chaves ativas entre si. Isso corrige a regressão em que qualquer keyword de merchant legítima
    // (uber, carrefour, atacadao, amazon br, sephora, shein, decathlon, 99) caía em massa só por
    // coincidência de substring com o histórico. Chamada aqui sem terceiro argumento (lista vazia por
    // padrão), então ambas permanecem "ativa" independentemente de qualquer configuração local.
    const ativas = await listarRegrasAtivas(opened.db)
    expect(ativas.map((r) => r.chaveNormalizada).sort()).toEqual(['uber', 'uber eats'])
    expect(await listarRegrasNecessitamRevisao(opened.db)).toEqual([])

    // Política de conflito aprovada (E2, correspondência SELETIVA — `app/domain/correspondencia-seletiva.ts`): quando uma chave CONTÉM a outra
    // ("uber eats" contém "uber"), a decisão mais específica do próprio usuário prevalece. Antes isto era conflito; o conflito continua
    // sendo a resposta para chaves que casam mas NÃO se contêm (testado abaixo) e para texto de transferência (PIX/TED/boleto).
    const entidadeId = await confirmarTransacaoComDescricao(opened.db, 'UBER EATS RESTAURANTE SAO PAULO')
    const resultado = await aplicarClassificacaoPorRegra(opened.db, entidadeId)
    expect(resultado).toEqual({ tipo: 'aplicado', categoria: 'Alimentação', subcategoria: 'Restaurante', tipoEconomico: null, versao: 1 })

    // Um "UBER TRIP" sem "eats" não colide com "uber eats" — classifica normalmente pela regra genérica.
    const entidadeUberSo = await confirmarTransacaoComDescricao(opened.db, 'UBER TRIP SAO PAULO')
    const resultadoUberSo = await aplicarClassificacaoPorRegra(opened.db, entidadeUberSo)
    expect(resultadoUberSo).toEqual({ tipo: 'aplicado', categoria: 'Transporte', subcategoria: 'Gasolina', tipoEconomico: null, versao: 1 })
  })

  it('conflito: duas regras ativas que casam com o texto, alvos distintos e chaves que NÃO se contêm — o motor recusa decidir sozinho', async () => {
    await importarRegras(opened.db, [
      { palavraChave: 'loja alfa', categoria: 'Transporte', subcategoria: 'Gasolina' },
      { palavraChave: 'loja beta', categoria: 'Alimentação', subcategoria: 'Restaurante' }
    ])
    const entidadeId = await confirmarTransacaoComDescricao(opened.db, 'LOJA ALFA E LOJA BETA CENTRO')
    const resultado = await aplicarClassificacaoPorRegra(opened.db, entidadeId)
    expect(resultado).toEqual({ tipo: 'nao_aplicado', motivo: 'conflito' })
    expect(await obterClassificacao(opened.db, entidadeId)).toMatchObject({ categoria: null, subcategoria: null, versao: 0 })
  })

  it('classificação manual existente nunca é sobrescrita silenciosamente por regra automática', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    const entidadeId = await confirmarTransacaoComDescricao(opened.db, 'PAGAMENTO IFOOD SAO PAULO')

    await corrigirClassificacao(opened.db, entidadeId, 0, {
      categoria: { acao: 'definir', valor: 'Transporte' },
      subcategoria: { acao: 'definir', valor: 'Gasolina' }
    })

    const resultado = await aplicarClassificacaoPorRegra(opened.db, entidadeId)
    expect(resultado).toEqual({ tipo: 'nao_aplicado', motivo: 'classificacao_manual_existente' })

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toMatchObject({ categoria: 'Transporte', subcategoria: 'Gasolina', versao: 1 })
  })

  it('reprocessar a mesma entidade com o mesmo match não duplica histórico nem incrementa versão (idempotente)', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    const entidadeId = await confirmarTransacaoComDescricao(opened.db, 'PAGAMENTO IFOOD SAO PAULO')

    const primeira = await aplicarClassificacaoPorRegra(opened.db, entidadeId)
    expect(primeira).toEqual({ tipo: 'aplicado', categoria: 'Alimentação', subcategoria: 'Restaurante', tipoEconomico: null, versao: 1 })

    const segunda = await aplicarClassificacaoPorRegra(opened.db, entidadeId)
    expect(segunda).toEqual({ tipo: 'aplicado', categoria: 'Alimentação', subcategoria: 'Restaurante', tipoEconomico: null, versao: 1 })

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao.versao).toBe(1)
  })

  it('rastreabilidade: qual regra foi usada e a versão dela ficam registradas na classificação', async () => {
    const { inseridas } = await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    expect(inseridas).toBe(1)
    const [regra] = await listarRegrasAtivas(opened.db)
    const entidadeId = await confirmarTransacaoComDescricao(opened.db, 'PAGAMENTO IFOOD SAO PAULO')

    await aplicarClassificacaoPorRegra(opened.db, entidadeId)

    const linha = opened.sqlite
      .prepare('SELECT regra_categorizacao_id, regra_versao_aplicada, origem FROM classificacao_financeira WHERE entidade_definitiva_id = ?')
      .get(entidadeId) as { regra_categorizacao_id: number; regra_versao_aplicada: number; origem: string }
    expect(linha).toEqual({ regra_categorizacao_id: regra!.id, regra_versao_aplicada: regra!.versao, origem: 'regra' })
  })

  it('close/reopen: taxonomia, regras e classificação aplicada por regra permanecem após fechar e reabrir o banco', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    const entidadeId = await confirmarTransacaoComDescricao(opened.db, 'PAGAMENTO IFOOD SAO PAULO')
    await aplicarClassificacaoPorRegra(opened.db, entidadeId)

    const dbPath = path.join(tempDir, 'aureon.db')
    await closeDatabase(opened)
    opened = openDatabase(dbPath)

    expect(await listarTaxonomia(opened.db)).toEqual(expect.arrayContaining(TAXONOMIA_SINTETICA))
    expect(await listarRegrasAtivas(opened.db)).toHaveLength(1)
    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toMatchObject({ categoria: 'Alimentação', subcategoria: 'Restaurante' })
  })
})
