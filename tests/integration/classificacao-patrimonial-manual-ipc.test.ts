import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { aplicarClassificacaoPatrimonialPorRegra } from '../../app/application/classificar-posicao-por-regra.js'
import {
  classificarPosicaoPatrimonialComAprendizadoIpc,
  listarTaxonomiaPatrimonialIpc,
  validarClassificarPatrimonialComAprendizadoInput,
  PayloadClassificacaoPatrimonialInvalidoError
} from '../../app/application/classificacao-patrimonial-manual-ipc.js'
import { obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { importarTaxonomiaPatrimonial } from '../../app/persistence/repositorio-taxonomia-patrimonial.js'
import { construirXpPosicaoSintetico, type LinhaFundoXpSintetica } from '../unit/ingestion/xp-posicao/fixtures.js'
import { construirBtgSintetico, type LinhaFundoSintetica } from '../unit/ingestion/btg/fixtures.js'

/**
 * Itens 10/11/12 do plano de
 * testes da UI: fluxo completo renderer→IPC→application (aqui, chamando as
 * MESMAS funções que `app/main/index.ts` chama nos handlers
 * `patrimonio:classificarComAprendizado`/`patrimonio:taxonomiaListar` — só
 * não atravessa o transporte Electron real, que não adiciona lógica nova
 * além de repassar o payload) e propagação real do aprendizado entre
 * ocorrências, preferindo integração real a mocks (pedido explícito desta
 * fatia).
 */

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-classificacao-patrimonial-ipc-'))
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

const CATEGORIA_FII = 'Renda Variável'
const SUBCATEGORIA_FII = 'Fundo Imobiliário'
const CATEGORIA_RF = 'Renda Fixa'
const SUBCATEGORIA_RF = 'CDB'

async function confirmarPosicaoXp(db: OpenedDatabase['db'], nomeAtivo: string, variacao: string): Promise<number> {
  const linha: LinhaFundoXpSintetica = {
    nomeAtivo,
    valorPosicao: 'R$ 8.021,85',
    percentualAlocacao: '100%',
    rentabilidadeLiquida: '0%',
    rentabilidadeBruta: '0%',
    valorAplicado: 'R$ 5.900,13',
    valorLiquido: 'R$ 7.980,35'
  }
  const bytes = await construirXpPosicaoSintetico({ dataPosicaoBr: variacao, linhasFundo: [linha] })
  await criarProcessadorComPersistencia(db)(bytes)
  const itens = await buscarItensPropostos(db)
  const item = itens[itens.length - 1]!
  const resultado = await confirmarItem(db, item.itemPropostoId)
  if (!resultado.confirmado) throw new Error('setup de teste falhou: item XP não confirmado')
  return resultado.entidadeId
}

async function confirmarPosicaoBtgFundos(db: OpenedDatabase['db'], nomeAtivo: string, variacao: number): Promise<number> {
  const linha: LinhaFundoSintetica = {
    nomeAtivo,
    dataReferencia: new Date(Date.UTC(2026, 2, variacao)),
    saldoLiquidoAnterior: 1023.44,
    quantidadeCotas: 100,
    cotacaoAtual: 10.2907589,
    saldoBruto: 1029.08,
    provisaoIr: 3.65,
    provisaoIof: '-',
    saldoLiquido: 1025.43,
    variacaoNominal: 1.99
  }
  const bytes = await construirBtgSintetico({ incluirPosicao: false, incluirReceita: false, incluirFundos: true, linhasFundos: [linha] })
  await criarProcessadorComPersistencia(db)(bytes)
  const itens = await buscarItensPropostos(db)
  const item = itens[itens.length - 1]!
  const resultado = await confirmarItem(db, item.itemPropostoId)
  if (!resultado.confirmado) throw new Error('setup de teste falhou: item BTG Fundos não confirmado')
  return resultado.entidadeId
}

describe('10) fluxo completo IPC → application: validação + orquestrador + leitura de taxonomia', () => {
  it('valida o payload bruto (como chegaria do renderer), classifica via IPC e reflete no banco real', async () => {
    await importarTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const entidadeId = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')

    const taxonomia = await listarTaxonomiaPatrimonialIpc(opened.db)
    expect(taxonomia).toEqual([{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])

    const payloadBruto: unknown = { entidadeDefinitivaId: entidadeId, versaoEsperada: 0, categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }
    const input = validarClassificarPatrimonialComAprendizadoInput(payloadBruto)
    const resultado = await classificarPosicaoPatrimonialComAprendizadoIpc(opened.db, input)

    expect(resultado).toEqual({ sucesso: true, versao: 1, alterado: true, propagadas: 0 })
    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toMatchObject({ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII, versao: 1 })
  })

  it('payload malformado é rejeitado antes de tocar o banco', () => {
    expect(() => validarClassificarPatrimonialComAprendizadoInput({ entidadeDefinitivaId: 'x', versaoEsperada: 0, categoria: 'a', subcategoria: 'b' })).toThrow(
      PayloadClassificacaoPatrimonialInvalidoError
    )
    expect(() => validarClassificarPatrimonialComAprendizadoInput({ entidadeDefinitivaId: 1, versaoEsperada: 0, categoria: '', subcategoria: 'b' })).toThrow(
      PayloadClassificacaoPatrimonialInvalidoError
    )
  })

  it('conflito de versão devolve o mesmo contrato de erro que a UI consome, sem lançar exceção', async () => {
    await importarTaxonomiaPatrimonial(opened.db, [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])
    const entidadeId = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    await classificarPosicaoPatrimonialComAprendizadoIpc(opened.db, { entidadeDefinitivaId: entidadeId, versaoEsperada: 0, categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII })

    const resultado = await classificarPosicaoPatrimonialComAprendizadoIpc(opened.db, {
      entidadeDefinitivaId: entidadeId,
      versaoEsperada: 0,
      categoria: CATEGORIA_RF,
      subcategoria: SUBCATEGORIA_RF
    })
    expect(resultado).toEqual({ sucesso: false, motivo: 'conflito_versao', mensagem: 'Esta posição foi alterada em outro lugar. Atualize os dados e tente novamente.' })
  })

  it('categoria fora da taxonomia devolve erro tipado, nunca lança exceção crua para a UI', async () => {
    const entidadeId = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    const resultado = await classificarPosicaoPatrimonialComAprendizadoIpc(opened.db, {
      entidadeDefinitivaId: entidadeId,
      versaoEsperada: 0,
      categoria: 'Categoria Inventada',
      subcategoria: 'Sub Inventada'
    })
    expect(resultado).toEqual({ sucesso: false, motivo: 'invalido', mensagem: 'Categoria/Subcategoria inválida.' })
  })
})

describe('11) nova ocorrência equivalente posteriormente recebe a regra aprendida (integração real, sem mock)', () => {
  it('classificar via IPC uma posição XP e depois confirmar OUTRA com o mesmo nome propaga automaticamente', async () => {
    await importarTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const entidadeA = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    const resultado = await classificarPosicaoPatrimonialComAprendizadoIpc(opened.db, {
      entidadeDefinitivaId: entidadeA,
      versaoEsperada: 0,
      categoria: CATEGORIA_FII,
      subcategoria: SUBCATEGORIA_FII
    })
    expect(resultado.sucesso).toBe(true)

    const entidadeB = await confirmarPosicaoXp(opened.db, 'Nome X', '30/04/2026')
    const aplicado = await aplicarClassificacaoPatrimonialPorRegra(opened.db, entidadeB)
    expect(aplicado).toMatchObject({ tipo: 'aplicado', categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII, origem: 'manual_aprendida' })
  })
})

describe('12) mesmo nome em outra origem continua sem receber a regra (integração real, sem mock)', () => {
  it('classificar via IPC uma posição XP não propaga para uma posição BTG Fundos com o mesmo nome', async () => {
    await importarTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const entidadeXp = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    await classificarPosicaoPatrimonialComAprendizadoIpc(opened.db, {
      entidadeDefinitivaId: entidadeXp,
      versaoEsperada: 0,
      categoria: CATEGORIA_FII,
      subcategoria: SUBCATEGORIA_FII
    })

    const entidadeBtgFundos = await confirmarPosicaoBtgFundos(opened.db, 'Nome X', 31)
    const aplicado = await aplicarClassificacaoPatrimonialPorRegra(opened.db, entidadeBtgFundos)
    expect(aplicado).toEqual({ tipo: 'nao_aplicado', motivo: 'sem_correspondencia' })
    expect((await obterClassificacao(opened.db, entidadeBtgFundos)).categoria).toBeNull()
  })
})

describe('13) a decisão sobre um ativo recorrente alcança as posições iguais JÁ importadas e ainda sem classificação', () => {
  const classificar = (id: number, versaoEsperada = 0, categoria = CATEGORIA_FII, subcategoria = SUBCATEGORIA_FII) =>
    classificarPosicaoPatrimonialComAprendizadoIpc(opened.db, { entidadeDefinitivaId: id, versaoEsperada, categoria, subcategoria })

  it('outros meses do MESMO ativo recebem a regra (com proveniência de aprendizado); outro ativo, outra origem e decisão manual diferente ficam como estão', async () => {
    await importarTaxonomiaPatrimonial(opened.db, [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])
    const fev = await confirmarPosicaoXp(opened.db, 'Nome X', '28/02/2026')
    const mar = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    const abr = await confirmarPosicaoXp(opened.db, 'Nome X', '30/04/2026')
    const outroAtivo = await confirmarPosicaoXp(opened.db, 'Nome Y', '31/03/2026')
    const outraOrigem = await confirmarPosicaoBtgFundos(opened.db, 'Nome X', 31)
    // uma ocorrência que o usuário já decidiu DIFERENTE (manual) antes da regra existir
    const jaDecidida = await confirmarPosicaoXp(opened.db, 'Nome X', '31/01/2026')
    await opened.db.transaction().execute((trx) => import('../../app/persistence/repositorio-classificacao.js').then((m) => m.aplicarCorrecaoClassificacaoNaTransacao(trx, jaDecidida, 0, { categoria: { acao: 'definir', valor: CATEGORIA_RF }, subcategoria: { acao: 'definir', valor: SUBCATEGORIA_RF } })))

    const r = await classificar(mar)
    expect(r).toMatchObject({ sucesso: true, propagadas: 2 }) // fev e abr

    for (const id of [fev, abr]) {
      expect(await obterClassificacao(opened.db, id)).toMatchObject({ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII })
      const linha = opened.sqlite.prepare('SELECT origem, regra_aprendida_patrimonial_id AS r FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id) as { origem: string; r: number | null }
      expect(linha.origem).toBe('manual')
      expect(linha.r).not.toBeNull()
    }
    expect((await obterClassificacao(opened.db, outroAtivo)).categoria).toBeNull()
    expect((await obterClassificacao(opened.db, outraOrigem)).categoria).toBeNull()
    expect(await obterClassificacao(opened.db, jaDecidida)).toMatchObject({ categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF })
  })

  it('é idempotente: reclassificar a mesma posição não reclassifica nada além do que já foi propagado', async () => {
    await importarTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const a = await confirmarPosicaoXp(opened.db, 'Nome X', '28/02/2026')
    const b = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    expect(await classificar(a)).toMatchObject({ propagadas: 1 })
    const v = (await obterClassificacao(opened.db, b)).versao
    expect(await classificar(a, 1)).toMatchObject({ sucesso: true, propagadas: 0 })
    expect((await obterClassificacao(opened.db, b)).versao).toBe(v)
  })
})
