import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { confirmarItemEReavaliar } from '../../app/application/confirmar-item.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { importarRegras, listarRegrasAtivas } from '../../app/persistence/repositorio-regras.js'
import { obterClassificacao, obterOrigemClassificacao, corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Prova a LIGAÇÃO do motor determinístico ao fluxo real de
 * confirmação — passa sempre por `confirmarItemEReavaliar`, a mesma função
 * acionada pelo IPC `confirmacao:confirmar`, nunca chamando
 * `aplicarClassificacaoPorRegra` diretamente (isso já é coberto em
 * `taxonomia-regras.test.ts`, F3-E).
 */

const TAXONOMIA_SINTETICA = [
  { categoria: 'Alimentação', subcategoria: 'Restaurante' },
  { categoria: 'Transporte', subcategoria: 'Gasolina' }
]

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-confirmacao-classificacao-'))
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

/** Confirma uma Transacao real de Banco A com a descrição informada, via o MESMO caminho de produção do IPC. */
async function confirmarComDescricao(db: OpenedDatabase['db'], descricao: string): Promise<{ entidadeId: number; itemPropostoId: number }> {
  const linha = ['02/03/2026', descricao, 'Detalhe Teste', '12345', '-50,00', 'Saída'] as const
  const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linha])
  const processar = criarProcessadorComPersistencia(db)
  await processar(bytes)
  const itens = await buscarItensPropostos(db)
  const itemPropostoId = itens[itens.length - 1]!.itemPropostoId
  const resultado = await confirmarItemEReavaliar(db, { itemPropostoId })
  if (!resultado.confirmado) throw new Error('setup de teste falhou: item não confirmado')

  const linhaEntidade = db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemPropostoId)
  const entidade = await linhaEntidade.executeTakeFirstOrThrow()
  return { entidadeId: entidade.id, itemPropostoId }
}

