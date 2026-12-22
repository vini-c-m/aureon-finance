// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PendenciasFaturaC6 } from './PendenciasFaturaC6'

/** A sugestão pré-preenche o formulário e só vale depois do clique em "Declarar mês". */
afterEach(cleanup)

const pendente = (id: string, sugestao: { ano: number; mes: number; origem: 'sequencia' } | null) => ({ documentoFisicoId: id, importadoEm: '2026-04-01T00:00:00Z', itens: 1, total: '50.00', compras: '50.00', creditos: '0.00', nomeArquivoOriginal: null, sugestao })

describe('PendenciasFaturaC6 — sugestão de mês', () => {
  it('pré-preenche, não declara sozinha e a digitação da pessoa prevalece', async () => {
    const declarar = vi.fn().mockResolvedValue({ resultado: 'aplicado', decisaoId: 1, invalidadas: [] })
    ;(window as unknown as { aureon: unknown }).aureon = { faturaC6: { declarar } }
    render(<PendenciasFaturaC6 dados={{ estado: 'ok', pendentes: [pendente('a', { ano: 2026, mes: 3, origem: 'sequencia' })], decisoesAtivas: [] }} onAtualizar={async () => {}} />)
    fireEvent.click(screen.getByTestId('fatura-c6-marcar-a'))
    expect((screen.getByTestId('fatura-c6-input-ano') as HTMLInputElement).value).toBe('2026')
    expect((screen.getByTestId('fatura-c6-input-mes') as HTMLInputElement).value).toBe('3')
    expect(screen.getByTestId('fatura-c6-sugestao').textContent).toContain('Confira antes de declarar')
    expect(declarar).not.toHaveBeenCalled()
    fireEvent.change(screen.getByTestId('fatura-c6-input-mes'), { target: { value: '4' } })
    expect(screen.queryByTestId('fatura-c6-sugestao')).toBeNull()
    fireEvent.click(screen.getByTestId('fatura-c6-confirmar'))
    expect(declarar).toHaveBeenCalledWith(expect.objectContaining({ ano: 2026, mes: 4 }))
  })

  it('sem sugestão, os campos continuam vazios', () => {
    render(<PendenciasFaturaC6 dados={{ estado: 'ok', pendentes: [pendente('b', null)], decisoesAtivas: [] }} onAtualizar={async () => {}} />)
    fireEvent.click(screen.getByTestId('fatura-c6-marcar-b'))
    expect((screen.getByTestId('fatura-c6-input-ano') as HTMLInputElement).value).toBe('')
  })
})
