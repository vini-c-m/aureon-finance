// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { calcularInclinacao, normalizarPonteiro, TiltCard } from './TiltCard'

const RETANGULO = { left: 100, top: 100, width: 400, height: 200 }

describe('TiltCard — matemática da inclinação', () => {
  it('normaliza o ponteiro em [-1, 1] a partir do centro e limita nas bordas', () => {
    expect(normalizarPonteiro(300, 200, RETANGULO)).toEqual({ nx: 0, ny: 0 })
    expect(normalizarPonteiro(100, 100, RETANGULO)).toEqual({ nx: -1, ny: -1 })
    expect(normalizarPonteiro(500, 300, RETANGULO)).toEqual({ nx: 1, ny: 1 })
    expect(normalizarPonteiro(9999, -9999, RETANGULO)).toEqual({ nx: 1, ny: -1 })
    expect(normalizarPonteiro(1, 1, { left: 0, top: 0, width: 0, height: 0 })).toEqual({ nx: 0, ny: 0 })
  })

  it('gravitate (igual ao 21st.dev): a borda do cursor se ERGUE em direção a ele — topo: rotateX negativo; direita: rotateY negativo; centro não inclina', () => {
    expect(calcularInclinacao(0, 0, 'gravitate', 8)).toEqual({ rx: 0, ry: -0 })
    expect(calcularInclinacao(0, -1, 'gravitate', 8)).toEqual({ rx: -8, ry: -0 }) // cursor no topo
    expect(calcularInclinacao(0, 1, 'gravitate', 8)).toEqual({ rx: 8, ry: -0 }) // embaixo
    expect(calcularInclinacao(1, 0, 'gravitate', 8)).toEqual({ rx: 0, ry: -8 }) // direita
    expect(calcularInclinacao(-1, 0, 'gravitate', 8)).toEqual({ rx: 0, ry: 8 }) // esquerda
  })

  it('paridade numérica com a fórmula do componente original: rotateX=(py-0.5)·2L·dir, rotateY=-(px-0.5)·2L·dir', () => {
    for (const [px, py] of [[0.1, 0.9], [0.75, 0.2], [0.5, 0.5], [1, 0]] as const) {
      const { nx, ny } = normalizarPonteiro(100 + px * 400, 100 + py * 200, RETANGULO)
      for (const [efeito, dir] of [['gravitate', 1], ['evade', -1]] as const) {
        const { rx, ry } = calcularInclinacao(nx, ny, efeito, 15)
        expect(rx).toBeCloseTo((py - 0.5) * (15 * 2) * dir, 9)
        expect(ry).toBeCloseTo((px - 0.5) * -(15 * 2) * dir, 9)
      }
    }
  })

  it('evade inverte o sentido; o ângulo nunca passa de tiltLimit e cresce com a proximidade da borda', () => {
    expect(calcularInclinacao(1, -1, 'evade', 8)).toEqual({ rx: 8, ry: 8 })
    expect(Math.abs(calcularInclinacao(0.5, 0, 'gravitate', 8).ry)).toBeLessThan(Math.abs(calcularInclinacao(1, 0, 'gravitate', 8).ry))
    expect(Math.abs(calcularInclinacao(1, 1, 'gravitate', 6).rx)).toBeLessThanOrEqual(6)
  })
})

