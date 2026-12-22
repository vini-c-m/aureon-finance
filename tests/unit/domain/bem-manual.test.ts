import { describe, expect, it } from 'vitest'
import { BemManualInvalidoError, resumirDeclarado, validarChaveSolicitacaoBem, validarDadosBemManual } from '../../../app/domain/bem-manual.js'

const valido = { descricao: '  Apartamento   centro ', tipo: ' Imóvel ', valorCentavos: 45_000_000, dataReferencia: '2026-09-01' }

describe('bem manual — validação (nunca infere tipo, valor nem data)', () => {
  it('normaliza espaços e preserva os dados declarados', () => {
    expect(validarDadosBemManual(valido)).toEqual({ descricao: 'Apartamento centro', tipo: 'Imóvel', valorCentavos: 45_000_000, dataReferencia: '2026-09-01' })
  })
  it.each([
    ['descricao vazia', { ...valido, descricao: '   ' }, 'descricao'],
    ['descricao ausente', { ...valido, descricao: undefined }, 'descricao'],
    ['descricao longa', { ...valido, descricao: 'x'.repeat(201) }, 'descricao'],
    ['tipo vazio', { ...valido, tipo: '' }, 'tipo'],
    ['tipo longo', { ...valido, tipo: 'x'.repeat(81) }, 'tipo'],
    ['valor zero', { ...valido, valorCentavos: 0 }, 'valor'],
    ['valor negativo', { ...valido, valorCentavos: -1 }, 'valor'],
    ['valor fracionário', { ...valido, valorCentavos: 10.5 }, 'valor'],
    ['valor texto', { ...valido, valorCentavos: '100' }, 'valor'],
    ['data inválida', { ...valido, dataReferencia: '2026-02-30' }, 'data'],
    ['data em outro formato', { ...valido, dataReferencia: '01/09/2026' }, 'data']
  ])('recusa %s', (_nome, entrada, campo) => {
    try {
      validarDadosBemManual(entrada as never)
      expect.fail('deveria recusar')
    } catch (e) {
      expect(e).toBeInstanceOf(BemManualInvalidoError)
      expect((e as BemManualInvalidoError).campo).toBe(campo)
    }
  })
  it('chave de solicitação: 8–128 caracteres seguros', () => {
    expect(validarChaveSolicitacaoBem('bem-12345678')).toBe('bem-12345678')
    expect(() => validarChaveSolicitacaoBem('curta')).toThrow(BemManualInvalidoError)
    expect(() => validarChaveSolicitacaoBem('com espaço aqui')).toThrow(BemManualInvalidoError)
    expect(() => validarChaveSolicitacaoBem(42)).toThrow(BemManualInvalidoError)
  })
})

describe('resumirDeclarado — subtotal só entre bens manuais, aritmética inteira', () => {
  it('sem bens não há subtotal (ausência ≠ zero)', () => {
    expect(resumirDeclarado([])).toEqual({ subtotalCentavos: null, participacoes: [] })
  })
  it('subtotal e participação em pontos-base', () => {
    const r = resumirDeclarado([
      { chave: 'a', valorCentavos: 75_00 },
      { chave: 'b', valorCentavos: 25_00 }
    ])
    expect(r.subtotalCentavos).toBe(100_00)
    expect(r.participacoes).toEqual([
      { chave: 'a', pontosBase: 7500 },
      { chave: 'b', pontosBase: 2500 }
    ])
  })
  it('um único bem tem 100,00% do subtotal declarado', () => {
    expect(resumirDeclarado([{ chave: 'a', valorCentavos: 1 }]).participacoes).toEqual([{ chave: 'a', pontosBase: 10000 }])
  })
})
