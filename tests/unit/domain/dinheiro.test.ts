import { describe, expect, it } from 'vitest'
import {
  ValorMonetarioInvalidoError,
  determinarDirecaoObservada,
  dinheiroDeTextoDecimal,
  formatarDinheiro,
  paraDinheiro,
  paraNumero,
  somarDinheiro
} from '../../../app/domain/dinheiro.js'

describe('dinheiro — representação monetária exata', () => {
  it('0.1 + 0.2 soma exatamente 0.30, sem erro de ponto flutuante', () => {
    const a = paraDinheiro(0.1)
    const b = paraDinheiro(0.2)
    const soma = somarDinheiro(a, b)
    expect(soma.centavos).toBe(30)
    expect(formatarDinheiro(soma)).toBe('0.30')
    // prova direta de que a armadilha clássica de float (0.1+0.2 !== 0.3) não se repete aqui
    expect(0.1 + 0.2).not.toBe(0.3)
    expect(paraNumero(soma)).toBe(0.3)
  })

  it('positivo, negativo e zero preservados exatamente', () => {
    expect(paraDinheiro(133.5)).toEqual({ centavos: 13350 })
    expect(paraDinheiro(-50.5)).toEqual({ centavos: -5050 })
    expect(paraDinheiro(0)).toEqual({ centavos: 0 })
    expect(formatarDinheiro(paraDinheiro(-50.5))).toBe('-50.50')
  })

  it('round-trip exato: number -> Dinheiro -> number para uma faixa de valores reais do domínio', () => {
    const amostras = [7, 137, 51, 75.5, -12.34, 0.01, -0.01, 999999.99]
    for (const valor of amostras) {
      expect(paraNumero(paraDinheiro(valor))).toBe(valor)
    }
  })

  it('round-trip exato via JSON (equivalente ao que atravessa SQLite/IPC — sempre inteiro)', () => {
    const d = paraDinheiro(-50.5)
    const serializado = JSON.parse(JSON.stringify(d.centavos)) as number
    expect(serializado).toBe(d.centavos)
    expect(Number.isInteger(serializado)).toBe(true)
  })

  it('dinheiroDeTextoDecimal faz parse exato sem nunca multiplicar float', () => {
    expect(dinheiroDeTextoDecimal('0.10')).toEqual({ centavos: 10 })
    expect(dinheiroDeTextoDecimal('-1234.56')).toEqual({ centavos: -123456 })
  })

  it('rejeita formato de texto inválido', () => {
    expect(() => dinheiroDeTextoDecimal('abc')).toThrow(ValorMonetarioInvalidoError)
    expect(() => dinheiroDeTextoDecimal('10.5')).toThrow(ValorMonetarioInvalidoError)
  })

  it('rejeita valor não finito', () => {
    expect(() => paraDinheiro(NaN)).toThrow(ValorMonetarioInvalidoError)
    expect(() => paraDinheiro(Infinity)).toThrow(ValorMonetarioInvalidoError)
  })

  it('determinarDirecaoObservada: puro sinal do valor (— organização financeira)', () => {
    expect(determinarDirecaoObservada(-5000)).toBe('saida')
    expect(determinarDirecaoObservada(5000)).toBe('entrada')
    expect(determinarDirecaoObservada(0)).toBe('entrada')
  })
})
