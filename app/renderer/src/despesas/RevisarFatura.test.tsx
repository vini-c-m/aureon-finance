// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { RevisarFatura } from './RevisarFatura'

/** Ao abrir, o painel de revisão rola até a vista e o foco vai ao título; sem compras revisáveis, a mensagem diz por quê. */
const rolar = vi.fn()
beforeEach(() => {
  rolar.mockReset()
  ;(HTMLElement.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = rolar
  ;(window as unknown as { aureon: unknown }).aureon = {
    movimentacoes: { listar: vi.fn(async () => []) },
    taxonomia: { listar: vi.fn(async () => []) },
    terceiros: { nomes: vi.fn(async () => []) }
  }
})
afterEach(() => cleanup())

describe('RevisarFatura', () => {
  it('abre com rolagem até o painel e foco no título; vazio explica o motivo', async () => {
    render(<RevisarFatura documentoFisicoId="d1" documentoRef="r1" nomeArquivo="Fatura ficticia.pdf" onFechar={() => undefined} onAlterou={() => undefined} />)
    expect(screen.getByTestId('revisar-fatura-titulo')).toHaveFocus()
    expect(rolar).toHaveBeenCalled()
    await waitFor(() => expect(screen.getByTestId('revisar-fatura-vazio')).toHaveTextContent('não há o que revisar aqui'))
  })
})
