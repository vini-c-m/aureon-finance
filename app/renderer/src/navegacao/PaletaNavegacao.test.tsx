// @vitest-environment jsdom
import { StrictMode, useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PaletaNavegacao } from './PaletaNavegacao'
import { usePaletaNavegacao } from './usePaletaNavegacao'
import type { DestinoNavegacao } from './catalogo'

function Harness({ navegar = vi.fn(), habilitada = true, tourAberto = false }: { navegar?: (id: DestinoNavegacao) => void; habilitada?: boolean; tourAberto?: boolean }) {
  const [ativo, setAtivo] = useState<DestinoNavegacao>('home')
  const p = usePaletaNavegacao({ habilitada, tourAberto, ativo, navegar: (id) => { navegar(id); setAtivo(id) } })
  return <><div className="app-shell"><h1 ref={p.titulo} tabIndex={-1}>{ativo}</h1><button ref={p.gatilho} onClick={p.tentarAbrir}>Ir para…</button><div className="app-content__corpo"><input aria-label="Filtro da tela" defaultValue="recorte preservado" /></div></div><PaletaNavegacao paleta={p} ativo={ativo} /></>
}
const atalho = (extra = {}) => fireEvent.keyDown(window, { key: 'k', ctrlKey: true, ...extra })

describe('paleta: interação, foco e isolamento', () => {
  it('abre pelo botão, pesquisa e mantém seleção ARIA válida; vazio nunca navega', async () => {
    const user = userEvent.setup(), navegar = vi.fn()
    render(<Harness navegar={navegar} />)
    await user.click(screen.getByRole('button', { name: 'Ir para…' }))
    const busca = screen.getByRole('combobox', { name: 'Pesquisar telas' })
    expect(busca).toHaveFocus()
    expect(screen.getAllByRole('option')).toHaveLength(12) // 11 telas + Calendário de gastos
    await user.type(busca, 'receitas')
    expect(screen.getAllByRole('option')).toHaveLength(1)
    expect(document.getElementById(busca.getAttribute('aria-activedescendant')!)).toHaveTextContent('Resumo do mês')
    await user.clear(busca); await user.type(busca, 'zzzz')
    expect(busca).not.toHaveAttribute('aria-activedescendant')
    expect(screen.getByRole('status')).toHaveTextContent('Nenhuma tela encontrada.')
    await user.keyboard('{Enter}')
    expect(navegar).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('atalho é idempotente, setas respeitam limites e Enter navega uma vez com foco no título', async () => {
    const user = userEvent.setup(), navegar = vi.fn()
    render(<Harness navegar={navegar} />)
    atalho(); atalho()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    await user.keyboard('{ArrowUp}{ArrowDown}{Enter}')
    expect(navegar).toHaveBeenCalledExactlyOnceWith('adicionar-documentos')
    expect(screen.getByRole('heading', { name: 'adicionar-documentos' })).toHaveFocus()
    expect(document.querySelector('.app-shell')).not.toHaveAttribute('inert')
  })
  it('destino atual e cancelamento preservam conteúdo, foco, rolagem e não navegam', async () => {
    const user = userEvent.setup(), navegar = vi.fn()
    render(<Harness navegar={navegar} />)
    const campo = screen.getByLabelText('Filtro da tela'), botao = screen.getByRole('button', { name: 'Ir para…' })
    const corpo = document.querySelector<HTMLElement>('.app-content__corpo')!
    corpo.scrollTop = 400
    await user.click(botao); await user.keyboard('{Enter}')
    expect(navegar).not.toHaveBeenCalled()
    expect(campo).toBe(screen.getByLabelText('Filtro da tela'))
    expect(campo).toHaveValue('recorte preservado')
    expect(corpo.scrollTop).toBe(400)
    expect(botao).toHaveFocus()
    await user.click(botao); await user.type(screen.getByRole('combobox'), 'renda'); await user.keyboard('{Escape}')
    expect(botao).toHaveFocus()
    expect(navegar).not.toHaveBeenCalled()
    await user.click(botao)
    expect(screen.getByRole('combobox')).toHaveValue('')
  })
  it('Tab e Shift+Tab ficam no diálogo; Fechar e backdrop restauram o foco', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const botao = screen.getByRole('button', { name: 'Ir para…' })
    await user.click(botao)
    const fechar = screen.getByRole('button', { name: 'Fechar navegação rápida' })
    await user.tab(); expect(fechar).toHaveFocus()
    await user.tab(); expect(screen.getByRole('combobox')).toHaveFocus()
    await user.tab({ shift: true }); expect(fechar).toHaveFocus()
    await user.keyboard('{Enter}'); expect(botao).toHaveFocus()
    await user.click(botao); await user.click(screen.getByTestId('paleta-fundo'))
    expect(screen.queryByRole('dialog')).toBeNull(); expect(botao).toHaveFocus()
  })
  it('Esc/Enter/repetição e IME não vazam para filtros de window/document', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const fundoWindow = vi.fn(), fundoDocument = vi.fn()
    window.addEventListener('keydown', fundoWindow)
    document.addEventListener('keydown', fundoDocument)
    try {
      await user.click(screen.getByRole('button', { name: 'Ir para…' }))
      fundoWindow.mockClear(); fundoDocument.mockClear()
      const busca = screen.getByRole('combobox')
      fireEvent.keyDown(busca, { key: 'Escape', repeat: true })
      expect(screen.getByRole('dialog')).toBeInTheDocument()
      fireEvent.compositionStart(busca)
      fireEvent.keyDown(busca, { key: 'Enter', isComposing: true })
      fireEvent.keyDown(busca, { key: 'Escape', isComposing: true })
      fireEvent.compositionEnd(busca)
      expect(screen.getByRole('dialog')).toBeInTheDocument()
      fireEvent.keyDown(busca, { key: 'Escape' })
      expect(fundoWindow).not.toHaveBeenCalled(); expect(fundoDocument).not.toHaveBeenCalled()
    } finally { window.removeEventListener('keydown', fundoWindow); document.removeEventListener('keydown', fundoDocument) }
  })
  it('limpa listener, inert e overflow no StrictMode e na desmontagem', async () => {
    const user = userEvent.setup()
    document.body.style.overflow = 'auto'
    const r = render(<StrictMode><Harness /></StrictMode>)
    await user.click(screen.getByRole('button', { name: 'Ir para…' }))
    const shell = document.querySelector('.app-shell')!
    expect(shell).toHaveAttribute('inert')
    r.unmount()
    expect(shell).not.toHaveAttribute('inert')
    expect(document.body.style.overflow).toBe('auto')
    act(() => atalho())
    expect(document.querySelector('[data-paleta-navegacao]')).toBeNull()
    document.body.style.removeProperty('overflow')
  })
  it('não abre sob PIN/transição/Tour e fecha ao perder permissão', () => {
    const r = render(<Harness habilitada={false} />)
    atalho(); fireEvent.click(screen.getByRole('button', { name: 'Ir para…' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    r.rerender(<Harness tourAberto />); atalho()
    expect(screen.queryByRole('dialog')).toBeNull()
    r.rerender(<Harness />); atalho()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    r.rerender(<Harness habilitada={false} />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it.each([{ shiftKey: true }, { altKey: true }, { metaKey: true }, { repeat: true }, { isComposing: true }])('ignora combinação inválida %j', (extra) => {
    render(<Harness />); atalho(extra)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
