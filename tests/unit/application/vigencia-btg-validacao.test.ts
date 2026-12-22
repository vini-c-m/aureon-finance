import { describe, expect, it } from 'vitest'
import { validarAplicarVigenciaBtgInput } from '../../../app/application/vigencia-btg-pendencias.js'

describe('QA-BTG-01 — fronteira de IPC da decisão de vigência BTG', () => {
  it('aceita só referência opaca, impressão de 32 hex e decisão adotar/descartar', () => {
    expect(validarAplicarVigenciaBtgInput({ ref: 'c1', impressao: 'a'.repeat(32), decisao: 'adotar' })).toEqual({ ref: 'c1', impressao: 'a'.repeat(32), decisao: 'adotar' })
    expect(validarAplicarVigenciaBtgInput({ ref: 'c12', impressao: 'b'.repeat(32), decisao: 'descartar' }).decisao).toBe('descartar')
  })

  it('rejeita referência, impressão ou decisão malformadas', () => {
    expect(() => validarAplicarVigenciaBtgInput({ ref: '../x', impressao: 'a'.repeat(32), decisao: 'adotar' })).toThrow()
    expect(() => validarAplicarVigenciaBtgInput({ ref: 'c0', impressao: 'a'.repeat(32), decisao: 'adotar' })).toThrow()
    expect(() => validarAplicarVigenciaBtgInput({ ref: 'c1', impressao: 'zz', decisao: 'adotar' })).toThrow()
    expect(() => validarAplicarVigenciaBtgInput({ ref: 'c1', impressao: 'a'.repeat(32), decisao: 'somar' })).toThrow()
    expect(() => validarAplicarVigenciaBtgInput(null)).toThrow()
  })
})
