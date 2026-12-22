// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { CATALOGO_PATRIMONIO_PROVENTOS as catalogo } from './catalogo'
import { ContextoLayout, BotaoPersonalizar } from './ContextoLayout'
import { GradeCartoes } from './GradeCartoes'
import { CHAVE } from './preferenciasLayout'

it('edita com teclado, anuncia, grava só ao concluir e restaura todas as faixas', async () => {
  const callbacks: ResizeObserverCallback[] = []
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { callbacks.push(callback) }
    observe() {}
    disconnect() {}
  })
  const spy = vi.spyOn(Storage.prototype, 'setItem')
  const Tela = ({ aberta, bloqueada = false }: { aberta: boolean; bloqueada?: boolean }) => <ContextoLayout>
    <BotaoPersonalizar tela={catalogo.telaId} />
    {aberta && <GradeCartoes catalogo={catalogo} bloqueado={bloqueada} cartoes={{
      'meus-proventos': <p>Proventos</p>, 'resultado-realizado': <p>Resultado</p>, 'rendimentos-ano': <p>Anual</p>,
    }} />}
  </ContextoLayout>
  try {
    const vista = render(<Tela aberta />)
    await act(async () => {
      callbacks[0]!([{ contentRect: { width: 1700 } } as ResizeObserverEntry], {} as ResizeObserver)
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    const botao = screen.getByTestId('personalizar-layout')
    expect(botao).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByRole('button', { name: 'Mover Meus Proventos' })).toBeNull()
    fireEvent.click(botao)
    expect(botao).toHaveAttribute('aria-pressed', 'true')
    const mover = screen.getByRole('button', { name: 'Mover Meus Proventos' })
    mover.focus()
    fireEvent.keyDown(mover, { code: 'Space', key: ' ' })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    fireEvent.keyDown(document, { code: 'ArrowDown', key: 'ArrowDown' })
    expect(spy).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { code: 'Space', key: ' ' })
    const largura = screen.getByRole('button', { name: 'Largura de Meus Proventos: 2 de 4 colunas' })
    fireEvent.keyDown(largura, { key: 'ArrowRight' })
    expect(screen.getByText('Largura de Meus Proventos: 3 de 4 colunas.')).toBeInTheDocument()
    fireEvent.keyDown(largura, { key: 'Escape' })
    expect(spy).not.toHaveBeenCalled()
    expect(botao).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(botao)
    fireEvent.click(screen.getByRole('button', { name: 'Mover Meus Proventos para depois' }))
    const concluir = () => fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: 'Concluir' }))
    concluir()
    expect(spy).toHaveBeenCalledTimes(1)
    expect(JSON.parse(localStorage.getItem(CHAVE)!).layouts[catalogo.telaId].F4.ordem[0]).toBe('resultado-realizado')
    fireEvent.click(botao)
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar automático' }))
    expect(spy).toHaveBeenCalledTimes(1)
    concluir()
    expect(JSON.parse(localStorage.getItem(CHAVE)!).layouts[catalogo.telaId]).toEqual({})
    fireEvent.click(botao)
    vista.rerender(<Tela aberta bloqueada />)
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(screen.queryByTestId('personalizar-layout')).toBeNull()
    vista.rerender(<Tela aberta />)
    fireEvent.click(screen.getByTestId('personalizar-layout'))
    vista.rerender(<Tela aberta={false} />)
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(screen.getByText('Edição do layout cancelada.')).toBeInTheDocument()
    expect(spy).toHaveBeenCalledTimes(2)
  } finally {
    spy.mockRestore()
    vi.unstubAllGlobals()
    localStorage.clear()
  }
})
