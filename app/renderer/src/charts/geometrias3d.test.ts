import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPieSliceGeometry } from 'ddd-charts'
import type { BufferGeometry } from 'three'
import { esquecerGeometriasParaTeste, geometriaDaBarra, geometriaDaFatia, LIMITE_DE_GEOMETRIAS, quantidadeDeGeometriasParaTeste } from './geometrias3d'

afterEach(() => esquecerGeometriasParaTeste())

const posicoes = (g: BufferGeometry) => Array.from(g.getAttribute('position').array)
const fatia = { innerRadius: 1.57, outerRadius: 2, startAngle: 1.5, endAngle: 0.4, depth: 0.73, bevelSize: 0.052 }

describe('cache de geometrias 3D', () => {
  it('mesmos números devolvem a mesma geometria', () => {
    expect(geometriaDaBarra(0.5, 1.2, 0.5, 0.07)).toBe(geometriaDaBarra(0.5, 1.2, 0.5, 0.07))
    expect(geometriaDaFatia(fatia)).toBe(geometriaDaFatia({ ...fatia }))
    expect(quantidadeDeGeometriasParaTeste()).toBe(2)
  })

  it('qualquer número diferente, por menor que seja, gera outra forma — nunca um desenho com dado velho', () => {
    const base = geometriaDaBarra(0.5, 1.2, 0.5, 0.07)
    const outra = geometriaDaBarra(0.5, 1.2000001, 0.5, 0.07)
    expect(outra).not.toBe(base)
    for (const mudanca of Object.keys(fatia) as Array<keyof typeof fatia>) {
      expect(geometriaDaFatia({ ...fatia, [mudanca]: fatia[mudanca] + 0.001 })).not.toBe(geometriaDaFatia(fatia))
    }
    base.computeBoundingBox()
    const alta = geometriaDaBarra(0.5, 2.4, 0.5, 0.07)
    alta.computeBoundingBox()
    expect(base.boundingBox!.max.y - base.boundingBox!.min.y).toBeCloseTo(1.2, 3)
    expect(alta.boundingBox!.max.y - alta.boundingBox!.min.y).toBeCloseTo(2.4, 3)
  })

  it('a fatia é a mesma que o ddd-charts desenharia', () => {
    expect(posicoes(geometriaDaFatia(fatia))).toEqual(posicoes(createPieSliceGeometry(fatia)))
  })

  it('é limitado: descarta a usada há mais tempo (liberando-a) e mantém a recém-usada', () => {
    const primeira = geometriaDaBarra(0.5, 1, 0.5, 0.07)
    const segunda = geometriaDaBarra(0.5, 2, 0.5, 0.07)
    const liberada = vi.fn()
    segunda.addEventListener('dispose', liberada)
    for (let i = 3; i <= LIMITE_DE_GEOMETRIAS; i++) geometriaDaBarra(0.5, i, 0.5, 0.07)
    expect(geometriaDaBarra(0.5, 1, 0.5, 0.07)).toBe(primeira) // volta a ser a mais recente
    geometriaDaBarra(0.5, 1000, 0.5, 0.07)
    expect(quantidadeDeGeometriasParaTeste()).toBe(LIMITE_DE_GEOMETRIAS)
    expect(liberada).toHaveBeenCalledTimes(1)
    expect(geometriaDaBarra(0.5, 1, 0.5, 0.07)).toBe(primeira)
    expect(geometriaDaBarra(0.5, 2, 0.5, 0.07)).not.toBe(segunda)
  })
})
