import { describe, expect, it } from 'vitest'
import {
  validarDecidirFluxoContaInput,
  validarDesfazerDecisaoFluxoContaInput,
  validarObterRevisaoFluxosContaInput
} from '../../../app/application/revisao-fluxos-conta.js'

describe('validação de entrada (nunca confiar no renderer)', () => {
  const ok = { fluxoRef: 'f1', escopo: ['a1'], natureza: 'aporte-externo', impressao: 'a'.repeat(32), chaveSolicitacao: 'solicitacao-12345' }
  it('aceita o formato canônico e recusa o resto', () => {
    expect(validarDecidirFluxoContaInput(ok)).toEqual(ok)
    expect(validarDesfazerDecisaoFluxoContaInput({ fluxoRef: 'f1', escopo: ['a1'], impressao: 'a'.repeat(32), chaveSolicitacao: 'solicitacao-12345' })).toBeTruthy()
    expect(validarObterRevisaoFluxosContaInput(undefined)).toEqual({})
    expect(validarObterRevisaoFluxosContaInput({ escopo: ['a1', 'a2'] })).toEqual({ escopo: ['a1', 'a2'] })
    const ruins: unknown[] = [
      null,
      [],
      { ...ok, fluxoRef: 'x1' },
      { ...ok, fluxoRef: 'f0' },
      { ...ok, escopo: [] },
      { ...ok, escopo: ['a1', 'a1'] },
      { ...ok, escopo: ['conta-secreta'] },
      { ...ok, natureza: 'receita' },
      { ...ok, impressao: 'xyz' },
      { ...ok, chaveSolicitacao: 'curta' },
      { ...ok, chaveSolicitacao: 'com espaco e simbolos!' }
    ]
    for (const r of ruins) expect(() => validarDecidirFluxoContaInput(r)).toThrow()
    expect(() => validarObterRevisaoFluxosContaInput({ escopo: 'a1' })).toThrow()
  })
})
