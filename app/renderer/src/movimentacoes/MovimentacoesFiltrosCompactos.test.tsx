// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Movimentacoes } from './Movimentacoes'
import type { MovimentacaoIpc } from '../../../application/ipc-contract'

// Em tela estreita os filtros secundários recolhem; nada some do recorte sem ficar visível e removível.
const item = (id: number, descricao: string, final4: string): MovimentacaoIpc => ({
  id, data: '2026-03-10', descricao, valor: '-10.00', instituicao: 'Banco Fictício', tipoEconomico: null, categoria: null, subcategoria: null,
  carteira: null, versao: 0, origem: null, direcaoObservada: 'saida', fluxoFinanceiro: { tipo: 'saida' }, apresentacaoAusente: null,
  competenciaEfetiva: null, cartao: { final4, portador: null, parcela: null }
})

beforeEach(() => {
  ;(window as unknown as { aureon: unknown }).aureon = {
    movimentacoes: { listar: vi.fn().mockResolvedValue([item(1, 'Compra fictícia A', '9876'), item(2, 'Compra fictícia B', '1234')]) },
    financeiro: { mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: [{ ano: 2026, mes: 3 }], c6MesesIndeterminados: false }) }
  }
})
afterEach(() => { cleanup(); document.body.innerHTML = '' })

function montar(largura: number) {
  const corpo = document.createElement('main')
  corpo.className = 'app-content__corpo'
  Object.defineProperty(corpo, 'clientWidth', { value: largura })
  document.body.appendChild(corpo)
  return render(<Movimentacoes />, { container: corpo.appendChild(document.createElement('div')) })
}

describe('filtros compactos', () => {
  it('em tela larga todos os filtros ficam à mostra, sem "Mais filtros"', async () => {
    montar(1560)
    await waitFor(() => expect(screen.getByTestId('movimentacao-1')).toBeInTheDocument())
    expect(screen.getByTestId('filtro-instituicao-select')).toBeInTheDocument()
    expect(screen.getByTestId('filtro-cartao-select')).toBeInTheDocument()
    expect(screen.queryByTestId('despesas-mais-filtros')).toBeNull()
  })

  it('em tela estreita recolhe instituição e cartão; a seleção continua valendo, visível e removível', async () => {
    const user = userEvent.setup()
    montar(1130)
    await waitFor(() => expect(screen.getByTestId('movimentacao-1')).toBeInTheDocument())
    expect(screen.getByTestId('busca-descricao')).toBeInTheDocument()
    expect(screen.getByTestId('filtro-categoria-select')).toBeInTheDocument()
    expect(screen.queryByTestId('filtro-instituicao-select')).toBeNull()
    expect(screen.queryByTestId('filtro-cartao-select')).toBeNull()

    const mais = screen.getByTestId('despesas-mais-filtros')
    expect(mais).toHaveAttribute('aria-expanded', 'false')
    await user.click(mais)
    await user.selectOptions(screen.getByTestId('filtro-cartao-select'), '9876')
    await user.click(mais)

    expect(screen.queryByTestId('filtro-cartao-select')).toBeNull()
    expect(mais).toHaveTextContent('Mais filtros (1)')
    expect(screen.queryByTestId('movimentacao-2')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Remover cartão' }))
    expect(screen.getByTestId('movimentacao-2')).toBeInTheDocument()
    expect(mais).not.toHaveTextContent('(1)')
  })
})