function reduzido(v: boolean) {
  window.matchMedia = ((q: string) => ({ matches: v && /reduced-motion/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
}
const mover = (el: HTMLElement, x: number, y: number) => fireEvent(el, new MouseEvent('pointermove', { clientX: x, clientY: y, bubbles: true }))
const corpo = () => document.querySelector<HTMLElement>('.tilt-card__corpo')!
const angulos = () => {
  const m = /rotateX\((-?[\d.]+)deg\) rotateY\((-?[\d.]+)deg\) scale\(([\d.]+)\)/.exec(corpo().style.transform)
  return m ? { rx: Number(m[1]), ry: Number(m[2]), s: Number(m[3]) } : null
}
const avancar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('TiltCard — movimento com Pointer Events', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout', 'performance', 'Date'] })
    reduzido(false)
    Element.prototype.getBoundingClientRect = function () { return { ...RETANGULO, x: RETANGULO.left, y: RETANGULO.top, right: 500, bottom: 300, toJSON() {} } as DOMRect }
  })
  afterEach(() => { vi.useRealTimers() })

  it('repouso: sem transform; cursor perto do topo-direita ergue essa borda (rotateX e rotateY negativos), com escala e perspectiva 1200; ao sair volta suavemente ao repouso', async () => {
    render(<TiltCard tiltLimit={8} scale={1.02}><p>conteúdo</p></TiltCard>)
    expect(screen.getByText('conteúdo')).toBeInTheDocument()
    expect(document.querySelector<HTMLElement>('.tilt-card')!.style.perspective).toBe('1200px')
    expect(corpo().style.transform).toBe('')

    const alvo = document.querySelector<HTMLElement>('.tilt-card')!
    mover(alvo, 490, 110) // quase no canto superior direito
    await avancar(600)
    const a = angulos()!
    expect(a.rx).toBeLessThan(-5) // topo vem para o cursor
    expect(a.ry).toBeLessThan(-5) // direita vem para o cursor
    expect(Math.abs(a.rx)).toBeLessThanOrEqual(8)
    expect(Math.abs(a.ry)).toBeLessThanOrEqual(8)
    expect(a.s).toBeCloseTo(1.02, 2)
    expect(Number(corpo().style.getPropertyValue('--tilt-luz'))).toBeGreaterThan(0.9) // spotlight aceso

    fireEvent.pointerLeave(alvo)
    await avancar(50)
    expect(angulos()!.ry).toBeGreaterThan(a.ry) // já está voltando (suave, não instantâneo)
    expect(angulos()!.ry).toBeLessThan(0)
    await avancar(1500)
    expect(corpo().style.transform).toBe('') // repouso exato
  })

  it('o movimento é suave: o primeiro quadro não salta para o alvo', async () => {
    render(<TiltCard tiltLimit={8}><p>x</p></TiltCard>)
    mover(document.querySelector<HTMLElement>('.tilt-card')!, 500, 200)
    await avancar(16)
    const a = angulos()!
    expect(a.ry).toBeLessThan(0)
    expect(a.ry).toBeGreaterThan(-4)
  })

  it('disabled (ex.: digitando o PIN): não inclina; se já estava inclinado, volta ao repouso', async () => {
    const { rerender } = render(<TiltCard><p>x</p></TiltCard>)
    const alvo = document.querySelector<HTMLElement>('.tilt-card')!
    mover(alvo, 490, 110)
    await avancar(300)
    expect(angulos()).not.toBeNull()
    rerender(<TiltCard disabled><p>x</p></TiltCard>)
    await avancar(1500)
    expect(corpo().style.transform).toBe('')
    mover(alvo, 490, 110)
    await avancar(500)
    expect(corpo().style.transform).toBe('')
    expect(alvo).toHaveAttribute('data-ativo', 'nao')
  })

  it('prefers-reduced-motion: nenhuma inclinação', async () => {
    reduzido(true)
    render(<TiltCard><p>x</p></TiltCard>)
    mover(document.querySelector<HTMLElement>('.tilt-card')!, 490, 110)
    await avancar(500)
    expect(corpo().style.transform).toBe('')
  })

  it('repassa role/tabIndex/onClick/teclado ao contêiner (a semântica é de quem usa)', () => {
    const onClick = vi.fn()
    render(<TiltCard role="button" tabIndex={0} aria-label="entrar" onClick={onClick}><p>x</p></TiltCard>)
    const botao = screen.getByRole('button', { name: 'entrar' })
    botao.click()
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(botao).toHaveAttribute('tabindex', '0')
  })

  it('effect="evade" inclina no sentido oposto', async () => {
    render(<TiltCard effect="evade" tiltLimit={8}><p>x</p></TiltCard>)
    mover(document.querySelector<HTMLElement>('.tilt-card')!, 490, 110)
    await avancar(600)
    const a = angulos()!
    expect(a.rx).toBeGreaterThan(5) // evade = a borda foge (afunda)
    expect(a.ry).toBeGreaterThan(5)
  })
})
