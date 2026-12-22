import { describe, expect, it } from 'vitest'
import { escolherVigenteDeVersoesIdenticas } from '../../../app/domain/escopo-fatura'

const v = (documentoFisicoId: string, correcoesManuais = 0, estado = 'equivalente') => ({ documentoFisicoId, estado, correcoesManuais })

describe('vigente automático de versões idênticas', () => {
  it('sem correções manuais: o menor id, qualquer que seja a ordem de chegada', () => {
    expect(escolherVigenteDeVersoesIdenticas([v('b'), v('a'), v('c')])).toBe('a')
    expect(escolherVigenteDeVersoesIdenticas([v('c'), v('b')])).toBe('b')
  })
  it('uma só versão com correções manuais: ela vigora (a decisão da pessoa nunca fica de fora)', () => {
    expect(escolherVigenteDeVersoesIdenticas([v('a'), v('b', 2), v('c')])).toBe('b')
  })
  it('duas ou mais versões com correções manuais: não escolhe — a pessoa decide', () => {
    expect(escolherVigenteDeVersoesIdenticas([v('a', 1), v('b', 1)])).toBeNull()
  })
  it('grupo de um só, ou com qualquer versão que não seja equivalente: sem vigente automático', () => {
    expect(escolherVigenteDeVersoesIdenticas([v('a')])).toBeNull()
    expect(escolherVigenteDeVersoesIdenticas([])).toBeNull()
    expect(escolherVigenteDeVersoesIdenticas([v('a'), v('b', 0, 'conteudo-distinto')])).toBeNull()
    expect(escolherVigenteDeVersoesIdenticas([v('a'), v('b', 0, 'conflito')])).toBeNull()
    expect(escolherVigenteDeVersoesIdenticas([v('a'), v('b', 0, 'indeterminado')])).toBeNull()
  })
})
