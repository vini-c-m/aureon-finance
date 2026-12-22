// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from '../App'

const sinais = vi.hoisted(() => ({ home: vi.fn(), financeiro: vi.fn() }))
vi.mock('../home/Home', async () => {
  const { useEffect, useState } = await import('react')
  return { Home: () => {
    const [filtro, setFiltro] = useState('recorte inicial')
    useEffect(() => { sinais.home(); void window.aureon.home.resumo() }, [])
    return <input aria-label="Recorte preservado" value={filtro} onChange={(e) => setFiltro(e.target.value)} />
  } }
})
vi.mock('../financeiro/Financeiro', async () => {
  const { useEffect } = await import('react')
  return { Financeiro: () => { useEffect(() => { sinais.financeiro(); void window.aureon.financeiro.resumoMensal({ ano: 2026, mes: 3 }) }, []); return <p>Resumo carregando</p> } }
})
vi.mock('../fundo/FundoRipas', () => ({ FundoRipas: () => null }))
vi.mock('../cards/BrilhoCards', () => ({ BrilhoCards: () => null }))

describe('paleta integrada ao App e ao navigate real', () => {
  it('não remonta nem lê IPC ao buscar/cancelar/abrir destino ativo; outro destino monta uma vez', async () => {
    const chamadas = vi.fn()
    const pendente = (caminho: string): unknown => new Proxy(() => { chamadas(caminho); return new Promise(() => {}) }, { get: (_alvo, k) => k === 'then' ? undefined : pendente(`${caminho}.${String(k)}`) })
    ;(window as unknown as { aureon: unknown }).aureon = new Proxy({}, { get: (_alvo, k) => pendente(String(k)) })
    const user = userEvent.setup()
    render(<App navegacaoRapidaHabilitada />)
    await waitFor(() => expect(sinais.home).toHaveBeenCalledTimes(1))
    const campo = screen.getByLabelText('Recorte preservado')
    await user.clear(campo); await user.type(campo, 'outro filtro')
    const corpo = document.querySelector<HTMLElement>('.app-content__corpo')!
    corpo.scrollTop = 350
    const antes = chamadas.mock.calls.length
    await user.click(screen.getByTestId('botao-ir-para'))
    await user.type(screen.getByRole('combobox'), 'renda')
    await user.keyboard('{ArrowDown}{ArrowUp}{Escape}')
    expect(campo).toHaveValue('outro filtro')
    expect(screen.getByLabelText('Recorte preservado')).toBe(campo)
    expect(corpo.scrollTop).toBe(350)
    expect(chamadas).toHaveBeenCalledTimes(antes)
    await user.click(screen.getByTestId('botao-ir-para')); await user.keyboard('{Enter}')
    expect(sinais.home).toHaveBeenCalledTimes(1)
    expect(chamadas).toHaveBeenCalledTimes(antes)
    expect(screen.getByLabelText('Recorte preservado')).toBe(campo)
    await user.click(screen.getByTestId('botao-ir-para')); await user.type(screen.getByRole('combobox'), 'receitas'); await user.keyboard('{Enter}')
    await waitFor(() => expect(sinais.financeiro).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('aba-financeiro')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('nav-movimentacoes')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('heading', { name: 'Despesas' })).toHaveFocus()
  })
})
