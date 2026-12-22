// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AvisoRevisarDepois, reiniciarAvisoRevisarDepoisParaTeste } from './AvisoRevisarDepois'

/** Aviso discreto de "Revisar depois": uma vez por sessão, só com adiamentos ativos, com acesso direto. */
function resumo(ativas: number) {
  const r = vi.fn().mockResolvedValue({ ativas, itens: [], incompleto: false })
  ;(window as unknown as { aureon: unknown }).aureon = { pendenciasAdiadas: { resumo: r } }
  return r
}
beforeEach(() => reiniciarAvisoRevisarDepoisParaTeste())

describe('AvisoRevisarDepois', () => {
  it('sem adiamentos não aparece', async () => {
    const r = resumo(0)
    render(<AvisoRevisarDepois onAbrirPendencias={vi.fn()} />)
    await vi.waitFor(() => expect(r).toHaveBeenCalled())
    expect(screen.queryByTestId('home-revisar-depois')).not.toBeInTheDocument()
  })

  it('aparece uma vez por sessão, com acesso direto, e não volta ao remontar a Home', async () => {
    resumo(2)
    const abrir = vi.fn()
    const { unmount } = render(<AvisoRevisarDepois onAbrirPendencias={abrir} />)
    expect(await screen.findByTestId('home-revisar-depois')).toHaveTextContent('2 decisões para revisar depois')
    await userEvent.click(screen.getByTestId('home-revisar-depois-abrir'))
    expect(abrir).toHaveBeenCalledTimes(1)
    unmount()
    const r2 = resumo(2)
    render(<AvisoRevisarDepois onAbrirPendencias={abrir} />)
    await new Promise((res) => setTimeout(res, 20))
    expect(r2).not.toHaveBeenCalled() // já avisou nesta sessão: nem consulta de novo
    expect(screen.queryByTestId('home-revisar-depois')).not.toBeInTheDocument()
  })

  it('dispensar só fecha o aviso (não retoma nem resolve nada)', async () => {
    resumo(1)
    render(<AvisoRevisarDepois onAbrirPendencias={vi.fn()} />)
    expect(await screen.findByTestId('home-revisar-depois')).toHaveTextContent('1 decisão para revisar depois')
    await userEvent.click(screen.getByTestId('home-revisar-depois-fechar'))
    expect(screen.queryByTestId('home-revisar-depois')).not.toBeInTheDocument()
  })
})
