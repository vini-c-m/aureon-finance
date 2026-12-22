import { describe, expect, it } from 'vitest'
import { formatarMoedaExibicao, formatarQuantidadeComUnidade, formatarQuantidadeExibicao } from './format'

/** Quantidade de ativo em pt-BR, sem arredondar e sem tocar o valor guardado. Valores sintéticos. */
describe('format — formatarQuantidadeExibicao', () => {
  it('fundo com cota fracionada: milhar com ponto, decimal com vírgula, TODAS as casas da consulta', () => {
    expect(formatarQuantidadeExibicao(8214.31872906)).toBe('8.214,31872906')
  })

  it('ação e FII inteiros: sem casas inventadas', () => {
    expect(formatarQuantidadeExibicao(500)).toBe('500')
    expect(formatarQuantidadeExibicao(1250)).toBe('1.250')
    expect(formatarQuantidadeExibicao(1234567)).toBe('1.234.567')
  })

  it('ativo fracionário: não completa nem corta casas (nada de toFixed)', () => {
    expect(formatarQuantidadeExibicao(0.5)).toBe('0,5')
    expect(formatarQuantidadeExibicao(0.00012345)).toBe('0,00012345')
    expect(formatarQuantidadeExibicao(3.1)).toBe('3,1')
    expect(formatarQuantidadeExibicao(1234.123456789)).toBe('1.234,123456789')
  })

  it('quantidade negativa (posição vendida) mantém o sinal', () => {
    expect(formatarQuantidadeExibicao(-100)).toBe('-100')
    expect(formatarQuantidadeExibicao(-0.01)).toBe('-0,01')
    expect(formatarQuantidadeExibicao(-8214.31872906)).toBe('-8.214,31872906')
  })

  it('zero nunca ganha sinal nem casas', () => {
    expect(formatarQuantidadeExibicao(0)).toBe('0')
    expect(formatarQuantidadeExibicao(-0)).toBe('0')
  })

  it('valores que o JavaScript escreveria em notação científica saem por extenso, com os mesmos dígitos', () => {
    expect(formatarQuantidadeExibicao(1e-7)).toBe('0,0000001')
    expect(formatarQuantidadeExibicao(1.5e-7)).toBe('0,00000015')
    expect(formatarQuantidadeExibicao(1.5e21)).toBe('1.500.000.000.000.000.000.000')
  })

  it('ida e volta: desfazer a formatação devolve exatamente o número da consulta (nenhuma precisão perdida)', () => {
    for (const n of [8214.31872906, 0.1, 0.30000000000000004, 123456789.12345678, -42.000001, 7, 1e-7, 99999.99999999]) {
      const deVolta = Number(formatarQuantidadeExibicao(n).replace(/\./g, '').replace(',', '.'))
      expect(deVolta).toBe(n)
    }
  })

  it('não arredonda como Intl/toFixed fariam: 8 casas não são um teto', () => {
    expect(formatarQuantidadeExibicao(0.123456789012)).toBe('0,123456789012')
    expect(new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 8 }).format(0.123456789012)).toBe('0,12345679') // o que NÃO fazemos
  })

  it('não é número finito: passa como texto, sem inventar quantidade', () => {
    expect(formatarQuantidadeExibicao(Number.NaN)).toBe('NaN')
  })

  it('unidade: singular só para exatamente 1; quantidade, moeda e percentual têm formatos distintos', () => {
    expect(formatarQuantidadeComUnidade(1)).toBe('1 unidade')
    expect(formatarQuantidadeComUnidade(-1)).toBe('-1 unidade')
    expect(formatarQuantidadeComUnidade(500)).toBe('500 unidades')
    expect(formatarQuantidadeComUnidade(1.5)).toBe('1,5 unidades')
    expect(formatarQuantidadeComUnidade(8214.31872906)).toBe('8.214,31872906 unidades')
    // dinheiro continua com 2 casas e prefixo; quantidade nunca recebe "R$" nem casas fixas
    expect(formatarMoedaExibicao('10573.07')).toBe('R$ 10.573,07')
    expect(formatarQuantidadeExibicao(10573.7)).toBe('10.573,7')
  })
})
