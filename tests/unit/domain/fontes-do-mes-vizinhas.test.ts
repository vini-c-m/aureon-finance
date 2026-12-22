import { describe, expect, it } from 'vitest'
import { calcularFontesDoMes } from '../../../app/application/fontes-do-mes.js'

/** Fonte só é "ausente" se estiver no mês vizinho. */
describe('fontes do mês — ausência só com vizinhança', () => {
  const base = ['lancamento-c6', 'lancamento-santander', 'lancamento-banco-a']
  it('declara só a fonte presente no mês anterior ou no seguinte', () => {
    expect(calcularFontesDoMes(['lancamento-c6'], base, ['lancamento-c6', 'lancamento-santander']).ausentesNoMes).toEqual(['Santander (conta)'])
    expect(calcularFontesDoMes(['lancamento-c6'], base, ['lancamento-c6']).ausentesNoMes).toEqual([])
  })
})
