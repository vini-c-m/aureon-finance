// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ValorContagemInteiro, ValorContagemMoeda } from './ValorContagem'

/** Abertura no notebook de teste (16/12): a contagem desenhava um valor parcial como se fosse o total. Com visor, quadros e tempo correndo, nada além do valor final pode existir no elemento. */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] })
  vi.stubGlobal('IntersectionObserver', class { constructor(private f: (e: unknown[]) => void) {} observe() { this.f([{ isIntersecting: true }]) } disconnect() {} unobserve() {} })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('indicadores: só o valor final, em todos os quadros', () => {
  it.each([
    ['entradas', <ValorContagemMoeda key="e" decimal="45690.98" texto="R$ 45.690,98" />, 'R$ 45.690,98'],
    ['negativo', <ValorContagemMoeda key="n" decimal="-1106.06" texto="- R$ 1.106,06" />, '- R$ 1.106,06'],
    ['patrimônio', <ValorContagemInteiro key="p" inteiro="620.528" />, '620.528']
  ])('%s', (_n, el, final) => {
    render(<span data-testid="v">{el}</span>)
    const vistos = new Set<string>()
    for (let i = 0; i < 90; i++) {
      const caixa = screen.getByTestId('v')
      vistos.add(caixa.textContent!)
      for (const e of caixa.querySelectorAll('*')) for (const a of e.attributes) if (/\d/.test(a.value)) vistos.add(`${a.name}=${a.value}`)
      act(() => { vi.advanceTimersByTime(16) })
    }
    expect([...vistos]).toEqual([final])
  })
  it('valor que muda aparece já no valor novo', () => {
    const r = render(<span data-testid="v"><ValorContagemMoeda decimal="1200.00" texto="R$ 1.200,00" /></span>)
    r.rerender(<span data-testid="v"><ValorContagemMoeda decimal="1500.00" texto="R$ 1.500,00" /></span>)
    expect(screen.getByTestId('v').textContent).toBe('R$ 1.500,00')
  })
  it('o CSS não desenha conteúdo próprio nem esconde o texto por fase', () => {
    const css = readFileSync(path.resolve(process.cwd(), 'app/renderer/src/animacoes/fundo-contagem.css'), 'utf8')
    expect(css).not.toMatch(/content:|attr\(|transparent|infinite/)
  })
})
