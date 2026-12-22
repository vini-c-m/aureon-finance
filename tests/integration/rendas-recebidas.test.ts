import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { listarPeriodosRendasRecebidas, obterRendasRecebidasMensal } from '../../app/application/rendas-recebidas.js'
import {
  CONTA_SINTETICA_A,
  CONTA_SINTETICA_B,
  construirBtgSintetico,
  linhasExtratoContaCorrente,
  type MovimentoExtratoSintetico
} from '../unit/ingestion/btg/fixtures.js'

/**
 * Meus Proventos — aplicação analítica
 * sobre o fato único extraído da Conta Corrente e filtrado pela vigência.
 * Fixtures 100% sintéticas.
 */

const CHAVE = new Uint8Array(32).fill(7)
const DIV = 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'
const JCP = 'JUROS S/ CAPITAL - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'
const FII = 'RENDIMENTOS - À VISTA s/ FII TESTE    CI - TSTF11'
const FII_SEM_TICKER = 'RENDIMENTO - FUNDO TESTE FII - CETIP'
const FUNDO = {
  nomeAtivo: 'FUNDO TESTE FII RESP LIMITADA - Classe CNPJ: 00.000.000/0001-00',
  dataReferencia: new Date(Date.UTC(2026, 4, 31)),
  saldoLiquidoAnterior: 10,
  quantidadeCotas: 1,
  cotacaoAtual: 1,
  saldoBruto: 1,
  provisaoIr: '-' as const,
  provisaoIof: '-' as const,
  saldoLiquido: 1,
  variacaoNominal: 1
}

let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-rendas-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const br = (i: string) => `${i.slice(8, 10)}/${i.slice(5, 7)}/${i.slice(2, 4)}`
interface Extrato {
  ini: string
  fim: string
  emitido: string
  abertura: number
  movimentos: MovimentoExtratoSintetico[]
  conta?: typeof CONTA_SINTETICA_A
  comFundo?: boolean
  transitoValor?: number
}
async function bytesDo(e: Extrato) {
  return construirBtgSintetico({
    incluirReceita: e.transitoValor !== undefined,
    linhasTransito: e.transitoValor !== undefined ? [{ data: new Date(Date.UTC(2026, 4, 20)), descricao: 'DIVIDENDOS - EMPRESA TESTE ON NM', valor: e.transitoValor }] : undefined,
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: e.ini, fim: e.fim }, e.abertura, e.movimentos),
    incluirFundos: e.comFundo ?? false,
    linhasFundos: e.comFundo ? [FUNDO] : undefined,
    capa: { ...(e.conta ?? CONTA_SINTETICA_A), periodoInicio: br(e.ini), periodoFim: br(e.fim), emitidoEm: e.emitido }
  })
}
const processador = (db = opened) => criarProcessadorComPersistencia(db.db, { chaveIdentidadeConta: CHAVE })
async function importar(e: Extrato, db = opened) {
  await processador(db)(await bytesDo(e))
}

const MAIO: Extrato = {
  ini: '2026-05-01',
  fim: '2026-05-31',
  emitido: '01/06/26 09:00',
  abertura: 100,
  comFundo: true,
  movimentos: [
    { data: '2026-05-05', descricao: DIV, valor: 10.1 },
    { data: '2026-05-10', descricao: JCP, valor: 20.2 },
    { data: '2026-05-12', descricao: FII, valor: 0.05 },
    { data: '2026-05-15', descricao: FII_SEM_TICKER, valor: 9.5 },
    { data: '2026-05-20', descricao: 'TAXA REMUNERAÇÃO - BTC TEST3', valor: 4 }, // aluguel: fora desta fatia
    { data: '2026-05-21', descricao: 'REEMBOLSO DE CUSTÓDIA REMUNERADA - ALUGUEL', valor: 0.01 } // fora desta fatia
  ]
}

async function mes(ano: number, m: number, db = opened) {
  return obterRendasRecebidasMensal(db.db, { ano, mes: m })
}

