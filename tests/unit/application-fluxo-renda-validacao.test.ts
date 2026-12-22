import { describe, expect, it } from 'vitest'
import { validarFiltroFluxoRenda } from '../../app/application/fluxo-renda.js'

describe('validarFiltroFluxoRenda (fronteira de IPC)', () => {
  it('aceita entrada válida e normaliza padrões', () => {
    expect(validarFiltroFluxoRenda({ ano: null, titular: { tipo: 'consolidado' }, tipos: null })).toEqual({ ano: null, titular: { tipo: 'consolidado' }, tipos: null })
    expect(validarFiltroFluxoRenda({ ano: 2026, titular: { tipo: 'titular', nome: 'Fulano' }, tipos: ['Dividendos', 'Dividendos'] })).toEqual({ ano: 2026, titular: { tipo: 'titular', nome: 'Fulano' }, tipos: ['Dividendos'] })
    expect(validarFiltroFluxoRenda({}).titular).toEqual({ tipo: 'consolidado' })
  })
  it('recusa ano, titular e tipos malformados', () => {
    expect(() => validarFiltroFluxoRenda(null)).toThrow()
    expect(() => validarFiltroFluxoRenda({ ano: '2026' })).toThrow()
    expect(() => validarFiltroFluxoRenda({ ano: 1800 })).toThrow()
    expect(() => validarFiltroFluxoRenda({ titular: { tipo: 'titular', nome: '' } })).toThrow()
    expect(() => validarFiltroFluxoRenda({ titular: { tipo: 'qualquer' } })).toThrow()
    expect(() => validarFiltroFluxoRenda({ tipos: ['Opcoes'] })).toThrow()
    expect(() => validarFiltroFluxoRenda({ tipos: 'Dividendos' })).toThrow()
  })
})
