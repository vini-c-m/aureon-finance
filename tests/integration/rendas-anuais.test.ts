import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterRendasAnuais, validarAnoRendas } from '../../app/application/rendas-anuais.js'
import { CONTA_SINTETICA_A, CONTA_SINTETICA_B, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'
import { construirOperacoesFinalizadasSintetico } from '../unit/ingestion/operacoes-finalizadas/fixtures.js'

/**
 * Rendimentos por tipo e por ano: leitura composta sobre os fatos únicos (proventos recebidos vigentes + Resultado Realizado do snapshot
 * vigente). Sintético. Cobre ausência ≠ zero, ano parcial, aluguel fora do total e as limitações explícitas dos tipos sem regra/fonte.
 */
const CHAVE = new Uint8Array(32).fill(7)
const DIV = 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'
const JCP = 'JUROS S/ CAPITAL - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'
const FII = 'RENDIMENTOS - À VISTA s/ FII TESTE    CI - TSTF11'

let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-rendas-anuais-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      // Windows pode manter o handle por instantes; pasta descartável.
    }
  }
})

const br = (i: string) => `${i.slice(8, 10)}/${i.slice(5, 7)}/${i.slice(2, 4)}`
async function importarExtrato(ini: string, fim: string, movimentos: Array<{ data: string; descricao: string; valor: number }>, emitidoEm = '01/07/26 09:00') {
  const bytes = await construirBtgSintetico({
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: ini, fim }, 100, movimentos),
    capa: { ...CONTA_SINTETICA_A, periodoInicio: br(ini), periodoFim: br(fim), emitidoEm }
  })
  await criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })(bytes)
}
const tipo = (r: Awaited<ReturnType<typeof obterRendasAnuais>>, t: string) => r.tipos.find((x) => x.tipo === t)!

