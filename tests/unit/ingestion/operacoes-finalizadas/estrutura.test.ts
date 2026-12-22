import { describe, expect, it } from 'vitest'
import { paraQuantidade as paraQuantidadeAtivos } from '../../../../app/ingestion/ativos/estrutura.js'
import {
  ehValorAusente,
  paraDataIso,
  paraPercentual,
  paraQuantidade,
  paraTextoDecimalDeclarado,
  paraTextoObrigatorio,
  paraValorReais,
  paraValorReaisPrecisaoVariavel,
  valorObrigatorio
} from '../../../../app/ingestion/operacoes-finalizadas/estrutura.js'

/**
 * Valores de exemplo abaixo são todos arbitrários/genéricos — nenhum
 * reproduz ticker, data, preço ou resultado observado no corpus real.
 * Golden tests (`tests/golden/operacoes-finalizadas*.test.ts`) continuam
 * a prova contra o documento real é feita fora do repositório.
 */
describe('operacoes-finalizadas/estrutura — parsers determinísticos', () => {
  it('paraValorReais: "R$ 10,00" -> 10, com sinal ANTES de "R$"', () => {
    expect(paraValorReais('R$ 10,00')).toBe(10)
    expect(paraValorReais('-R$ 2,50')).toBe(-2.5)
  })

  it('paraValorReais: "-" (ausência declarada) devolve null, nunca 0', () => {
    expect(paraValorReais('-')).toBeNull()
  })

  it('paraValorReais: formato inesperado lança, nunca aproxima', () => {
    expect(() => paraValorReais('10,00')).toThrow() // sem "R$"
    expect(() => paraValorReais('R$ abc')).toThrow()
  })

  it('valorObrigatorio: campo sempre presente (Total Liquidação/Resultado) — "-" lança, nunca vira 0', () => {
    expect(valorObrigatorio('R$ 999,99', 'Total Liquidação')).toBe(999.99)
    expect(() => valorObrigatorio('-', 'Total Liquidação')).toThrow()
  })

  it('paraQuantidade: inteiro simples e negativo', () => {
    expect(paraQuantidade('100')).toBe(100)
    expect(paraQuantidade('-100')).toBe(-100)
  })

  it('paraQuantidade: "-" (Renda Fixa/Fundos reais sem essa evidência) devolve null, nunca 0/1', () => {
    expect(paraQuantidade('-')).toBeNull()
  })

  it('paraQuantidade: formato inesperado lança', () => {
    expect(() => paraQuantidade('abc')).toThrow()
  })

  it('paraPercentual: espaço antes do "%", positivo e negativo', () => {
    expect(paraPercentual('12,34 %')).toBeCloseTo(12.34)
    expect(paraPercentual('-12,34 %')).toBeCloseTo(-12.34)
  })

  it('paraPercentual: nunca aceita "-"/vazio (campo sempre presente no exemplar real) — lança em vez de aproximar', () => {
    expect(() => paraPercentual('-')).toThrow()
    expect(() => paraPercentual('')).toThrow()
  })

  it('paraPercentual: formato inesperado lança (sem "%")', () => {
    expect(() => paraPercentual('12,34')).toThrow()
  })

  it('paraDataIso: "dd/mm/aaaa" -> "aaaa-mm-dd"', () => {
    expect(paraDataIso('01/01/2020')).toBe('2020-01-01')
    expect(paraDataIso('31/12/2020')).toBe('2020-12-31')
  })

  it('paraDataIso: formato inesperado lança, nunca aproxima data parcial/ambígua', () => {
    expect(() => paraDataIso('2020-01-01')).toThrow()
    expect(() => paraDataIso('01/01/20')).toThrow()
    expect(() => paraDataIso('')).toThrow()
  })

  it('paraTextoObrigatorio: valor presente é preservado verbatim (vocabulário aberto, nunca validado contra lista fechada)', () => {
    expect(paraTextoObrigatorio('Opções Day Trade', 'Tipo')).toBe('Opções Day Trade')
    expect(paraTextoObrigatorio('QualquerTipoNovoNuncaVistoAntes', 'Tipo')).toBe('QualquerTipoNovoNuncaVistoAntes')
  })

  it('paraTextoObrigatorio: ausência estrutural (vazio) lança, nunca aproxima', () => {
    expect(() => paraTextoObrigatorio('', 'Tipo')).toThrow()
    expect(() => paraTextoObrigatorio('   ', 'Corretora')).toThrow()
  })

  it('paraValorReais (2 casas estritas): NUNCA fica permissivo por acidente — continua rejeitando precisão decimal maior (essa flexibilização é exclusiva de Preço Liquidação)', () => {
    expect(() => paraValorReais('R$ 0,00123456')).toThrow()
    expect(paraValorReais('R$ 10,00')).toBe(10)
  })

  it('paraValorReaisPrecisaoVariavel: aceita 2 casas normalmente (mesmo comportamento de paraValorReais para o caso comum)', () => {
    expect(paraValorReaisPrecisaoVariavel('R$ 10,00')).toBe(10)
    expect(paraValorReaisPrecisaoVariavel('-R$ 2,50')).toBe(-2.5)
  })

  it('paraValorReaisPrecisaoVariavel: aceita precisão decimal maior que 2 (propriedade estrutural comprovada no corpus real — golden)', () => {
    expect(paraValorReaisPrecisaoVariavel('R$ 0,00123456')).toBeCloseTo(0.00123456, 8)
    expect(paraValorReaisPrecisaoVariavel('R$ 0,00765432')).toBeCloseTo(0.00765432, 8)
  })

  it('paraValorReaisPrecisaoVariavel: "-" continua null, formato sem "R$" continua lançando', () => {
    expect(paraValorReaisPrecisaoVariavel('-')).toBeNull()
    expect(() => paraValorReaisPrecisaoVariavel('0,00123456')).toThrow()
  })

  it('paraTextoDecimalDeclarado: preserva os dígitos exatamente como declarados, inclusive zeros à direita — nunca arredonda/trunca', () => {
    expect(paraTextoDecimalDeclarado('R$ 0,00123456')).toBe('0,00123456')
    expect(paraTextoDecimalDeclarado('-R$ 2,50')).toBe('-2,50')
  })

  it('paraTextoDecimalDeclarado: "-" continua null, nunca string vazia/aproximada', () => {
    expect(paraTextoDecimalDeclarado('-')).toBeNull()
  })

  it('ehValorAusente: só "-" e vazio contam como ausência', () => {
    expect(ehValorAusente('-')).toBe(true)
    expect(ehValorAusente('')).toBe(true)
    expect(ehValorAusente('0')).toBe(false)
  })
})

