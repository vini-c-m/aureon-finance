// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, waitFor } from '@testing-library/react'

// WebGL "disponível" e cena 3D trocada por um espião: prova o que as barras mensais ENTREGAM à cena (alturas, barra ativa), sem GPU.
vi.mock('../charts/webgl3d', () => ({ webglDisponivel: () => true }))
const capturado: { props?: { base: number; faixas: Array<{ cx0: number; passo: number; largura: number; barras: Array<{ altura: number; opacidade: number }> }>; ativa?: { faixa: number; indice: number } | null; elevacao?: number; aoElevar?: (px: number[][]) => void } } = {}
vi.mock('../charts/Barras3D', () => ({
  default: (p: NonNullable<typeof capturado.props>) => {
    capturado.props = p
    return <div data-testid="barras-3d-espiao" />
  }
}))
const { BarrasMes } = await import('./BarrasMes')

const itens = [
  { competencia: '2026-01', valor: '1000.00' },
  { competencia: '2026-02', valor: '-500.00' },
  { competencia: '2026-03', valor: '250.00' }
]
const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect

afterEach(() => vi.restoreAllMocks())

describe('BarrasMes em 3D — barra individual, sem propagação e sem mexer nos valores', () => {
  it('só a barra sob o cursor fica ativa (valor negativo incluso); o vão e fora não acionam; as alturas entregues não mudam', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('performance__meses')) return rect(0, 0, 300, 82)
      if (this.classList.contains('b')) {
        const i = [...this.parentElement!.parentElement!.querySelectorAll('.b')].indexOf(this)
        const h = parseFloat(this.style.height)
        return rect(40 + i * 100, 82 - h, 24, h)
      }
      return rect(0, 0, 0, 0)
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(82)

    const { container } = render(
      <BarrasMes itens={itens} selecionada="2026-03" negativo rotuloValor={(v) => v} tituloValor={(v) => v} rotuloCompetencia={(c) => c} />
    )
    await waitFor(() => expect(capturado.props?.faixas[0]?.barras).toHaveLength(3))
    const p = capturado.props!
    expect(p.elevacao).toBe(4)
    expect(p.faixas[0]!.barras.map((b) => b.altura)).toEqual([40, 20, 10]) // alturas = as do layout (|valor|/max × 40), negativo incluso
    expect(p.faixas[0]!.barras.map((b) => b.opacidade)).toEqual([1, 0.4, 1])
    const antes = JSON.stringify(p.faixas)
    const raiz = container.querySelector('.performance__meses')!
    const sobre = (i: number, f: number) => ({ clientX: p.faixas[0]!.cx0 + i * p.faixas[0]!.passo, clientY: p.base - p.faixas[0]!.barras[i]!.altura * f })

    fireEvent.mouseMove(raiz, sobre(1, 0.5)) // barra do valor NEGATIVO: é elevada como as outras (altura por magnitude)
    await waitFor(() => expect(capturado.props!.ativa).toEqual({ faixa: 0, indice: 1 }))
    fireEvent.mouseMove(raiz, sobre(0, 0.5))
    await waitFor(() => expect(capturado.props!.ativa).toEqual({ faixa: 0, indice: 0 })) // só UMA: nunca a anterior nem as vizinhas
    fireEvent.mouseMove(raiz, { clientX: 40 + 50, clientY: 30 }) // vão entre as barras
    await waitFor(() => expect(capturado.props!.ativa).toBeNull())
    fireEvent.mouseMove(raiz, sobre(2, 0.5))
    await waitFor(() => expect(capturado.props!.ativa).toEqual({ faixa: 0, indice: 2 }))
    fireEvent.mouseLeave(raiz)
    await waitFor(() => expect(capturado.props!.ativa).toBeNull())
    expect(JSON.stringify(capturado.props!.faixas)).toBe(antes)

    // o rótulo do valor acompanha a barra elevada (só transform) e volta ao lugar
    const vv = container.querySelectorAll<HTMLElement>('.vv')
    capturado.props!.aoElevar!([[0, 4, 0]])
    expect(vv[1]!.style.transform).toBe('translateY(-4px)')
    expect(vv[0]!.style.transform).toBe('')
    capturado.props!.aoElevar!([[0, 0, 0]])
    expect(vv[1]!.style.transform).toBe('')
  })
})