describe('Rendimentos por ano — integração', () => {
  it('sem nenhum dado: sem ano, os sete tipos com estado e motivo, nada de zero', async () => {
    const r = await obterRendasAnuais(opened.db, null)
    expect(r).toMatchObject({ ano: null, anosDisponiveis: [], proventos: { estado: 'ausente' }, resultadoRealizado: { vigente: false } })
    expect(r.tipos.map((t) => t.tipo)).toEqual(['RendimentosFii', 'Dividendos', 'AluguelAcoes', 'RendaOpcoes', 'RendaAcoesBrasil', 'RendaAcoesInternacionais', 'RendaCripto'])
    expect(r.tipos.every((t) => t.total === null)).toBe(true)
    expect(tipo(r, 'Dividendos')).toMatchObject({ estado: 'indisponivel' })
  })

  it('ano parcial: soma dos créditos identificados, cobertura declarada, aluguel e reembolso fora do total', async () => {
    await importarExtrato('2026-05-01', '2026-05-31', [
      { data: '2026-05-05', descricao: DIV, valor: 10.1 },
      { data: '2026-05-10', descricao: JCP, valor: 20.2 },
      { data: '2026-05-12', descricao: FII, valor: 0.05 },
      { data: '2026-05-20', descricao: 'TAXA REMUNERAÇÃO - BTC TEST3', valor: 4 },
      { data: '2026-05-21', descricao: 'REEMBOLSO DE CUSTÓDIA REMUNERADA - ALUGUEL', valor: 0.01 }
    ])
    const r = await obterRendasAnuais(opened.db, null)
    expect(r.ano).toBe(2026)
    expect(tipo(r, 'Dividendos')).toMatchObject({ estado: 'parcial', total: '30.30' })
    expect(tipo(r, 'Dividendos').motivo).toContain('1 de 12 meses')
    expect(tipo(r, 'RendimentosFii')).toMatchObject({ estado: 'parcial', total: '0.05' })
    if (r.proventos.estado !== 'disponivel') return expect.fail('esperava disponivel')
    expect(r.proventos).toMatchObject({ total: '30.35', quantidade: 3, anoCompleto: false, mesesComCoberturaCompleta: 1 })
    expect(r.proventos.meses[0]).toMatchObject({ mes: 1, estado: 'sem-cobertura', total: null })
    expect(r.proventos.meses[4]).toMatchObject({ mes: 5, estado: 'com-renda', total: '30.35' })
    expect(JSON.stringify(r.proventos)).not.toContain('BTC') // o aluguel não vaza para a leitura
  })

  it('Opções, Ações Brasil, Internacionais e Cripto: nenhum valor, com o motivo de cada limitação; Aluguel Ações mostra zero legítimo do mês coberto (Pacote 4 ETAPA 3 — já não é bloqueado)', async () => {
    await importarExtrato('2026-05-01', '2026-05-31', [{ data: '2026-05-05', descricao: DIV, valor: 10 }])
    const r = await obterRendasAnuais(opened.db, 2026)
    // Mês de maio tem extrato vigente e nenhuma linha de Aluguel Ações: zero legítimo (nunca bloqueado por falta de
    // evidência) — bloqueio por atribuição por ativo é uma limitação diferente, não afeta o líquido agregado.
    expect(tipo(r, 'AluguelAcoes')).toMatchObject({ estado: 'parcial', total: '0.00' })
    for (const t of ['RendaOpcoes', 'RendaAcoesBrasil']) {
      expect(tipo(r, t)).toMatchObject({ estado: 'mapeamento-pendente', total: null })
      //  (auditoria final de 10/11/2026): o motivo continua dizendo QUAL definição falta, agora em linguagem comum — a sigla interna da pendência saiu do texto de tela.
      expect(tipo(r, t).motivo).toMatch(/ainda falta definir com você quais tipos de operação do documento pertencem a ela/)
      expect(tipo(r, t).motivo).not.toMatch(/\bP\d\b|\bdocs?\s+\d+/)
    }
    expect(tipo(r, 'RendaAcoesInternacionais')).toMatchObject({ estado: 'sem-fonte', total: null })
    expect(tipo(r, 'RendaCripto')).toMatchObject({ estado: 'sem-fonte', total: null })
  })

  it('ano coberto inteiro sem crédito de um grupo: zero legítimo e estado "disponivel"', async () => {
    await importarExtrato('2026-01-01', '2026-12-31', [{ data: '2026-03-10', descricao: DIV, valor: 7 }], '05/01/27 09:00')
    const r = await obterRendasAnuais(opened.db, 2026)
    if (r.proventos.estado !== 'disponivel') return expect.fail('esperava disponivel')
    expect(r.proventos).toMatchObject({ anoCompleto: true, mesesComCoberturaCompleta: 12, total: '7.00' })
    expect(tipo(r, 'Dividendos')).toMatchObject({ estado: 'disponivel', total: '7.00', motivo: null })
    expect(tipo(r, 'RendimentosFii')).toMatchObject({ estado: 'disponivel', total: '0.00' })
    expect(r.proventos.meses.filter((m) => m.estado === 'zero-legitimo')).toHaveLength(11)
  })

  it('ano sem cobertura nem crédito: proventos ausentes (nunca 0,00) mesmo havendo extrato em outro ano', async () => {
    await importarExtrato('2026-05-01', '2026-05-31', [{ data: '2026-05-05', descricao: DIV, valor: 10 }])
    const r = await obterRendasAnuais(opened.db, 2025)
    expect(r.proventos).toEqual({ estado: 'ausente' })
    expect(tipo(r, 'Dividendos')).toMatchObject({ estado: 'indisponivel', total: null })
  })

  it('QA-COB-01: uma conta cobre o ano, outra conta conhecida não — o motivo é cobertura insuficiente entre contas, não "nenhum extrato cobre o ano"', async () => {
    await importarExtrato('2025-01-01', '2025-12-31', [], '05/01/26 09:00') // conta A: ano inteiro, zero créditos
    const bytesB = await construirBtgSintetico({
      incluirContaCorrente: true,
      linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, []),
      capa: { ...CONTA_SINTETICA_B, periodoInicio: br('2026-05-01'), periodoFim: br('2026-05-31'), emitidoEm: '01/06/26 09:00' }
    })
    await criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })(bytesB) // conta B só conhecida, sem cobertura em 2025
    const r = await obterRendasAnuais(opened.db, 2025)
    expect(r.proventos).toEqual({ estado: 'ausente', coberturaInsuficiente: { contasConhecidas: 2, mesesComAlgumaCobertura: 12 } })
    const motivo = tipo(r, 'Dividendos').motivo ?? ''
    expect(tipo(r, 'Dividendos')).toMatchObject({ estado: 'indisponivel', total: null })
    expect(motivo).toContain('todas as 2 contas conhecidas')
    expect(motivo).toContain('Isso não significa que não houve proventos')
    expect(motivo).not.toContain('Nenhum extrato vigente')
  })

  it('Resultado Realizado do ano fica SEPARADO, por tipo declarado verbatim, e nunca entra nos totais de proventos', async () => {
    await criarProcessadorComPromocaoAutomatica(opened.db)(construirOperacoesFinalizadasSintetico())
    const r = await obterRendasAnuais(opened.db, 2021)
    expect(r.anosDisponiveis).toContain(2021)
    if (!r.resultadoRealizado.vigente) return expect.fail('esperava vigente')
    expect(r.resultadoRealizado.quantidadeOperacoes).toBeGreaterThan(0)
    expect(r.resultadoRealizado.porTipo.length).toBeGreaterThan(0)
    const somaPorTipo = r.resultadoRealizado.porTipo.reduce((s, t) => s + Math.round(Number(t.resultadoLiquido) * 100), 0)
    expect(somaPorTipo).toBe(Math.round(Number(r.resultadoRealizado.resultadoLiquido) * 100))
    expect(r.proventos).toEqual({ estado: 'ausente' })
    expect(r.tipos.filter((t) => t.total !== null)).toEqual([]) // nenhum dos sete tipos recebe o resultado realizado
  })

  it('validarAnoRendas recusa ano malformado e aceita null', () => {
    expect(validarAnoRendas(null)).toBeNull()
    expect(validarAnoRendas(2026)).toBe(2026)
    for (const ruim of ['2026', 2026.5, 10, 99999, NaN, {}]) expect(() => validarAnoRendas(ruim)).toThrow()
  })
})

