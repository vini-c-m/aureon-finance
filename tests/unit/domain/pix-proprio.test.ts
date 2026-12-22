import { describe, expect, it } from 'vitest'
import {
  extrairContraparteObservadaPix,
  normalizarIdentidade
} from '../../../app/domain/pix-proprio.js'

describe('pix-proprio — extrairContraparteObservadaPix', () => {
  it('extrai contraparte de "PIX enviado para X"', () => {
    expect(extrairContraparteObservadaPix('PIX enviado para TIM S A')).toEqual({
      direcao: 'enviado',
      nomeNormalizado: 'tim s a'
    })
  })

  it('extrai contraparte de "PIX recebido de X"', () => {
    expect(extrairContraparteObservadaPix('PIX recebido de TIM S A')).toEqual({
      direcao: 'recebido',
      nomeNormalizado: 'tim s a'
    })
  })

  it('extrai contraparte de "PIX RECEBIDO X" sem preposição (molde real do Santander, correção pós-demo)', () => {
    expect(extrairContraparteObservadaPix('PIX RECEBIDO TIM S A')).toEqual({
      direcao: 'recebido',
      nomeNormalizado: 'tim s a'
    })
  })

  it('extrai contraparte de "PIX ENVIADO X" sem preposição (molde real do Santander, correção pós-demo)', () => {
    expect(extrairContraparteObservadaPix('PIX ENVIADO TIM S A')).toEqual({
      direcao: 'enviado',
      nomeNormalizado: 'tim s a'
    })
  })

  it('"Pix recusado"/"Pix estornado" (sem contraparte nomeada) devolvem null — nunca inventa nome', () => {
    expect(extrairContraparteObservadaPix('Pix recusado')).toBeNull()
    expect(extrairContraparteObservadaPix('Pix estornado')).toBeNull()
  })

  it('texto que não é PIX devolve null', () => {
    expect(extrairContraparteObservadaPix('COMPRA MERCADO XYZ')).toBeNull()
  })
})

describe('pix-proprio — normalizarIdentidade', () => {
  it('colapsa espaços e minúsculas', () => {
    expect(normalizarIdentidade('  Fulano   DE Tal  ')).toBe('fulano de tal')
  })
})
