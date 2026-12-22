// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { BoletoNaturezaIpc } from '../../../application/ipc-contract'
import { NaturezasPagamento } from './NaturezasPagamento'

/** . Valores sintéticos. */
const boleto = (o: Partial<BoletoNaturezaIpc> = {}): BoletoNaturezaIpc => ({ pagamentoId: 7, data: '2026-03-10', valor: '500.00', instituicao: 'Santander', creditoMesmoValorNoDia: true, decisao: null, ...o })
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('Boletos a esclarecer', () => {
  it('diz que o resultado do mês depende da resposta e não sugere uma resposta como certa', () => {
    render(<NaturezasPagamento dados={{ estado: 'ok', abertos: [boleto()], decididos: [] }} />)
    const item = screen.getByTestId('boleto-natureza-7')
    expect(item.textContent).toContain('depende deste esclarecimento')
    expect(item.textContent).toContain('Nenhum total muda')
    expect(item.textContent).toContain('não prova')
    for (const r of ['cartao', 'despesa', 'repasse']) expect(screen.getByTestId(`boleto-natureza-${r}-7`).className).toBe('botao-secundario')
  })

  it('sem crédito de mesmo valor não oferece repasse', () => {
    render(<NaturezasPagamento dados={{ estado: 'ok', abertos: [boleto({ creditoMesmoValorNoDia: false })], decididos: [] }} />)
    expect(screen.queryByTestId('boleto-natureza-repasse-7')).toBeNull()
  })

  it('registra a resposta e permite desfazer', async () => {
    const decidirNaturezaPagamento = vi.fn().mockResolvedValue({ aplicado: true })
    const desfazerNaturezaPagamento = vi.fn().mockResolvedValue({ aplicado: true })
    vi.stubGlobal('aureon', { financeiro: { decidirNaturezaPagamento, desfazerNaturezaPagamento } })
    const atualizar = vi.fn()
    const { rerender } = render(<NaturezasPagamento dados={{ estado: 'ok', abertos: [boleto()], decididos: [] }} onAtualizar={atualizar} />)
    fireEvent.click(screen.getByTestId('boleto-natureza-despesa-7'))
    await waitFor(() => expect(atualizar).toHaveBeenCalledTimes(1))
    expect(decidirNaturezaPagamento).toHaveBeenCalledWith(7, 'despesa')
    rerender(<NaturezasPagamento dados={{ estado: 'ok', abertos: [], decididos: [boleto({ decisao: 'despesa' })] }} onAtualizar={atualizar} />)
    fireEvent.click(screen.getByTestId('boleto-natureza-desfazer-7'))
    await waitFor(() => expect(desfazerNaturezaPagamento).toHaveBeenCalledWith(7))
  })

  it('falha de leitura nunca vira "nada a esclarecer"', () => {
    render(<NaturezasPagamento dados={{ estado: 'erro' }} />)
    expect(screen.getByTestId('naturezas-pagamento-erro')).toBeTruthy()
  })
})
