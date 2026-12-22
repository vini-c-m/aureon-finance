import { describe, expect, it } from 'vitest'
import { textoQuantidadeIdentificada } from './AdicionarDocumentos'

describe('resumo de importação — concordância de número e gênero', () => {
  const posicao = { unidade: 'posições', singular: 'posição', feminino: true }
  const credito = { unidade: 'créditos', singular: 'crédito', feminino: false }
  const receita = { unidade: 'receitas', singular: 'receita', feminino: true }

  it('singular: "1 posição identificada", "1 crédito identificado", "1 receita identificada"', () => {
    expect(textoQuantidadeIdentificada(1, posicao)).toBe('1 posição identificada')
    expect(textoQuantidadeIdentificada(1, credito)).toBe('1 crédito identificado')
    expect(textoQuantidadeIdentificada(1, receita)).toBe('1 receita identificada')
  })

  it('plural e zero: "2 posições identificadas", "3 créditos identificados", "0 receitas identificadas"', () => {
    expect(textoQuantidadeIdentificada(2, posicao)).toBe('2 posições identificadas')
    expect(textoQuantidadeIdentificada(3, credito)).toBe('3 créditos identificados')
    expect(textoQuantidadeIdentificada(0, receita)).toBe('0 receitas identificadas')
    expect(textoQuantidadeIdentificada(161, posicao)).toBe('161 posições identificadas')
  })
})