describe('Rendimentos por ano — ano coberto por extrato, sem nenhum crédito (P2 da auditoria)', () => {
  it('ano inteiro coberto e sem proventos: o ano aparece na seleção e o zero é LEGÍTIMO (R$ 0,00), não ausência', async () => {
    await importarExtrato('2026-01-01', '2026-12-31', [], '05/01/27 09:00')
    const r = await obterRendasAnuais(opened.db, null)
    expect(r.anosDisponiveis).toEqual([2026])
    expect(r.ano).toBe(2026) // abre no ano coberto, mesmo sem crédito algum
    if (r.proventos.estado !== 'disponivel') return expect.fail('esperava disponivel')
    expect(r.proventos).toMatchObject({ total: '0.00', quantidade: 0, anoCompleto: true, mesesComCoberturaCompleta: 12 })
    expect(r.proventos.meses.every((m) => m.estado === 'zero-legitimo' && m.total === '0.00')).toBe(true)
    expect(tipo(r, 'Dividendos')).toMatchObject({ estado: 'disponivel', total: '0.00', motivo: null })
    expect(tipo(r, 'RendimentosFii')).toMatchObject({ estado: 'disponivel', total: '0.00', motivo: null })
  })

  it('ano coberto só em parte e sem proventos: meses cobertos são zero legítimo; os demais são "sem cobertura" (—), nunca zero; total parcial', async () => {
    await importarExtrato('2026-05-01', '2026-06-30', [], '01/07/26 09:00')
    const r = await obterRendasAnuais(opened.db, 2026)
    expect(r.anosDisponiveis).toEqual([2026])
    if (r.proventos.estado !== 'disponivel') return expect.fail('esperava disponivel')
    expect(r.proventos).toMatchObject({ anoCompleto: false, mesesComCoberturaCompleta: 2 })
    expect(r.proventos.meses.map((m) => m.estado)).toEqual([
      'sem-cobertura', 'sem-cobertura', 'sem-cobertura', 'sem-cobertura', 'zero-legitimo', 'zero-legitimo',
      'sem-cobertura', 'sem-cobertura', 'sem-cobertura', 'sem-cobertura', 'sem-cobertura', 'sem-cobertura'
    ])
    expect(r.proventos.meses[0]!.total).toBeNull() // ausência de cobertura ≠ R$ 0,00
    expect(r.proventos.meses[4]!.total).toBe('0.00') // zero legítimo
    expect(tipo(r, 'Dividendos')).toMatchObject({ estado: 'parcial', total: '0.00' })
    expect(tipo(r, 'Dividendos').motivo).toContain('2 de 12 meses')
  })

  it('extrato que atravessa a virada de ano torna os DOIS anos selecionáveis', async () => {
    await importarExtrato('2025-12-01', '2026-01-31', [{ data: '2026-01-10', descricao: DIV, valor: 5 }], '05/02/26 09:00')
    const r = await obterRendasAnuais(opened.db, null)
    expect(r.anosDisponiveis).toEqual([2025, 2026])
    const a2025 = await obterRendasAnuais(opened.db, 2025)
    if (a2025.proventos.estado !== 'disponivel') return expect.fail('esperava disponivel')
    expect(a2025.proventos.total).toBe('0.00') // dezembro coberto, sem crédito: zero legítimo
    expect(a2025.proventos.meses[11]).toMatchObject({ mes: 12, estado: 'zero-legitimo', total: '0.00' })
    expect(a2025.proventos.meses[0]).toMatchObject({ mes: 1, estado: 'sem-cobertura', total: null })
  })

  it('cobertura que não fecha nenhum mês e sem crédito: o ano é selecionável, mas os proventos seguem indisponíveis (nunca R$ 0,00)', async () => {
    await importarExtrato('2026-05-01', '2026-05-15', [], '16/05/26 09:00')
    const r = await obterRendasAnuais(opened.db, null)
    expect(r.anosDisponiveis).toEqual([2026])
    // QA-COB-01: existe extrato (parcial) no ano; o motivo é cobertura insuficiente, não "nenhum extrato cobre o ano".
    expect(r.proventos).toEqual({ estado: 'ausente', coberturaInsuficiente: { contasConhecidas: 1, mesesComAlgumaCobertura: 1 } })
    expect(tipo(r, 'Dividendos')).toMatchObject({ estado: 'indisponivel', total: null })
  })

  it('sem nenhum extrato nem operação: nenhum ano é fabricado', async () => {
    expect((await obterRendasAnuais(opened.db, null)).anosDisponiveis).toEqual([])
  })
})
