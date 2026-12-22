import { describe, expect, it } from 'vitest'
import { CLASSIFICACAO_AUSENTE, ehTipoEconomicoValido } from '../../../app/domain/classificacao.js'

describe('classificacao — vocabulário de Tipo Econômico', () => {
  it('aceita os valores do vocabulário aprovado', () => {
    for (const v of [
      'Despesa',
      'Receita',
      'PagamentoFatura',
      'TransferenciaInterna',
      'AporteInvestimento',
      'ResgateInvestimento',
      'Estorno'
    ]) {
      expect(ehTipoEconomicoValido(v)).toBe(true)
    }
  })

  it('rejeita valores fora do vocabulário, incluindo nomes de Categoria', () => {
    expect(ehTipoEconomicoValido('Alimentação')).toBe(false)
    expect(ehTipoEconomicoValido('despesa')).toBe(false) // case-sensitive, sem normalização mágica
    expect(ehTipoEconomicoValido('')).toBe(false)
    expect(ehTipoEconomicoValido(null)).toBe(false)
    expect(ehTipoEconomicoValido(123)).toBe(false)
  })

  it('CLASSIFICACAO_AUSENTE representa ausência total, nunca valor inventado', () => {
    expect(CLASSIFICACAO_AUSENTE).toEqual({
      tipoEconomico: null,
      categoria: null,
      subcategoria: null,
      carteira: null
    })
  })
})
