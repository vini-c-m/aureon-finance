import { expect, it } from 'vitest'
import { CATALOGOS, spanEfetivo } from './catalogo'

it('limita spans pela largura e mantém identificadores únicos', () => {
  for (const catalogo of CATALOGOS) expect(new Set(catalogo.cartoes.map(({ id }) => id)).size).toBe(catalogo.cartoes.length)
  const def = CATALOGOS[0]!.cartoes[0]!
  expect(spanEfetivo(def, 'F4', 4, 400, 1)).toBe(2)
  expect(spanEfetivo(def, 'F4', 4, 400, 4)).toBe(4)
  expect(spanEfetivo({ ...def, spanMax: { F4: 3 } }, 'F4', 4, 400, 4)).toBe(3)
  expect(spanEfetivo(def, 'F2', 2, 500)).toBe(2)
})
