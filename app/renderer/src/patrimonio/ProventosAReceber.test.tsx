// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { ProventosAReceber } from './ProventosAReceber'
import type { ProventoAReceberIpc } from '../../../application/ipc-contract'

/** "A receber": só apresenta o que o backend entregou; sem itens (ou com falha), a seção não aparece. Fixtures sintéticas. */
function mockar(resposta: ProventoAReceberIpc[] | Error) {
  const listar = vi.fn().mockImplementation(async () => {
    if (resposta instanceof Error) throw resposta
    return resposta
  })
  ;(window as unknown as { aureon: unknown }).aureon = { patrimonio: { listarProventosAReceber: listar } }
  return listar
}

beforeEach(() => { vi.restoreAllMocks() })

describe('ProventosAReceber', () => {
  it('lista os proventos provisionados sem data, sem pedir nenhuma resposta e sem somá-los', async () => {
    mockar([
      { descricao: 'JUROS S/ CAPITAL – EMISSOR SINTETICO', tipoProvento: 'JCP', valor: '183.58', titular: null },
      { descricao: 'JUROS S/ CAPITAL – EMISSOR SINTETICO', tipoProvento: 'JCP', valor: '183.58', titular: 'Titular Sintético' }
    ])
    render(<ProventosAReceber />)
    await waitFor(() => expect(screen.getByTestId('proventos-a-receber')).toBeTruthy())
    expect(screen.getAllByTestId(/^proventos-a-receber-\d$/)).toHaveLength(2)
    expect(screen.getByTestId('proventos-a-receber').textContent).toContain('Não há nada a responder')
    expect(screen.getByTestId('proventos-a-receber').querySelector('input, button')).toBeNull()
    expect(screen.getByTestId('proventos-a-receber').textContent).toContain('Titular Sintético')
  })

  it('sem itens ou com falha na leitura, a seção não aparece', async () => {
    const listar = mockar([])
    const { container, rerender } = render(<ProventosAReceber />)
    await waitFor(() => expect(listar).toHaveBeenCalled())
    expect(container.querySelector('[data-testid="proventos-a-receber"]')).toBeNull()
    mockar(new Error('falha'))
    rerender(<ProventosAReceber key="outra" />)
    await new Promise((r) => setTimeout(r, 20))
    expect(container.querySelector('[data-testid="proventos-a-receber"]')).toBeNull()
  })
})