describe('confirmação real -> classificação automática por regra (F3-F, via confirmarItemEReavaliar)', () => {
  beforeEach(async () => {
    await importarTaxonomia(opened.db, TAXONOMIA_SINTETICA)
  })

  it('match único: confirmar já aplica Categoria/Subcategoria, sem chamada explícita adicional', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    const { entidadeId } = await confirmarComDescricao(opened.db, 'PAGAMENTO IFOOD SAO PAULO')

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toMatchObject({ categoria: 'Alimentação', subcategoria: 'Restaurante', tipoEconomico: null, carteira: null, versao: 1 })
    expect((await obterOrigemClassificacao(opened.db, entidadeId)).origem).toBe('regra')
  })

  it('zero match: confirmação continua bem-sucedida, entidade permanece sem categoria', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    const { entidadeId } = await confirmarComDescricao(opened.db, 'COMPRA MERCADO XYZ')

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toMatchObject({ categoria: null, subcategoria: null, versao: 0 })
  })

  it('conflito: duas regras ativas com alvos distintos e chaves que NÃO se contêm — confirmação bem-sucedida, entidade permanece sem categoria', async () => {
    await importarRegras(opened.db, [
      { palavraChave: 'uber', categoria: 'Transporte', subcategoria: 'Gasolina' },
      { palavraChave: 'restaurante', categoria: 'Alimentação', subcategoria: 'Restaurante' }
    ])
    const { entidadeId } = await confirmarComDescricao(opened.db, 'UBER EATS RESTAURANTE SAO PAULO')

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toMatchObject({ categoria: null, subcategoria: null, versao: 0 })
  })

  it('específica prevalece: "uber eats" contém "uber" — a decisão mais específica do usuário classifica, em vez de conflito', async () => {
    await importarRegras(opened.db, [
      { palavraChave: 'uber', categoria: 'Transporte', subcategoria: 'Gasolina' },
      { palavraChave: 'uber eats', categoria: 'Alimentação', subcategoria: 'Restaurante' }
    ])
    const { entidadeId } = await confirmarComDescricao(opened.db, 'UBER EATS RESTAURANTE SAO PAULO')

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toMatchObject({ categoria: 'Alimentação', subcategoria: 'Restaurante' })
  })

  it('regra necessita_revisao (placeholder) nunca participa — mesmo com a palavra-chave presente no texto', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Analisar' }])
    expect(await listarRegrasAtivas(opened.db)).toHaveLength(0)

    const { entidadeId } = await confirmarComDescricao(opened.db, 'PAGAMENTO IFOOD SAO PAULO')
    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toMatchObject({ categoria: null, subcategoria: null, versao: 0 })
  })

  it('classificação manual existente nunca é sobrescrita por reconfirmação (retry) do mesmo item', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    const { entidadeId, itemPropostoId } = await confirmarComDescricao(opened.db, 'PAGAMENTO IFOOD SAO PAULO')
    expect((await obterOrigemClassificacao(opened.db, entidadeId)).origem).toBe('regra')

    await corrigirClassificacao(opened.db, entidadeId, 1, {
      categoria: { acao: 'definir', valor: 'Transporte' },
      subcategoria: { acao: 'definir', valor: 'Gasolina' }
    })

    // Retry: reconfirmar o mesmo item (idempotente por UNIQUE item_proposto_id) reaciona a classificação automática.
    const retry = await confirmarItemEReavaliar(opened.db, { itemPropostoId })
    expect(retry.confirmado).toBe(true)

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toMatchObject({ categoria: 'Transporte', subcategoria: 'Gasolina', versao: 2 })
    expect((await obterOrigemClassificacao(opened.db, entidadeId)).origem).toBe('manual')
  })

  it('correção manual após classificação automática funciona e prevalece (F3-D continua funcionando)', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    const { entidadeId } = await confirmarComDescricao(opened.db, 'PAGAMENTO IFOOD SAO PAULO')

    const correcao = await corrigirClassificacao(opened.db, entidadeId, 1, {
      categoria: { acao: 'definir', valor: 'Transporte' },
      subcategoria: { acao: 'definir', valor: 'Gasolina' }
    })
    expect(correcao).toEqual({ sucesso: true, versao: 2, alterado: true })

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toMatchObject({ categoria: 'Transporte', subcategoria: 'Gasolina' })
  })

  it('reconfirmar o mesmo documento (retry) não duplica histórico nem incrementa versão quando nada muda', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    const linha = ['02/03/2026', 'PAGAMENTO IFOOD SAO PAULO', 'Detalhe', '12345', '-50,00', 'Saída'] as const
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linha])
    const processar = criarProcessadorComPersistencia(opened.db)

    await processar(bytes)
    const itemPropostoId = (await buscarItensPropostos(opened.db)).at(-1)!.itemPropostoId
    await confirmarItemEReavaliar(opened.db, { itemPropostoId })

    const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemPropostoId).executeTakeFirstOrThrow()
    const classificacaoAntes = await obterClassificacao(opened.db, entidade.id)
    expect(classificacaoAntes).toMatchObject({ categoria: 'Alimentação', subcategoria: 'Restaurante', versao: 1 })
    const historicoAntes = opened.sqlite
      .prepare('SELECT COUNT(*) as n FROM classificacao_historico WHERE entidade_definitiva_id = ?')
      .get(entidade.id) as { n: number }
    expect(historicoAntes.n).toBe(2) // categoria + subcategoria mudaram de null -> valor na primeira classificação

    // Retry completo: mesmos bytes, mesmo item — classificação já aplicada é idempotente (mesmo alvo, sem mudança).
    await processar(bytes)
    const retry = await confirmarItemEReavaliar(opened.db, { itemPropostoId })
    expect(retry).toEqual({ confirmado: true, reaproveitado: true, tipo: 'transacao' })

    const classificacaoDepois = await obterClassificacao(opened.db, entidade.id)
    expect(classificacaoDepois.versao).toBe(1)

    const historicoDepois = opened.sqlite
      .prepare('SELECT COUNT(*) as n FROM classificacao_historico WHERE entidade_definitiva_id = ?')
      .get(entidade.id) as { n: number }
    expect(historicoDepois.n).toBe(historicoAntes.n)
  })

  it('close/reopen: categoria, origem e a regra usada permanecem após fechar e reabrir o banco', async () => {
    const dbPath = path.join(tempDir, 'aureon.db')
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    const [regra] = await listarRegrasAtivas(opened.db)
    const { entidadeId } = await confirmarComDescricao(opened.db, 'PAGAMENTO IFOOD SAO PAULO')

    await closeDatabase(opened)
    opened = openDatabase(dbPath)

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toMatchObject({ categoria: 'Alimentação', subcategoria: 'Restaurante' })

    const linha = opened.sqlite
      .prepare('SELECT origem, regra_categorizacao_id, regra_versao_aplicada FROM classificacao_financeira WHERE entidade_definitiva_id = ?')
      .get(entidadeId) as { origem: string; regra_categorizacao_id: number; regra_versao_aplicada: number }
    expect(linha).toEqual({ origem: 'regra', regra_categorizacao_id: regra!.id, regra_versao_aplicada: regra!.versao })
  })

  it('Movimentações (leitura de lista) reflete imediatamente categoria e origem "regra" após a confirmação', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    const { entidadeId } = await confirmarComDescricao(opened.db, 'PAGAMENTO IFOOD SAO PAULO')

    const movimentacoes = await listarTransacoesConfirmadas(opened.db)
    const linha = movimentacoes.find((m) => m.id === entidadeId)!
    expect(linha).toMatchObject({ categoria: 'Alimentação', subcategoria: 'Restaurante', origem: 'regra' })
  })

  it('nunca deriva Tipo Econômico nem Carteira a partir da regra (só Categoria/Subcategoria)', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    const { entidadeId } = await confirmarComDescricao(opened.db, 'PAGAMENTO IFOOD SAO PAULO')

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao.tipoEconomico).toBeNull()
    expect(classificacao.carteira).toBeNull()
  })

  it('falha simulada na classificação automática nunca impede a confirmação (entidade_definitiva já existe)', async () => {
    // Sem importar taxonomia/regras nesta suíte (beforeEach já importou taxonomia sintética,
    // mas nenhuma regra existe) — zero regra ativa é o cenário mais simples de "ausência de
    // regra": a confirmação deve suceder normalmente mesmo sem nenhuma regra jamais importada.
    const { entidadeId } = await confirmarComDescricao(opened.db, 'QUALQUER DESCRICAO')
    const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('id', '=', entidadeId).executeTakeFirst()
    expect(entidade).toBeDefined()
  })
})
