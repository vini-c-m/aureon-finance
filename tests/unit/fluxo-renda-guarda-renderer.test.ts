import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

/** Guarda estática: o renderer só apresenta o DTO — sem parse numérico nem aritmética monetária própria. */
describe('Fluxo de Renda — o renderer não calcula regra financeira', () => {
  for (const arquivo of ['FluxoRenda.tsx', 'FluxoRendaGrafico.tsx']) {
    it(`${arquivo} não faz parse numérico monetário nem soma de valores`, () => {
      const src = readFileSync(`app/renderer/src/patrimonio/${arquivo}`, 'utf-8')
      expect(src).not.toMatch(/parseFloat\(/)
      expect(src).not.toMatch(/\.reduce\(\s*\(\s*\w+\s*,\s*\w+\s*\)\s*=>\s*\w+\s*\+\s*\w+\??\.(valor|centavos|total)/)
      expect(src).not.toMatch(/Number\(\s*\w+\.valor\s*\)\s*[-+*/]/)
    })
  }
  it('FluxoRenda.tsx não interpreta texto de aviso (estado vem do enum do backend)', () => {
    const src = readFileSync('app/renderer/src/patrimonio/FluxoRenda.tsx', 'utf-8')
    expect(src).not.toMatch(/\.includes\('(parcial|cobertura|sem doc)/i)
  })
})
