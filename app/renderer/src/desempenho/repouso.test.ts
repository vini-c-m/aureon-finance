// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aoMudarRepouso, emRepouso, instalarRepouso, OCIOSIDADE_MS, reiniciarRepousoParaTeste } from './repouso'

/**
 * O repouso das animações contínuas — sem foco, janela oculta ou 60 s sem uso — e a volta imediata ao primeiro sinal de uso. Um único conjunto de
 * ouvintes e um único temporizador, instalados uma vez (nada se acumula).
 */
const html = () => document.documentElement.dataset['repouso']

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-25T12:00:00Z'))
  reiniciarRepousoParaTeste()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('repouso das animações', () => {
  it('instalar é idempotente: chamadas repetidas não acumulam ouvintes nem temporizadores', () => {
    const espiao = vi.spyOn(window, 'addEventListener')
    instalarRepouso()
    const primeira = espiao.mock.calls.length
    instalarRepouso()
    instalarRepouso()
    expect(espiao.mock.calls.length).toBe(primeira)
    expect(vi.getTimerCount()).toBeLessThanOrEqual(1)
    espiao.mockRestore()
  })

  it('perder o foco entra em repouso; recuperar o foco volta e avisa quem escuta', () => {
    instalarRepouso()
    const avisos: boolean[] = []
    const parar = aoMudarRepouso((r) => avisos.push(r))
    expect(emRepouso()).toBe(false)
    window.dispatchEvent(new Event('blur'))
    expect(emRepouso()).toBe(true)
    expect(html()).toBe('true')
    window.dispatchEvent(new Event('focus'))
    expect(emRepouso()).toBe(false)
    expect(html()).toBe('false')
    expect(avisos).toEqual([true, false])
    parar()
    window.dispatchEvent(new Event('blur'))
    expect(avisos).toEqual([true, false]) // depois de cancelar a assinatura, nada mais chega
    window.dispatchEvent(new Event('focus'))
  })

  it('60 s sem nenhuma interação: repouso; qualquer movimento do mouse volta', () => {
    instalarRepouso()
    vi.advanceTimersByTime(OCIOSIDADE_MS - 1000)
    expect(emRepouso()).toBe(false)
    vi.advanceTimersByTime(2000)
    expect(emRepouso()).toBe(true)
    window.dispatchEvent(new Event('pointermove'))
    expect(emRepouso()).toBe(false)
  })

  it('uso dentro da janela de 60 s adia o repouso (não dispara por engano)', () => {
    instalarRepouso()
    vi.advanceTimersByTime(40_000)
    window.dispatchEvent(new Event('keydown'))
    vi.advanceTimersByTime(40_000)
    expect(emRepouso()).toBe(false)
    vi.advanceTimersByTime(25_000)
    expect(emRepouso()).toBe(true)
    window.dispatchEvent(new Event('wheel'))
  })

  it('janela oculta (minimizada) entra em repouso e ao voltar a ficar visível retoma', () => {
    instalarRepouso()
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(emRepouso()).toBe(true)
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(emRepouso()).toBe(false)
  })

  it('várias causas ao mesmo tempo: só sai do repouso quando TODAS cessam', () => {
    instalarRepouso()
    window.dispatchEvent(new Event('blur'))
    vi.advanceTimersByTime(OCIOSIDADE_MS + 2000)
    expect(emRepouso()).toBe(true)
    window.dispatchEvent(new Event('pointermove')) // uso enquanto sem foco não basta
    expect(emRepouso()).toBe(true)
    window.dispatchEvent(new Event('focus'))
    expect(emRepouso()).toBe(false)
  })
})
