import { expect, it } from 'vitest'
import { colunasDaFaixa, faixaDaLargura } from './faixas'

it('aplica os limites e a histerese nos dois sentidos', () => {
  expect([719, 720, 1099, 1100, 1519, 1520, 2199, 2200, 2999, 3000].map((largura) => faixaDaLargura(largura)))
    .toEqual(['F1', 'F2', 'F2', 'F3', 'F3', 'F4', 'F4', 'F5', 'F5', 'F6'])
  expect(faixaDaLargura(1543, 'F3')).toBe('F3')
  expect(faixaDaLargura(1544, 'F3')).toBe('F4')
  expect(faixaDaLargura(1496, 'F4')).toBe('F4')
  expect(faixaDaLargura(1495, 'F4')).toBe('F3')
  expect(colunasDaFaixa('F3')).toBe(3)
  expect(colunasDaFaixa('F3', { F3: 2 })).toBe(2)
})
