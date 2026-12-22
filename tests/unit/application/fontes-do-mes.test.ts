import { describe, expect, it } from 'vitest'
import { calcularFontesDoMes } from '../../../app/application/fontes-do-mes.js'

describe('fontes do mês', () => {
  it('mês só com C6 numa base com BB, Santander e C6: declara as ausentes', () => {
    const r = calcularFontesDoMes(['lancamento-c6'], ['lancamento-c6', 'lancamento-banco-a', 'lancamento-santander', 'lancamento-santander'])
    expect(r.noMes).toEqual(['C6 (conta)'])
    expect(r.ausentesNoMes).toEqual(['Banco do Brasil (conta)', 'Santander (conta)'])
  })
  it('mês com todas as fontes da base não declara ausência; origem desconhecida é ignorada, nunca inventada', () => {
    const r = calcularFontesDoMes(['lancamento-c6', 'lancamento-santander', 'origem-x'], ['lancamento-c6', 'lancamento-santander', 'origem-x'])
    expect(r.ausentesNoMes).toEqual([])
  })
  it('mês sem nenhuma fonte, base com fontes: todas ausentes', () => {
    expect(calcularFontesDoMes([], ['lancamento-c6']).ausentesNoMes).toEqual(['C6 (conta)'])
  })
})
