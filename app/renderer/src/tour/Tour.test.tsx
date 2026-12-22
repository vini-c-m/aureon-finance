// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { Tour } from './Tour'
import { ConviteTour } from './ConviteTour'
import { PASSOS_TOUR } from './passos'
import { limparTourVisto, marcarTourVisto, tourJaVisto } from './preferencia'

/**
 * Tour: 9 passos, foco controlado, encerramento seguro, somente leitura. Nenhuma chamada a `window.aureon` pode acontecer durante o passeio.
 */
function Palco({ navegar }: { navegar: (id: string) => void }) {
  const [aberto, setAberto] = useState(false)
  return (
    <div>
      <div className="app-shell" data-testid="casca">
        <button type="button" data-testid="abrir" onClick={() => setAberto(true)}>Tour</button>
        <div data-tela="home" data-testid="alvo-home" />
      </div>
      <Tour aberto={aberto} aoFechar={() => setAberto(false)} navegar={navegar as never} />
    </div>
  )
}

let chamadasAureon: string[]
beforeEach(() => {
  vi.useFakeTimers()
  limparTourVisto()
  chamadasAureon = []
  // Qualquer acesso a window.aureon durante o passeio é uma violação de "somente leitura".
  Object.defineProperty(window, 'aureon', { configurable: true, get: () => { chamadasAureon.push('acesso'); return {} } })
  window.HTMLElement.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  Reflect.deleteProperty(window, 'aureon')
})

const abrir = async () => {
  const navegar = vi.fn()
  render(<Palco navegar={navegar} />)
  const botao = screen.getByTestId('abrir')
  botao.focus()
  fireEvent.click(botao)
  await act(async () => { await vi.advanceTimersByTimeAsync(50) })
  return { navegar, botao }
}

