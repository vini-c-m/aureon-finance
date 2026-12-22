// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { instalarBrilhoCards } from './motorBrilho'

/** O motor do brilho dos cards é passivo (nunca intercepta evento), único, e limpa tudo ao desinstalar. */
let fila: FrameRequestCallback[] = []
let agora = 0
const avancar = (ms: number) => { agora += ms; const f = fila; fila = []; f.forEach((cb) => cb(agora)) }
let reduzido = false

beforeEach(() => {
  fila = []; agora = 0; reduzido = false
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { fila.push(cb); return fila.length })
  vi.stubGlobal('cancelAnimationFrame', () => { fila = [] })
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') ? reduzido : false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  document.body.innerHTML = '<div class="card" id="a"></div><div class="card" id="b"></div>'
  const rect = (l: number, t: number) => ({ left: l, top: t, right: l + 300, bottom: t + 200, width: 300, height: 200, x: l, y: t, toJSON: () => ({}) })
  document.getElementById('a')!.getBoundingClientRect = () => rect(0, 0) as DOMRect
  document.getElementById('b')!.getBoundingClientRect = () => rect(2000, 2000) as DOMRect
})
afterEach(() => { vi.unstubAllGlobals(); document.documentElement.removeAttribute('data-brilho-cards') })

const OP = { seletor: '.card', glowRgb: '0, 153, 102', enableBorderGlow: true, enableSpotlight: true, spotlightRadius: 300, clickEffect: true }

describe('instalarBrilhoCards', () => {
  it('liga o atributo e as variáveis de tema; desinstalar remove tudo (atributo, variáveis, variáveis dos cards)', () => {
    const desinstalar = instalarBrilhoCards(OP)
    expect(document.documentElement.hasAttribute('data-brilho-cards')).toBe(true)
    expect(document.documentElement.style.getPropertyValue('--bc-glow-rgb')).toBe('0, 153, 102')
    document.dispatchEvent(new PointerEvent('pointermove', { clientX: 100, clientY: 100 }))
    avancar(20); avancar(300)
    expect(document.getElementById('a')!.style.getPropertyValue('--bc-hot')).not.toBe('')
    desinstalar()
    expect(document.documentElement.hasAttribute('data-brilho-cards')).toBe(false)
    expect(document.documentElement.style.getPropertyValue('--bc-glow-rgb')).toBe('')
    expect(document.getElementById('a')!.style.getPropertyValue('--bc-hot')).toBe('')
  })

  it('só o card sob o cursor fica com spotlight; o distante não recebe escrita nenhuma', () => {
    instalarBrilhoCards(OP)
    document.dispatchEvent(new PointerEvent('pointermove', { clientX: 150, clientY: 100 }))
    for (let i = 0; i < 30; i++) avancar(16)
    expect(Number(document.getElementById('a')!.style.getPropertyValue('--bc-hot'))).toBeGreaterThan(0.9)
    expect(document.getElementById('b')!.style.getPropertyValue('--bc-hot')).toBe('')
  })

  it('é passivo: pointerdown/pointermove nunca são cancelados nem interrompidos, e a onda de clique é só variável CSS', () => {
    instalarBrilhoCards(OP)
    const ev = new PointerEvent('pointerdown', { clientX: 50, clientY: 50, cancelable: true, bubbles: true })
    const parar = vi.spyOn(ev, 'stopPropagation')
    document.getElementById('a')!.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
    expect(parar).not.toHaveBeenCalled()
    avancar(16); avancar(100)
    expect(Number(document.getElementById('a')!.style.getPropertyValue('--bc-wa'))).toBeGreaterThan(0)
    expect(document.getElementById('a')!.getAttribute('role')).toBeNull() // card não vira botão
    expect(document.getElementById('a')!.getAttribute('tabindex')).toBeNull()
  })

  it('com movimento reduzido não há onda de clique', () => {
    reduzido = true
    instalarBrilhoCards(OP)
    document.getElementById('a')!.dispatchEvent(new PointerEvent('pointerdown', { clientX: 50, clientY: 50, bubbles: true }))
    avancar(16); avancar(100)
    const wa = document.getElementById('a')!.style.getPropertyValue('--bc-wa')
    expect(wa === '' || Number(wa) === 0).toBe(true)
  })

  it('motor ocioso: sem movimento nenhum quadro fica agendado', () => {
    instalarBrilhoCards(OP)
    expect(fila).toHaveLength(0)
    document.dispatchEvent(new PointerEvent('pointermove', { clientX: 10, clientY: 10 }))
    expect(fila.length).toBeGreaterThan(0)
    for (let i = 0; i < 200; i++) avancar(16)
    expect(fila).toHaveLength(0) // assentou e parou
  })
})