describe('rendas recebidas — consulta analítica sobre o fato único vigente', () => {
  it('Dividendos+JCP agrupados (naturezas preservadas), FII separado, soma exata em centavos, aluguel/reembolso fora', async () => {
    await importar(MAIO)
    const r = await mes(2026, 5)
    if (r.estado !== 'disponivel') return expect.fail(`esperava disponivel, veio ${r.estado}`)
    expect(r.totalRecebido).toBe('39.85') // 10.10 + 20.20 + 0.05 + 9.50, sem erro de float; aluguel e reembolso ignorados
    expect(r.quantidade).toBe(4)
    expect(r.gruposContemplados).toEqual(['Dividendos', 'RendimentosFii', 'RendimentosAcoes']) // o total NÃO contempla Aluguel/Reembolso (fora desta fatia); D9: Rendimentos de ações é rubrica própria
    expect(r.porGrupo.map((g) => [g.grupo, g.total])).toEqual([
      ['Dividendos', '30.30'],
      ['RendimentosFii', '9.55']
    ])
    expect(r.porGrupo[0]!.porNatureza.map((n) => [n.natureza, n.total])).toEqual([
      ['Dividendo', '10.10'],
      ['JurosSobreCapital', '20.20']
    ])
    expect(r.rendas.map((x) => x.natureza)).toEqual(['Dividendo', 'JurosSobreCapital', 'RendimentoFii', 'RendimentoFii'])
    expect(r.processamentoDesatualizado).toBe(false)
    expect(r.cobertura).toEqual({ estado: 'completa', contasConhecidas: 1, contasComCoberturaCompleta: 1 })
  })

  it('por ativo: ticker quando extraído; FII sem ticker explicitamente representado pela identificação textual, sem inferência', async () => {
    await importar(MAIO)
    const r = await mes(2026, 5)
    if (r.estado !== 'disponivel') return expect.fail('esperava disponivel')
    expect(r.porAtivo.map((a) => [a.ativo, a.total])).toEqual([
      [{ tipo: 'ticker', ticker: 'TEST3' }, '30.30'],
      [{ tipo: 'sem-ticker', identificacao: FII_SEM_TICKER }, '9.50'],
      [{ tipo: 'ticker', ticker: 'TSTF11' }, '0.05']
    ])
  })

  it('períodos disponíveis vêm só das datas reais dos créditos (sem mês intermediário); mês sem cobertura é ausência, não zero', async () => {
    await importar(MAIO)
    await importar({ ini: '2026-07-01', fim: '2026-07-31', emitido: '01/08/26 09:00', abertura: 500, movimentos: [{ data: '2026-07-03', descricao: DIV, valor: 1 }] })
    const p = await listarPeriodosRendasRecebidas(opened.db)
    expect(p).toEqual({ estado: 'disponivel', periodos: [{ ano: 2026, mes: 5 }, { ano: 2026, mes: 7 }], processamentoDesatualizado: false })
    expect(await mes(2026, 6)).toMatchObject({ estado: 'ausente', motivo: 'periodo-fora-da-cobertura', periodosDisponiveis: [{ ano: 2026, mes: 5 }, { ano: 2026, mes: 7 }] })
  })

  it('mês com cobertura COMPLETA e sem crédito é um zero legítimo; cobertura parcial sem crédito é ausência', async () => {
    await importar({ ...MAIO, movimentos: [{ data: '2026-05-05', descricao: DIV, valor: 1 }] })
    await importar({ ini: '2026-06-01', fim: '2026-06-30', emitido: '01/07/26 09:00', abertura: 101, movimentos: [{ data: '2026-06-04', descricao: 'PIX SINTETICO', valor: 3 }] })
    const zero = await mes(2026, 6)
    expect(zero).toMatchObject({ estado: 'disponivel', totalRecebido: '0.00', quantidade: 0, porGrupo: [], porAtivo: [], rendas: [] })

    // Segunda conta só cobre Maio: Junho fica parcial → sem renda NÃO é R$ 0,00.
    await importar({ ...MAIO, conta: CONTA_SINTETICA_B, emitido: '02/06/26 09:00', comFundo: false, movimentos: [{ data: '2026-05-06', descricao: DIV, valor: 2 }] })
    expect(await mes(2026, 6)).toMatchObject({ estado: 'ausente', motivo: 'sem-renda-com-cobertura-parcial' })
  })

  it('documento SUBSTITUÍDO nunca participa; só a emissão vigente conta', async () => {
    await importar({ ...MAIO, movimentos: [{ data: '2026-05-05', descricao: DIV, valor: 10 }] })
    await importar({ ...MAIO, emitido: '16/06/26 14:47', movimentos: [{ data: '2026-05-05', descricao: DIV, valor: 11 }] })
    const r = await mes(2026, 5)
    expect(r).toMatchObject({ estado: 'disponivel', totalRecebido: '11.00', quantidade: 1 })
  })

  it('documento em CONFLITO nunca participa', async () => {
    await importar({ ...MAIO, ini: '2026-05-01', fim: '2026-05-25', movimentos: [{ data: '2026-05-05', descricao: DIV, valor: 10 }] })
    await importar({ ini: '2026-05-17', fim: '2026-05-30', emitido: '16/06/26 10:00', abertura: 110, movimentos: [{ data: '2026-05-20', descricao: DIV, valor: 500 }] })
    const r = await mes(2026, 5)
    expect(r).toMatchObject({ estado: 'disponivel', totalRecebido: '10.00', quantidade: 1 })
    if (r.estado === 'disponivel') expect(r.cobertura.estado).toBe('parcial') // 26–31/05 ficaram sem cobertura vigente
  })

  it('duas contas vigentes contribuem sem se confundir; lançamentos idênticos em contas diferentes são fatos distintos', async () => {
    const igual: MovimentoExtratoSintetico[] = [{ data: '2026-05-05', descricao: DIV, valor: 10 }]
    await importar({ ...MAIO, movimentos: igual, comFundo: false })
    await importar({ ...MAIO, conta: CONTA_SINTETICA_B, emitido: '02/06/26 09:00', movimentos: igual, comFundo: false })
    const r = await mes(2026, 5)
    expect(r).toMatchObject({ estado: 'disponivel', totalRecebido: '20.00', quantidade: 2 })
    if (r.estado === 'disponivel') expect(r.cobertura).toMatchObject({ estado: 'completa', contasConhecidas: 2 })
  })

  it('processamento desatualizado é sinalizado no mês e na renda', async () => {
    await importar(MAIO)
    opened.sqlite.exec("UPDATE documento_processamento SET processamento_versao = 1 WHERE formato = 'btg' AND capacidade = 'renda-recebida'")
    const r = await mes(2026, 5)
    if (r.estado !== 'disponivel') return expect.fail('esperava disponivel')
    expect(r.processamentoDesatualizado).toBe(true)
    expect(r.rendas.every((x) => x.processamentoDesatualizado)).toBe(true)
    expect((await listarPeriodosRendasRecebidas(opened.db))).toMatchObject({ estado: 'disponivel', processamentoDesatualizado: true })
  })

  it('identidade de conta bloqueada é estado explícito — nunca lista vazia nem R$ 0,00', async () => {
    await importar(MAIO)
    opened.sqlite.exec('DELETE FROM identidade_conta_referencia')
    expect(await mes(2026, 5)).toEqual({ estado: 'identidade-bloqueada', motivo: 'sem-referencia' })
    expect(await listarPeriodosRendasRecebidas(opened.db)).toEqual({ estado: 'identidade-bloqueada', motivo: 'sem-referencia' })
    opened.sqlite.exec("INSERT INTO identidade_conta_referencia (id, kcv, estado, criado_em, atualizado_em) VALUES (1, 'x', 'bloqueado', 'a', 'a')")
    expect(await mes(2026, 5)).toEqual({ estado: 'identidade-bloqueada', motivo: 'bloqueado' })
  })

  it('sem nenhum extrato vigente: ausência explícita (banco vazio)', async () => {
    expect(await mes(2026, 5)).toEqual({ estado: 'ausente', motivo: 'sem-extrato-vigente', periodo: { ano: 2026, mes: 5 }, periodosDisponiveis: [] })
    expect(await listarPeriodosRendasRecebidas(opened.db)).toEqual({ estado: 'ausente', periodos: [] })
  })

  it('Valores em Trânsito (legado, pendência) nunca entra no total recebido', async () => {
    await importar({ ...MAIO, movimentos: [{ data: '2026-05-05', descricao: DIV, valor: 10 }], transitoValor: 99999 })
    expect(await mes(2026, 5)).toMatchObject({ estado: 'disponivel', totalRecebido: '10.00', quantidade: 1 })
  })

  it('determinismo: o resultado independe da ordem de importação', async () => {
    const extratos: Extrato[] = [
      MAIO,
      { ini: '2026-06-01', fim: '2026-06-30', emitido: '01/07/26 09:00', abertura: 150, movimentos: [{ data: '2026-06-03', descricao: JCP, valor: 7 }] },
      { ...MAIO, conta: CONTA_SINTETICA_B, emitido: '02/06/26 09:00', comFundo: false, movimentos: [{ data: '2026-05-06', descricao: DIV, valor: 2 }] }
    ]
    const outro = openDatabase(path.join(tempDir, 'outro.db'))
    try {
      for (const e of extratos) await importar(e)
      for (const e of [...extratos].reverse()) await importar(e, outro)
      for (const m of [4, 5, 6, 7]) expect(await mes(2026, m, outro)).toEqual(await mes(2026, m))
      expect(await listarPeriodosRendasRecebidas(outro.db)).toEqual(await listarPeriodosRendasRecebidas(opened.db))
    } finally {
      await closeDatabase(outro)
    }
  })
})