describe('Tour', () => {
  it('mantém o passo e as ações dentro da janela quando o alvo está abaixo da área visível', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const popover = this.getAttribute('data-testid') === 'tour-passo'
      return { x: 240, y: popover ? 0 : 1800, left: 240, top: popover ? 0 : 1800,
        width: popover ? 380 : 700, height: popover ? 360 : 600,
        right: popover ? 620 : 940, bottom: popover ? 360 : 2400, toJSON: () => ({}) }
    })
    await abrir()
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    const top = Number.parseFloat(screen.getByTestId('tour-passo').style.top)
    expect(top).toBeGreaterThanOrEqual(12)
    expect(top + 360).toBeLessThanOrEqual(window.innerHeight - 12)
    expect(screen.getByTestId('tour-proximo')).toBe(document.activeElement)
  })

  it('abre no passo 1 de 9, com foco em "Próximo", e deixa o app inert por baixo', async () => {
    await abrir()
    expect(PASSOS_TOUR).toHaveLength(9)
    expect(screen.getByTestId('tour-progresso').textContent).toBe('Passo 1 de 9')
    expect(document.activeElement).toBe(screen.getByTestId('tour-proximo'))
    expect(screen.getByTestId('casca').hasAttribute('inert')).toBe(true)
    expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true')
  })

  it('avança e volta pelos 9 passos, navegando para a tela de cada um; "Anterior" some no primeiro e o último vira "Concluir"', async () => {
    const { navegar } = await abrir()
    expect((screen.getByTestId('tour-anterior') as HTMLButtonElement).disabled).toBe(true)
    for (let i = 1; i < 9; i += 1) {
      fireEvent.click(screen.getByTestId('tour-proximo'))
      await act(async () => { await vi.advanceTimersByTimeAsync(50) })
      expect(screen.getByTestId('tour-progresso').textContent).toBe(`Passo ${i + 1} de 9`)
    }
    expect(screen.getByTestId('tour-proximo').textContent).toBe('Concluir')
    fireEvent.click(screen.getByTestId('tour-anterior'))
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(screen.getByTestId('tour-progresso').textContent).toBe('Passo 8 de 9')
    const telas = navegar.mock.calls.map((c) => c[0])
    expect(telas.slice(0, 9)).toEqual(PASSOS_TOUR.map((p) => p.tela))
  })

  it('Esc, Pular e Concluir encerram, devolvem o foco a quem abriu, retiram o inert e marcam como visto', async () => {
    const { botao } = await abrir()
    fireEvent.keyDown(document, { key: 'Escape' })
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(screen.queryByTestId('tour')).toBeNull()
    expect(screen.getByTestId('casca').hasAttribute('inert')).toBe(false)
    expect(document.activeElement).toBe(botao)
    expect(tourJaVisto()).toBe(true)

    // repetível: abre de novo no passo 1
    fireEvent.click(botao)
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(screen.getByTestId('tour-progresso').textContent).toBe('Passo 1 de 9')
    fireEvent.click(screen.getByTestId('tour-pular'))
    expect(screen.queryByTestId('tour')).toBeNull()
    fireEvent.click(botao)
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    for (let i = 0; i < 8; i += 1) fireEvent.click(screen.getByTestId('tour-proximo'))
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    fireEvent.click(screen.getByTestId('tour-proximo'))
    expect(screen.queryByTestId('tour')).toBeNull()
  })

  it('setas navegam e o Tab fica preso dentro do passo', async () => {
    await abrir()
    fireEvent.keyDown(document, { key: 'ArrowRight' })
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(screen.getByTestId('tour-progresso').textContent).toBe('Passo 2 de 9')
    fireEvent.keyDown(document, { key: 'ArrowLeft' })
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(screen.getByTestId('tour-progresso').textContent).toBe('Passo 1 de 9')
    const dialogo = screen.getByRole('dialog')
    for (let i = 0; i < 6; i += 1) {
      fireEvent.keyDown(document, { key: 'Tab' })
      expect(dialogo.contains(document.activeElement)).toBe(true)
    }
  })

  it('encerrar durante a espera do alvo não reabre nem navega depois (sem corrida)', async () => {
    const { navegar } = await abrir()
    const antes = navegar.mock.calls.length
    fireEvent.keyDown(document, { key: 'Escape' })
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(screen.queryByTestId('tour')).toBeNull()
    expect(navegar.mock.calls.length).toBe(antes)
  })

  it('alvo ausente: o passo aparece sem destaque e declara o motivo, sem pular em silêncio', async () => {
    await abrir()
    fireEvent.click(screen.getByTestId('tour-proximo')) // passo 2 (retrospectiva): alvo não existe no palco
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(screen.getByTestId('tour-progresso').textContent).toBe('Passo 2 de 9')
    expect(screen.getByTestId('tour-sem-alvo')).toBeTruthy()
    expect(screen.queryByTestId('tour-luz')).toBeNull()
  })

  it('SOMENTE LEITURA: o passeio inteiro não acessa window.aureon (nenhuma chamada de leitura nem de escrita)', async () => {
    await abrir()
    for (let i = 0; i < 8; i += 1) {
      fireEvent.click(screen.getByTestId('tour-proximo'))
      await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    }
    fireEvent.click(screen.getByTestId('tour-proximo'))
    expect(chamadasAureon).toEqual([])
  })
})

describe('ConviteTour', () => {
  it('aparece só enquanto não visto; "Agora não" dispensa e não volta; "Começar" abre o tour', () => {
    const comecar = vi.fn()
    const { unmount } = render(<ConviteTour aoComecar={comecar} />)
    fireEvent.click(screen.getByTestId('tour-convite-comecar'))
    expect(comecar).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('tour-convite')).toBeNull()
    unmount()
    limparTourVisto()
    render(<ConviteTour aoComecar={comecar} />)
    fireEvent.click(screen.getByTestId('tour-convite-dispensar'))
    expect(screen.queryByTestId('tour-convite')).toBeNull()
    cleanup()
    render(<ConviteTour aoComecar={comecar} />)
    expect(screen.queryByTestId('tour-convite')).toBeNull()
  })

  it('o convite montado some quando o passeio é concluído ou pulado (regressão do E2E real)', () => {
    render(<ConviteTour aoComecar={() => undefined} />)
    expect(screen.getByTestId('tour-convite')).toBeTruthy()
    act(() => marcarTourVisto())
    expect(screen.queryByTestId('tour-convite')).toBeNull()
  })
})
