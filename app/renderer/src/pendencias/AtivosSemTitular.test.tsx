// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AtivosSemTitular } from './AtivosSemTitular'
import { SeletorAnoMesDeclarar } from '../patrimonio/DeclararCompetencia'

/** Sugestão visível, gravada só no clique. */
afterEach(cleanup)

describe('sugestões confirmadas por um clique', () => {
  it('titular sugerido só é vinculado no clique', async () => {
    const titularidadeVincular = vi.fn().mockResolvedValue({ sucesso: true, alterados: 1 })
    const onAtualizar = vi.fn()
    ;(window as unknown as { aureon: unknown }).aureon = { patrimonio: { titularidadeVincular } }
    render(<AtivosSemTitular dados={{ estado: 'ok', documentos: [{ documentoFisicoId: 'd', nomeArquivo: 'Ativos Fulana 27-02.xls', mes: { ano: 2026, mes: 2 }, posicoes: 1, sugestaoTitular: 'Fulana Teste' }] }} onAtualizar={onAtualizar} />)
    expect(titularidadeVincular).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('ativo-sem-titular-confirmar-d'))
    await waitFor(() => expect(onAtualizar).toHaveBeenCalled())
    expect(titularidadeVincular).toHaveBeenCalledWith({ itens: [{ documentoFisicoId: 'd', versaoEsperada: 0 }], titular: 'Fulana Teste', confirmado: true })
  })

  it('mês sugerido vem preenchido e só vai ao confirmar', () => {
    const onConfirmar = vi.fn()
    render(<SeletorAnoMesDeclarar onConfirmar={onConfirmar} sugestao={{ ano: 2026, mes: 2 }} />)
    expect((screen.getByLabelText('Mês do documento') as HTMLSelectElement).value).toBe('2')
    expect(screen.getByTestId('competencia-sugestao')).toBeTruthy()
    expect(onConfirmar).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Confirmar mês'))
    expect(onConfirmar).toHaveBeenCalledWith({ ano: 2026, mes: 2 })
  })
})
