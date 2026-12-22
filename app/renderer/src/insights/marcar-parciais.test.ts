import { describe, expect, it } from 'vitest'
import { marcarParciais } from './marcar-parciais'
import type { InsightVisual } from './tipos'

/** Todo destaque de mês parcial leva o selo e o motivo, sem perder a ressalva que já tinha. */
describe('marcarParciais', () => {
  it('prefixa o selo', () => {
    const itens = [{ id: 'a', ressalva: undefined }, { id: 'b', ressalva: 'Outra ressalva.' }] as unknown as InsightVisual[]
    marcarParciais(itens, ['promocao-incompleta'])
    expect(itens[0]!.ressalva).toBe('Parcial: há processamento pendente ou não verificado.')
    expect(itens[1]!.ressalva).toBe('Parcial: há processamento pendente ou não verificado. Outra ressalva.')
  })
})
