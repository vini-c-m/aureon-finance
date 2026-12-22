import { describe, expect, it } from 'vitest'
import { ehValorAusente, paraPercentual, paraQuantidade, paraQuantidadeCelula, paraTextoOuNull, paraValorReais } from '../../../../app/ingestion/ativos/estrutura.js'

describe('ativos/estrutura — parsers determinísticos (correção pós-demo)', () => {
  it.each([
    ['-0.01', -0.01], ['-0,01', -0.01], ['12.34', 12.34], ['12,34', 12.34],
    ['0.001', 0.001], ['-8214.31872906', -8214.31872906],
    ['1.175', 1175], ['-11.000', -11000], ['1.234.567', 1234567],
    ['-8.214,31872906', -8214.31872906]
  ])('quantidade textual %s preserva decimal/sinal e agrupamento brasileiro', (texto, esperado) => {
    expect(paraQuantidade(texto)).toBe(esperado)
  })

  it.each([-0.01, 0.001, -8214.31872906, 1175])('quantidade OOXML nativa %s não é reinterpretada', (valor) => {
    expect(paraQuantidadeCelula(valor)).toBe(valor)
  })

  it.each(['1..2', '1.23,45', '1,234.56', '--0.01', 'NaN', 'Infinity'])('rejeita quantidade textual inválida %s', (texto) => {
    expect(() => paraQuantidade(texto)).toThrow()
  })

  it('rejeita quantidades não finitas em texto e OOXML', () => {
    expect(() => paraQuantidade('9'.repeat(400))).toThrow()
    expect(() => paraQuantidadeCelula(Infinity)).toThrow()
    expect(() => paraQuantidadeCelula(NaN)).toThrow()
  })
  it('paraValorReais: "R$ 15.000,00" -> 15000, com sinal ANTES de "R$" (diferente do Santander)', () => {
    expect(paraValorReais('R$ 15.000,00')).toBe(15000)
    expect(paraValorReais('-R$ 1.106,06')).toBe(-1106.06)
  })

  it('paraValorReais: "-" (ausência declarada) devolve null, nunca 0', () => {
    expect(paraValorReais('-')).toBeNull()
  })

  it('paraQuantidade: precisão arbitrária de cotas de fundo, nunca arredondada', () => {
    expect(paraQuantidade('8.214,31872906')).toBeCloseTo(8214.31872906, 8)
  })

  it('paraQuantidade: inteiro simples e negativo (posição vendida/a descoberto)', () => {
    expect(paraQuantidade('44')).toBe(44)
    expect(paraQuantidade('-100')).toBe(-100)
  })

  it('paraQuantidade: "-" (renda fixa real sem essa evidência) devolve null, nunca 0/1', () => {
    expect(paraQuantidade('-')).toBeNull()
  })

  it('paraPercentual: espaço antes do "%" (diferente da XP), positivo e negativo', () => {
    expect(paraPercentual('2,86 %')).toBeCloseTo(2.86)
    expect(paraPercentual('-8,78 %')).toBeCloseTo(-8.78)
    expect(paraPercentual('449,07 %')).toBeCloseTo(449.07)
  })

  it('paraTextoOuNull: célula vazia vira null, nunca string vazia', () => {
    expect(paraTextoOuNull('')).toBeNull()
    expect(paraTextoOuNull('CALL')).toBe('CALL')
  })

  it('ehValorAusente: só "-" e vazio contam como ausência', () => {
    expect(ehValorAusente('-')).toBe(true)
    expect(ehValorAusente('')).toBe(true)
    expect(ehValorAusente('0')).toBe(false)
  })

  it('formato inesperado sempre lança, nunca aproxima', () => {
    expect(() => paraValorReais('15.000,00')).toThrow() // sem "R$"
    expect(() => paraQuantidade('abc')).toThrow()
    expect(() => paraPercentual('2,86')).toThrow() // sem "%"
  })
})
