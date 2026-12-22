import { describe, expect, it } from 'vitest'
import { separarParcelaItau } from '../../../app/domain/impressao-compra.js'

/** A fatura Itaú entrega a parcela colada ao nome em parte das linhas ("NOME-CT IO02/04"); o aprendizado precisa da descrição sem ela. Nomes inventados. */
describe('separarParcelaItau', () => {
  it('parcela colada ao nome, com espaço ou ao fim de um código', () => {
    expect(separarParcelaItau('LOJA DO BAIRRO-CT IO02/04')).toEqual({ descricao: 'LOJA DO BAIRRO-CT IO', parcela: { atual: 2, total: 4 } })
    expect(separarParcelaItau('LOJA DA ESQUINA -CT 03/05')).toEqual({ descricao: 'LOJA DA ESQUINA -CT', parcela: { atual: 3, total: 5 } })
    expect(separarParcelaItau('Grupo XYZ 0706EB 02/03')).toEqual({ descricao: 'Grupo XYZ 0706EB', parcela: { atual: 2, total: 3 } })
    expect(separarParcelaItau('Farmacia Teste-CT 02/03  ')).toEqual({ descricao: 'Farmacia Teste-CT', parcela: { atual: 2, total: 3 } })
  })

  it('sem parcela devolve a descrição intacta', () => {
    expect(separarParcelaItau('LOJA DO BAIRRO')).toEqual({ descricao: 'LOJA DO BAIRRO', parcela: null })
    expect(separarParcelaItau('ATACADO 0228 AS')).toEqual({ descricao: 'ATACADO 0228 AS', parcela: null })
  })

  it('só aceita parcela coerente (atual ≥ 1, atual ≤ total, total ≥ 2) e nuncúmero maior', () => {
    expect(separarParcelaItau('LOJA 05/01').parcela).toBeNull() // total 1
    expect(separarParcelaItau('LOJA 06/05').parcela).toBeNull() // atual > total
    expect(separarParcelaItau('LOJA 00/05').parcela).toBeNull()
    expect(separarParcelaItau('LOJA 1234/56').parcela).toBeNull() // o "34/56" não é parcela de "1234"
  })

  it('a mesma compra em parcelas diferentes dá a MESMA descrição (identidade do aprendizado)', () => {
    expect(separarParcelaItau('GARAGE FUTURO -CT 02/05').descricao).toBe(separarParcelaItau('GARAGE FUTURO -CT 03/05').descricao)
  })
})
