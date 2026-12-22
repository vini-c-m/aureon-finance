// @vitest-environment jsdom
import { useEffect } from 'react'
import { act, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { GradeCartoes } from './GradeCartoes'
import { CATALOGO_PATRIMONIO_PROVENTOS as catalogo } from './catalogo'

it('renderiza em fluxo e preserva os filhos ao mudar de faixa', async () => {
  const montagem = vi.fn()
  function Cartao() {
    useEffect(() => { montagem() }, [])
    return <>Conteúdo</>
  }
  const cartoes = { 'meus-proventos': <Cartao />, 'resultado-realizado': null }
  vi.stubGlobal('ResizeObserver', undefined)
  const fluxo = render(<GradeCartoes catalogo={catalogo} cartoes={cartoes} />)
  expect(screen.getByTestId('grade-patrimonio-proventos').dataset.faixa).toBe('fluxo')
  expect(fluxo.container.querySelectorAll('[data-cartao]')).toHaveLength(1)
  fluxo.unmount()
  montagem.mockClear()

  const callbacks: ResizeObserverCallback[] = []
  class Observer {
    constructor(callback: ResizeObserverCallback) { callbacks.push(callback) }
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Observer)
  const grade = render(<GradeCartoes catalogo={catalogo} cartoes={cartoes} />)
  for (const [width, faixa, colunas] of [[1130, 'F3', '2'], [1700, 'F4', '4']] as const) {
    await act(async () => {
      callbacks[0]!([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver)
      await new Promise((resolver) => setTimeout(resolver, 30))
    })
    expect(screen.getByTestId('grade-patrimonio-proventos').dataset.faixa).toBe(faixa)
    expect(screen.getByTestId('grade-patrimonio-proventos').dataset.colunas).toBe(colunas)
    expect(grade.container.querySelector('[data-cartao]')?.getAttribute('data-coluna')).toBe('0')
  }
  expect(montagem).toHaveBeenCalledTimes(1)
  grade.unmount()
  vi.unstubAllGlobals()
})
