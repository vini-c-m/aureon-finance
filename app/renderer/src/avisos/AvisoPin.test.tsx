// @vitest-environment jsdom
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ProcessarArquivoResult } from '../../../application/ipc-contract'
import { enfileirarArquivos, reiniciarImportacaoParaTeste } from '../adicionar-documentos/importacao-store'
import { avisarPinMudou } from '../configuracoes/pin-estado'
import { AvisosFlutuantes } from './AvisosFlutuantes'
import { AvisosImersivos, useAvisoImersivo } from './AvisosImersivos'
import { ESPERA_AVISO_PIN_MS, reiniciarAvisoPinParaTeste, useAvisoPin } from './useAvisoPin'

/**  (e: nunca oferecer o PIN quando ele já está ativo ou não se sabe). */
type Pin = { pinAtivo: boolean; indisponivel?: boolean } | 'falha' | 'ausente'
let pin: Pin
let consumido: boolean
const navegar = vi.fn()
const consumirAvisoPin = vi.fn(async () => { const primeira = !consumido; consumido = true; return primeira })
function instalar(estado: Pin) {
  pin = estado
  ;(window as unknown as { aureon: unknown }).aureon = {
    app: { consumirAvisoPin },
    documentos: { processarArquivo: async () => ({ reconhecido: false, mensagem: 'x', motivoRecusa: 'senha', protecao: { slots: ['itauFatura'], guardada: 'nenhuma', digitada: false } }) as unknown as ProcessarArquivoResult },
    ...(estado === 'ausente' ? {} : { privacidade: { estado: async () => { if (pin === 'falha' || pin === 'ausente') throw new Error('x'); return { bloqueado: false, esperaMs: 0, indisponivel: false, ...pin } } } })
  }
}
function Tela({ pronto = true }: { pronto?: boolean }) {
  const imersivo = useAvisoImersivo()
  return (
    <>
      <AvisosFlutuantes navegar={navegar} habilitado={pronto} avisoPin={useAvisoPin(pronto)} ocupado={imersivo !== null} />
      <AvisosImersivos navegar={navegar} habilitado={pronto} />
    </>
  )
}
const aviso = () => screen.queryByTestId('aviso-pin')
const passar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => {
  vi.useFakeTimers()
  navegar.mockReset()
  consumirAvisoPin.mockClear()
  consumido = false
  reiniciarAvisoPinParaTeste()
  reiniciarImportacaoParaTeste()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('quando aparece', () => {
  it('sem PIN: depois de a interface carregar, uma vez, mesmo no StrictMode', async () => {
    instalar({ pinAtivo: false })
    render(<StrictMode><Tela /></StrictMode>)
    await passar(ESPERA_AVISO_PIN_MS - 100)
    expect(aviso()).toBeNull()
    await passar(200)
    expect(aviso()).toHaveTextContent('Proteja suas informações')
    expect(aviso()).toHaveTextContent('Cadastre um PIN para restringir o acesso à interface do Aureon.')
    expect(aviso()).not.toHaveTextContent(/criptograf|cifr|banco de dados/i)
    expect(consumirAvisoPin).toHaveBeenCalledTimes(1)
  })
  it('PIN ativo, ilegível, indisponível ou sem a ponte: nunca oferece e não gasta o aviso da execução', async () => {
    for (const estado of [{ pinAtivo: true }, 'falha', { pinAtivo: false, indisponivel: true }, 'ausente'] as Pin[]) {
      reiniciarAvisoPinParaTeste()
      instalar(estado)
      render(<Tela />)
      await passar(ESPERA_AVISO_PIN_MS * 3)
      expect(aviso(), JSON.stringify(estado)).toBeNull()
      cleanup()
    }
    expect(consumirAvisoPin).not.toHaveBeenCalled()
  })
  it('nunca sobre a tela de bloqueio nem com o Tour aberto; aparece quando a interface fica pronta', async () => {
    instalar({ pinAtivo: false })
    const { rerender } = render(<Tela pronto={false} />)
    await passar(ESPERA_AVISO_PIN_MS * 2)
    expect(aviso()).toBeNull()
    rerender(<Tela pronto />)
    await passar(ESPERA_AVISO_PIN_MS)
    expect(aviso()).not.toBeNull()
  })
})

describe('uma vez por execução', () => {
  it('dispensado não volta: nem ao navegar (remontar), nem ao recarregar a página', async () => {
    for (const id of ['fechar', 'depois']) {
      reiniciarAvisoPinParaTeste()
      consumido = false
      instalar({ pinAtivo: false })
      const { unmount } = render(<Tela />)
      await passar(ESPERA_AVISO_PIN_MS)
      fireEvent.click(screen.getByTestId(`aviso-pin-${id}`))
      await passar(300)
      expect(aviso()).toBeNull()
      unmount()
      render(<Tela />)
      await passar(ESPERA_AVISO_PIN_MS * 2)
      expect(aviso()).toBeNull()
      cleanup()
      reiniciarAvisoPinParaTeste() // recarga: a memória da página se perde, a do processo principal não
      render(<Tela />)
      await passar(ESPERA_AVISO_PIN_MS * 2)
      expect(aviso()).toBeNull()
      cleanup()
    }
  })
  it('desmontar antes da hora não deixa temporizador nem gasta o aviso', async () => {
    instalar({ pinAtivo: false })
    const base = vi.getTimerCount()
    const { unmount } = render(<Tela />)
    unmount()
    expect(vi.getTimerCount()).toBe(base)
    await passar(ESPERA_AVISO_PIN_MS * 2)
    expect(consumirAvisoPin).not.toHaveBeenCalled()
  })
})

describe('ações e convivência', () => {
  it('Cadastrar PIN abre a seção de segurança; o aviso some quando o PIN passa a existir', async () => {
    instalar({ pinAtivo: false })
    render(<Tela />)
    await passar(ESPERA_AVISO_PIN_MS)
    pin = { pinAtivo: true }
    await act(async () => { avisarPinMudou(); await Promise.resolve() })
    await passar(10)
    expect(aviso()).toBeNull()
    cleanup()
    reiniciarAvisoPinParaTeste()
    consumido = false
    instalar({ pinAtivo: false })
    render(<Tela />)
    await passar(ESPERA_AVISO_PIN_MS)
    fireEvent.click(screen.getByTestId('aviso-pin-agora'))
    expect(navegar).toHaveBeenCalledWith('configuracoes', { secaoConfiguracoes: 'seguranca' })
  })
  it('documentos protegidos têm prioridade: um cartão só; o do PIN volta depois', async () => {
    instalar({ pinAtivo: false })
    render(<Tela />)
    await passar(ESPERA_AVISO_PIN_MS)
    expect(aviso()).not.toBeNull()
    const arquivo = new File(['x'], 'x.pdf')
    Object.defineProperty(arquivo, 'arrayBuffer', { value: async () => new Uint8Array([1]).buffer })
    act(() => enfileirarArquivos([arquivo]))
    vi.useRealTimers()
    await screen.findByTestId('aviso-protegidos')
    expect(aviso()).toBeNull()
    fireEvent.click(screen.getByTestId('aviso-protegidos-depois'))
    expect(await screen.findByTestId('aviso-pin')).toBeInTheDocument()
    expect(screen.queryByTestId('aviso-protegidos')).toBeNull()
  })
})
