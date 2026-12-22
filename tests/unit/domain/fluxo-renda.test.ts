import { describe, expect, it } from 'vitest'
import { derivarSerieFluxo, TIPOS_FLUXO, type MesFluxoBase } from '../../../app/domain/fluxo-renda.js'

const vazio = (mes: number): MesFluxoBase => ({ mes, estado: 'sem-documentacao', valores: { Dividendos: null, RendimentosFii: null, RendimentosAcoes: null, AluguelAcoes: null } })
const mes = (m: number, estado: 'completo' | 'parcial', d: number, f: number, a: number): MesFluxoBase => ({ mes: m, estado, valores: { Dividendos: d, RendimentosFii: f, RendimentosAcoes: 0, AluguelAcoes: a } })
const ano = (parte: Partial<Record<number, MesFluxoBase>>): MesFluxoBase[] => Array.from({ length: 12 }, (_, i) => parte[i + 1] ?? vazio(i + 1))

describe('derivarSerieFluxo', () => {
  it('mês sem documentação nunca é zero: total null, fora de acumulado e variação', () => {
    const s = derivarSerieFluxo(ano({ 2: mes(2, 'parcial', 1000, 500, 0), 3: mes(3, 'completo', 2000, 600, -100) }), TIPOS_FLUXO)
    expect(s.meses[0]!.totalCentavos).toBeNull()
    expect(s.meses[0]!.acumuladoCentavos).toBeNull()
    expect(s.meses[0]!.variacao).toBeNull()
    expect(s.meses[1]!.totalCentavos).toBe(1500)
    expect(s.meses[2]!.totalCentavos).toBe(2500)
    expect(s.acumulado).toEqual({ totalCentavos: 4000, mesesComDado: 2, mesesParciais: 1, mesesSemDocumentacao: 10, totalDoAno: false })
    // mês 4 (sem doc) não tem acumulado nem variação; o anterior com dado não "atravessa" a lacuna
    expect(s.meses[3]!.acumuladoCentavos).toBeNull()
    expect(s.meses[3]!.variacao).toBeNull()
  })

  it('variação só entre meses consecutivos com dado, percentual só com anterior > 0, marcando mês parcial', () => {
    const s = derivarSerieFluxo(ano({ 1: mes(1, 'parcial', 1000, 0, 0), 2: mes(2, 'completo', 1500, 0, 0), 4: mes(4, 'completo', 800, 0, 0) }), TIPOS_FLUXO)
    expect(s.meses[0]!.variacao).toBeNull()
    expect(s.meses[1]!.variacao).toEqual({ deltaCentavos: 500, percentual: 50, envolveMesParcial: true })
    expect(s.meses[3]!.variacao).toBeNull() // março sem documento entre fevereiro e abril
    const neg = derivarSerieFluxo(ano({ 1: mes(1, 'completo', -300, 0, 0), 2: mes(2, 'completo', 200, 0, 0) }), TIPOS_FLUXO)
    expect(neg.meses[1]!.variacao).toEqual({ deltaCentavos: 500, percentual: null, envolveMesParcial: false })
  })

  it('só é "total do ano" com os 12 meses completos; parcial ou lacuna mantém "acumulado documentado"', () => {
    const doze = Array.from({ length: 12 }, (_, i) => mes(i + 1, 'completo', 100, 0, 0))
    expect(derivarSerieFluxo(doze, TIPOS_FLUXO).acumulado).toMatchObject({ totalCentavos: 1200, mesesComDado: 12, totalDoAno: true })
    doze[5] = mes(6, 'parcial', 100, 0, 0)
    expect(derivarSerieFluxo(doze, TIPOS_FLUXO).acumulado.totalDoAno).toBe(false)
  })

  it('tipos selecionados mudam total, acumulado e composição; negativo é preservado e fora da base', () => {
    const base = ano({ 1: mes(1, 'completo', 1000, 3000, -400) })
    const todos = derivarSerieFluxo(base, TIPOS_FLUXO)
    expect(todos.meses[0]!.totalCentavos).toBe(3600)
    expect(todos.composicao.map((c) => c.participacao)).toEqual([25, 75, null, null]) // ações sem crédito (0) e aluguel negativo ficam fora da base
    const semAluguel = derivarSerieFluxo(base, ['Dividendos', 'RendimentosFii'])
    expect(semAluguel.meses[0]!.totalCentavos).toBe(4000)
    expect(semAluguel.acumulado.totalCentavos).toBe(4000)
    expect(derivarSerieFluxo(base, ['AluguelAcoes']).meses[0]!.totalCentavos).toBe(-400)
  })

  it('Σ por tipo da composição = Σ dos meses com dado (reconciliação)', () => {
    const base = ano({ 1: mes(1, 'completo', 700, 300, 50), 2: mes(2, 'parcial', 200, 0, -20), 5: mes(5, 'completo', 0, 900, 10) })
    const s = derivarSerieFluxo(base, TIPOS_FLUXO)
    expect(s.composicao.reduce((a, c) => a + c.totalCentavos, 0)).toBe(s.acumulado.totalCentavos)
    expect(s.meses.at(-1)!.acumuladoCentavos).toBeNull()
    expect(s.meses[4]!.acumuladoCentavos).toBe(s.acumulado.totalCentavos)
  })

  it('ano sem nenhum documento: nada somado, nenhum zero afirmado', () => {
    const s = derivarSerieFluxo(ano({}), TIPOS_FLUXO)
    expect(s.acumulado).toEqual({ totalCentavos: 0, mesesComDado: 0, mesesParciais: 0, mesesSemDocumentacao: 12, totalDoAno: false })
    expect(s.meses.every((m) => m.totalCentavos === null)).toBe(true)
    expect(s.composicao.every((c) => c.participacao === null)).toBe(true)
  })
})
