// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { contextoBloqueiaPaleta, usePaletaNavegacao } from './usePaletaNavegacao'
import { PaletaNavegacao } from './PaletaNavegacao'
import { CategoriasEditaveis } from '../configuracoes/CategoriasEditaveis'
import { ClassificacaoEditor } from '../classificacao/ClassificacaoEditor'
import { ClassificacaoPatrimonialEditor } from '../patrimonio/ClassificacaoPatrimonialEditor'
import { BackupRestauracao } from '../configuracoes/BackupRestauracao'
import { PinPrivacidade } from '../configuracoes/PinPrivacidade'
import type { ReactNode } from 'react'

function Host({ children }: { children: ReactNode }) {
  const p = usePaletaNavegacao({ habilitada: true, tourAberto: false, ativo: 'home', navegar: vi.fn() })
  return <><div className="app-shell"><button ref={p.gatilho} onClick={p.tentarAbrir} onPointerDown={p.impedirFocoSeBloqueada}>Ir para…</button>{children}</div><PaletaNavegacao paleta={p} ativo="home" /></>
}
const tentar = () => fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
const semDialogo = () => expect(screen.queryByTestId('paleta-navegacao')).toBeNull()

describe('guardas de apresentação da paleta', () => {
  it('bloqueia forms/diálogos/marcadores, inclusive fora do viewport, sem ler campos', () => {
    const r = render(<div className="app-shell"><form style={{ marginTop: 5000 }}><input defaultValue="rascunho" /></form></div>)
    expect(contextoBloqueiaPaleta()).toBe(true)
    r.rerender(<div className="app-shell"><div role="dialog">gaveta</div></div>)
    expect(contextoBloqueiaPaleta()).toBe(true)
    r.rerender(<div className="app-shell"><div data-navegacao-rapida-bloqueada="true">decisão</div></div>)
    expect(contextoBloqueiaPaleta()).toBe(true)
    r.rerender(<div className="app-shell" inert><div /></div>)
    expect(contextoBloqueiaPaleta()).toBe(true)
  })
  it('ignora editor realmente oculto, mas considera summary do details fechado', () => {
    const r = render(<><form hidden /><details><summary>leitura</summary><form /></details></>)
    expect(contextoBloqueiaPaleta()).toBe(false)
    r.rerender(<details><summary data-navegacao-rapida-bloqueada="true">operação</summary><form /></details>)
    expect(contextoBloqueiaPaleta()).toBe(true)
  })
  it('não descarta rascunho explícito quando a seção foi recolhida depois de editar', () => {
    render(<details><summary>Seção recolhida</summary><div data-navegacao-rapida-bloqueada="true">edição ainda ativa</div></details>)
    expect(contextoBloqueiaPaleta()).toBe(true)
  })
  it.each(['input', 'textarea', 'select', 'contenteditable'])('atalho não toma edição de %s', (tipo) => {
    render(<Host>{tipo === 'contenteditable' ? <div contentEditable tabIndex={0} data-testid="campo" /> : tipo === 'select' ? <select data-testid="campo"><option>consulta</option></select> : tipo === 'textarea' ? <textarea data-testid="campo" /> : <input data-testid="campo" />}</Host>)
    screen.getByTestId('campo').focus(); tentar(); semDialogo()
  })
  it('rascunho real de categorias bloqueia após blur e falha; limpar libera sem escrita', async () => {
    const user = userEvent.setup()
    const criar = vi.fn().mockResolvedValue({ ok: false, mensagem: 'Falha controlada' })
    ;(window as unknown as { aureon: unknown }).aureon = { categorias: { listar: vi.fn().mockResolvedValue([]), listarAliases: vi.fn().mockResolvedValue([]), criar } }
    render(<Host><CategoriasEditaveis /></Host>)
    await waitFor(() => expect(screen.getByTestId('categorias-nova')).toBeEnabled())
    await user.click(screen.getByTestId('categorias-nova')) // O painel de criação abre pelo botão
    const campo = screen.getByTestId('categorias-nova-categoria')
    await user.type(campo, 'Consulta de teste')
    await user.type(screen.getByTestId('categorias-nova-subcategoria'), 'Exemplo')
    await user.click(screen.getByTestId('categorias-criar'))
    await screen.findByText('Falha controlada')
    await user.click(screen.getByRole('button', { name: 'Ir para…' })); semDialogo()
    screen.getByRole('button', { name: 'Ir para…' }).focus(); tentar(); semDialogo()
    expect(campo).toHaveValue('Consulta de teste')
    expect(criar).toHaveBeenCalledTimes(1)
    await user.clear(campo); await user.clear(screen.getByTestId('categorias-nova-subcategoria'))
    await user.click(screen.getByRole('button', { name: 'Ir para…' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
  it('editor real de classificação aberto continua protegido após blur e erro', async () => {
    const user = userEvent.setup()
    const valor = { categoria: null, subcategoria: null, tipoEconomico: null, carteira: null, instituicao: null, origem: null, versao: 0 }
    ;(window as unknown as { aureon: unknown }).aureon = { classificacao: { obter: vi.fn().mockResolvedValue(valor), historico: vi.fn().mockResolvedValue([]), corrigir: vi.fn().mockRejectedValue(new Error('controlled')) } }
    render(<Host><ClassificacaoEditor entidadeDefinitivaId={1} valor={valor} campos={['categoria']} onAtualizado={vi.fn()} /></Host>)
    await user.click(screen.getByTestId('classificacao-editar-1'))
    await user.selectOptions(screen.getByTestId('classificacao-campo-1-categoria-acao'), 'definir')
    await user.type(screen.getByTestId('classificacao-campo-1-categoria-valor'), 'Moradia')
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    await screen.findByTestId('classificacao-erro-1')
    await user.click(screen.getByRole('button', { name: 'Ir para…' })); semDialogo()
    expect(screen.getByTestId('classificacao-campo-1-categoria-valor')).toHaveValue('Moradia')
  })
  it('editor patrimonial real bloqueia sem mudar a classificação', async () => {
    const user = userEvent.setup(), salvar = vi.fn()
    ;(window as unknown as { aureon: unknown }).aureon = { patrimonio: { classificarComAprendizado: salvar } }
    render(<Host><ClassificacaoPatrimonialEditor entidadeDefinitivaId={1} categoria={null} subcategoria={null} versao={0} origem={null} taxonomia={[{ categoria: 'Renda Fixa', subcategoria: 'CDB' }]} onAtualizado={vi.fn()} /></Host>)
    await user.click(screen.getByTestId('classificacao-patrimonial-editar-1'))
    await user.click(screen.getByRole('button', { name: 'Ir para…' })); semDialogo()
    expect(salvar).not.toHaveBeenCalled()
  })
  it('etapa real de PIN bloqueia sem chamar validação/alteração', async () => {
    const user = userEvent.setup()
    const api = { estado: vi.fn().mockResolvedValue({ ativo: false, bloqueado: false }), configurar: vi.fn() }
    ;(window as unknown as { aureon: unknown }).aureon = { privacidade: api }
    render(<Host><PinPrivacidade /></Host>)
    await user.click(await screen.findByTestId('pin-ativar'))
    screen.getByRole('button', { name: 'Ir para…' }).focus(); tentar(); semDialogo()
    expect(api.configurar).not.toHaveBeenCalled()
  })
  it('rascunho de backup real bloqueia após blur, sem expor o valor e sem executar backup', async () => {
    const user = userEvent.setup(), criar = vi.fn()
    ;(window as unknown as { aureon: unknown }).aureon = { backup: { estado: vi.fn().mockResolvedValue({ lembrete: 'nunca', ocupado: false }), criar } }
    render(<Host><BackupRestauracao /></Host>)
    const campo = screen.getByTestId('backup-senha')
    // Efêmero e somente em memória; nenhuma asserção/log do conteúdo.
    await user.type(campo, crypto.randomUUID())
    await user.click(screen.getByRole('button', { name: 'Ir para…' })); semDialogo()
    expect(criar).not.toHaveBeenCalled()
    await user.clear(campo)
    await user.click(screen.getByRole('button', { name: 'Ir para…' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
  it('revalida o contexto na seleção; operação surgida depois de abrir impede navegação', async () => {
    const user = userEvent.setup()
    const r = render(<Host><div /></Host>)
    await user.click(screen.getByRole('button', { name: 'Ir para…' }))
    r.rerender(<Host><div data-navegacao-rapida-bloqueada="true">operação</div></Host>)
    await user.type(screen.getByRole('combobox'), 'receitas'); await user.keyboard('{Enter}')
    semDialogo()
    expect(contextoBloqueiaPaleta()).toBe(true)
  })
  it('sugestão passiva de classificação (editor fechado, nada em andamento) NÃO bloqueia o atalho; editar ou aplicar bloqueia', async () => {
    const user = userEvent.setup()
    const valor = { categoria: null, subcategoria: null, tipoEconomico: null, carteira: null, instituicao: null, origem: null, versao: 0, sugestaoAprendida: { categoria: 'Alimentação', subcategoria: 'Mercado', tipoEconomico: null, nivel: 'N2' as const } }
    let liberar: (v: unknown) => void = () => {}
    const aplicarSugestao = vi.fn().mockReturnValue(new Promise((r) => { liberar = r }))
    ;(window as unknown as { aureon: unknown }).aureon = { classificacao: { obter: vi.fn().mockResolvedValue(valor), historico: vi.fn().mockResolvedValue([]), aplicarSugestao, corrigir: vi.fn() }, taxonomia: { listar: vi.fn().mockResolvedValue([]) } }
    render(<Host><ClassificacaoEditor entidadeDefinitivaId={1} valor={valor} campos={['categoria']} onAtualizado={vi.fn()} aprendizado /></Host>)
    expect(screen.getByTestId('classificacao-sugestao-1')).toBeInTheDocument()
    expect(contextoBloqueiaPaleta()).toBe(false) // várias sugestões na lista não travam o Ctrl+K
    screen.getByRole('button', { name: 'Ir para…' }).focus(); tentar()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    semDialogo()
    // aplicar a sugestão é uma operação em andamento: o bloqueio volta enquanto ela roda
    await user.click(screen.getByTestId('classificacao-sugestao-aplicar-1'))
    expect(contextoBloqueiaPaleta()).toBe(true)
    liberar({ sucesso: true, versao: 1, alterado: true, aprendizado: 'ativada' })
  })
})
