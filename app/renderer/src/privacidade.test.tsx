// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useLayoutEffect } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { BotaoPrivacidade, useValoresOcultos } from './privacidade'

function Leitor({ id }: { id: string }) {
  const { ocultarValores } = useValoresOcultos()
  return <span data-testid={id}>{ocultarValores ? 'oculto' : 'visivel'}</span>
}

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('modo "Ocultar valores"', () => {
  it('uma tela que monta no mesmo instante da troca nunca fica mostrando valores (a troca entre a leitura inicial e a assinatura não se perde)', () => {
    // O pai troca a preferência num layout effect: depois do render do filho, ANTES dos effects passivos do filho (onde a assinatura acontecia).
    function TrocaAoMontar() {
      const { alternar } = useValoresOcultos()
      useLayoutEffect(() => alternar(), [alternar])
      return <Leitor id="filho" />
    }
    render(<TrocaAoMontar />)
    expect(screen.getByTestId('filho').textContent).toBe('oculto')
  })

  it('todas as instâncias reagem ao controle único e a preferência persiste como booleano puro', () => {
    render(<><BotaoPrivacidade /><Leitor id="a" /><Leitor id="b" /></>)
    expect(screen.getByTestId('a').textContent).toBe('visivel')
    fireEvent.click(screen.getByTestId('botao-ocultar-valores'))
    expect(screen.getByTestId('a').textContent).toBe('oculto')
    expect(screen.getByTestId('b').textContent).toBe('oculto')
    expect(screen.getByTestId('botao-ocultar-valores').getAttribute('aria-pressed')).toBe('true')
    expect(localStorage.getItem('aureon:ocultarValores')).toBe('true')
    fireEvent.click(screen.getByTestId('botao-ocultar-valores'))
    expect(screen.getByTestId('b').textContent).toBe('visivel')
    expect(localStorage.getItem('aureon:ocultarValores')).toBe('false')
  })

  it('storage que recusa a escrita não quebra a tela: a troca vale na sessão', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('sem storage') })
    render(<><BotaoPrivacidade /><Leitor id="a" /></>)
    act(() => { fireEvent.click(screen.getByTestId('botao-ocultar-valores')) })
    expect(screen.getByTestId('a').textContent).toBe('oculto')
    act(() => { fireEvent.click(screen.getByTestId('botao-ocultar-valores')) })
    expect(screen.getByTestId('a').textContent).toBe('visivel')
  })
})
