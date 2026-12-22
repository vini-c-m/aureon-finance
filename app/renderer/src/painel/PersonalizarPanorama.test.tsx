// @vitest-environment jsdom
import { StrictMode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PersonalizarPanorama } from './PersonalizarPanorama'
import { usePreferenciasPanorama } from './usePreferenciasPanorama'
import { CHAVE_PANORAMA, salvarPanorama } from './preferenciasPanorama'
import { usePaletaNavegacao } from '../navegacao/usePaletaNavegacao'
import { PaletaNavegacao } from '../navegacao/PaletaNavegacao'

function Host() {
  const p = usePreferenciasPanorama()
  const paleta = usePaletaNavegacao({ habilitada: true, tourAberto: false, ativo: 'home', navegar: vi.fn() })
  return <><div className="app-shell"><button ref={paleta.gatilho} onClick={paleta.tentarAbrir}>Ir para…</button><PersonalizarPanorama {...p} /></div><PaletaNavegacao paleta={paleta} ativo="home" /></>
}
beforeEach(() => { vi.restoreAllMocks(); salvarPanorama([]); localStorage.clear() })
describe('Personalizar panorama', () => {
  it('quatro opções; rascunho/cancelar não aplicam; restaurar exige Aplicar', async () => {
    const u = userEvent.setup(); render(<Host />)
    await u.click(screen.getByTestId('personalizar-panorama'))
    expect(screen.getAllByRole('checkbox')).toHaveLength(4)
    for (const c of screen.getAllByRole('checkbox')) expect(c).toBeChecked()
    await u.click(screen.getByTestId('panorama-opcao-calendario'))
    expect(localStorage.getItem(CHAVE_PANORAMA)).toBeNull()
    await u.keyboard('{Escape}')
    await u.click(screen.getByTestId('personalizar-panorama'))
    expect(screen.getByTestId('panorama-opcao-calendario')).toBeChecked()
    await u.click(screen.getByTestId('panorama-opcao-calendario')); await u.click(screen.getByText('Aplicar alterações'))
    expect(localStorage.getItem(CHAVE_PANORAMA)).toBe('["calendario"]')
    expect(screen.getByTestId('panorama-status')).toHaveTextContent('Panorama salvo neste perfil.')
    await u.click(screen.getByTestId('personalizar-panorama')); await u.click(screen.getByText('Restaurar padrão'))
    expect(localStorage.getItem(CHAVE_PANORAMA)).toBe('["calendario"]')
    await u.click(screen.getByText('Aplicar alterações'))
    expect(localStorage.getItem(CHAVE_PANORAMA)).toBe('[]')
  })
  it('foco, Tab nos dois sentidos, Esc exclusivo e Ctrl+K bloqueado só durante modal', async () => {
    const u = userEvent.setup(); render(<Host />)
    await u.click(screen.getByTestId('personalizar-panorama'))
    expect(screen.getAllByRole('checkbox')[0]).toHaveFocus()
    expect(document.querySelector('.app-shell')).toHaveAttribute('inert')
    await u.tab({ shift: true }); expect(screen.getByRole('button', { name: 'Fechar personalização' })).toHaveFocus()
    await u.tab({ shift: true }); expect(screen.getByText('Aplicar alterações')).toHaveFocus()
    await u.tab(); expect(screen.getByRole('button', { name: 'Fechar personalização' })).toHaveFocus()
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(screen.queryByTestId('paleta-navegacao')).toBeNull()
    const fundo = vi.fn(); document.addEventListener('keydown', fundo)
    fireEvent.keyDown(screen.getAllByRole('checkbox')[0]!, { key: 'Escape' })
    document.removeEventListener('keydown', fundo)
    expect(fundo).not.toHaveBeenCalled()
    expect(screen.getByTestId('personalizar-panorama')).toHaveFocus()
    expect(document.querySelector('.app-shell')).not.toHaveAttribute('inert')
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(screen.getByTestId('paleta-navegacao')).toBeInTheDocument()
  })
  it('não anuncia persistência em falha; mantém sessão entre visitas e permite tentar novamente', async () => {
    const u = userEvent.setup(); const r = render(<Host />)
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('controlled') })
    await u.click(screen.getByTestId('personalizar-panorama')); await u.click(screen.getByTestId('panorama-opcao-tendencias')); await u.click(screen.getByText('Aplicar alterações'))
    expect(screen.getByTestId('panorama-status')).toHaveTextContent('Não foi possível salvar')
    expect(screen.getByTestId('panorama-status')).not.toHaveTextContent('Panorama salvo')
    r.unmount(); render(<Host />)
    await u.click(screen.getByTestId('personalizar-panorama'))
    expect(screen.getByTestId('panorama-opcao-tendencias')).not.toBeChecked()
    spy.mockRestore(); await u.click(screen.getByText('Aplicar alterações'))
    expect(localStorage.getItem(CHAVE_PANORAMA)).toBe('["tendencias"]')
  })
  it('corrupção preservada até aplicação; backdrop, Fechar e cleanup StrictMode', async () => {
    localStorage.setItem(CHAVE_PANORAMA, '{')
    const u = userEvent.setup(), r = render(<StrictMode><Host /></StrictMode>)
    expect(screen.getByTestId('panorama-status')).toHaveTextContent('recuperar')
    await u.click(screen.getByTestId('personalizar-panorama')); await u.click(screen.getByTestId('panorama-fundo'))
    expect(localStorage.getItem(CHAVE_PANORAMA)).toBe('{')
    await u.click(screen.getByTestId('personalizar-panorama')); await u.click(screen.getByRole('button', { name: 'Fechar personalização' }))
    await u.click(screen.getByTestId('personalizar-panorama')); r.unmount()
    expect(document.body.style.overflow).toBe('')
    expect(document.querySelector('[data-navegacao-rapida-bloqueada="true"]')).toBeNull()
  })
  it('não empilha sobre outro diálogo ou shell exclusivo', () => {
    render(<><Host /><div role="dialog">Outro fluxo</div></>)
    fireEvent.click(screen.getByTestId('personalizar-panorama'))
    expect(screen.queryByTestId('panorama-dialogo')).toBeNull()
  })
})