describe('operacoes-finalizadas/estrutura — paraQuantidade: decimais com ponto/vírgula e agrupamento brasileiro', () => {
  it.each([
    ['-0.01', -0.01], ['-0,01', -0.01], ['12.34', 12.34], ['12,34', 12.34], ['0.001', 0.001],
    ['1.175', 1175], ['-11.000', -11000], ['1.234.567', 1234567], ['1.175,50', 1175.5], ['1175.50', 1175.5],
    ['-8.214,31872906', -8214.31872906], ['7', 7], ['-100', -100], ['0', 0]
  ])('%s -> %s', (texto, esperado) => {
    expect(paraQuantidade(texto)).toBe(esperado)
  })

  it.each(['1..2', '1.23,45', '1,234.56', '--0.01', 'NaN', 'Infinity', '.5', 'abc', '1 000'])('rejeita formato inesperado %s', (texto) => {
    expect(() => paraQuantidade(texto)).toThrow()
  })

  it('rejeita quantidade não finita e preserva "-"/vazio como ausência (null)', () => {
    expect(() => paraQuantidade('9'.repeat(400))).toThrow()
    expect(paraQuantidade('-')).toBeNull()
    expect(paraQuantidade('')).toBeNull()
  })

  it('mesmo contrato do parser de Ativos para as mesmas entradas (sem divergência entre os dois formatos)', () => {
    for (const texto of ['-0.01', '-0,01', '1.175', '1.175,50', '1175.50', '0.001', '-11.000', '100', '-', '8.214,31872906']) {
      expect(paraQuantidade(texto)).toBe(paraQuantidadeAtivos(texto))
    }
  })
})
