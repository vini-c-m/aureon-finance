// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from '../App'
import { DockNavegacao } from './DockNavegacao'
import type { ExperienceDefinition } from '../experiences'

/**
 * Menu em roleta como navegação principal. Aqui: contrato de navegação, estado ativo, selo, teclado e movimento reduzido (jsdom).
 * Geometria, ampliação, rótulo e sobreposição são verificados no Electron real (`tests/e2e/qf-dock-navegacao.spec.ts`).
 */
const ICONES = new Proxy({}, { get: () => <svg aria-hidden="true" /> }) as Record<ExperienceDefinition['id'], React.ReactNode>
const MODULOS: Array<[testid: string, rotulo: string, titulo: string]> = [
  ['nav-home', 'Visão geral', 'Visão geral'],
  ['nav-adicionar-documentos', 'Documentos', 'Documentos'],
  ['nav-movimentacoes', 'Despesas', 'Despesas'],
  ['nav-patrimonio', 'Patrimônio', 'Patrimônio'],
  ['nav-pendencias', 'Pendências', 'Pendências'],
  ['nav-configuracoes', 'Configurações', 'Configurações']
]

/** `matchMedia` controlável: permite ligar/desligar "reduzir movimento" durante o teste. */
function simularPreferenciaDeMovimento(reduzir: boolean) {
  const ouvintes = new Set<(e: MediaQueryListEvent) => void>()
  const consulta = { matches: reduzir, media: '(prefers-reduced-motion: reduce)', addEventListener: (_: string, f: (e: MediaQueryListEvent) => void) => ouvintes.add(f), removeEventListener: (_: string, f: (e: MediaQueryListEvent) => void) => ouvintes.delete(f), addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => true }
  vi.stubGlobal('matchMedia', vi.fn(() => consulta))
  return { ouvintes, mudar: (valor: boolean) => { consulta.matches = valor; for (const f of ouvintes) f({ matches: valor } as MediaQueryListEvent) } }
}

/** Backend que nunca responde (mesmo recurso de App.test.tsx): as telas montam em estado de carregamento, sem dado nenhum. */
function backendSilencioso() {
  const pendente = (): unknown => new Proxy(() => new Promise(() => {}), { get: (_t, k) => (k === 'then' ? undefined : pendente()) })
  ;(window as unknown as { aureon: unknown }).aureon = new Proxy({}, { get: () => pendente() })
}

afterEach(() => {
  vi.unstubAllGlobals()
  delete (window as unknown as { aureon?: unknown }).aureon
})

describe('Dock — navegação entre os seis módulos (mesmo roteamento do App)', () => {
  it('seis destinos, na ordem aprovada, cada um com nome acessível; nenhum outro botão na navegação', () => {
    backendSilencioso()
    render(<App />)
    const nav = screen.getByRole('navigation', { name: 'Navegação principal' })
    const botoes = within(nav).getAllByRole('button')
    expect(botoes.map((b) => b.getAttribute('aria-label'))).toEqual(MODULOS.map(([, rotulo]) => rotulo))
    expect(botoes.map((b) => b.getAttribute('data-testid'))).toEqual(MODULOS.map(([testid]) => testid))
    expect(within(nav).getByRole('toolbar', { name: 'Módulos do Aureon' })).toHaveAttribute('aria-orientation', 'vertical')
  })

  it('clicar em cada item abre o módulo correspondente e marca só ele como atual (aria-current + classe + indicador)', async () => {
    const user = userEvent.setup()
    backendSilencioso()
    render(<App />)
    for (const [testid, , titulo] of MODULOS) {
      await user.click(screen.getByTestId(testid))
      expect(screen.getByRole('heading', { level: 1, name: titulo })).toBeInTheDocument()
      const atuais = within(screen.getByRole('navigation', { name: 'Navegação principal' })).getAllByRole('button').filter((b) => b.getAttribute('aria-current') === 'page')
      expect(atuais).toHaveLength(1)
      expect(atuais[0]).toBe(screen.getByTestId(testid))
      // o destaque não depende só de cor: classe própria (contorno) + barra indicadora dentro do item
      expect(atuais[0]).toHaveClass('dock-item--ativo')
      expect(atuais[0]!.querySelector('.dock-dot')).not.toBeNull()
      expect(document.querySelectorAll('.dock-dot')).toHaveLength(1)
    }
  })

  it('abas internas mantêm o item do grupo em destaque (Despesas → Movimentações; Patrimônio → Carteira)', async () => {
    const user = userEvent.setup()
    backendSilencioso()
    render(<App />)
    await user.click(screen.getByTestId('nav-movimentacoes'))
    await user.click(screen.getByTestId('aba-movimentacoes'))
    expect(screen.getByTestId('nav-movimentacoes')).toHaveAttribute('aria-current', 'page')
    await user.click(screen.getByTestId('nav-patrimonio'))
    await user.click(screen.getByTestId('aba-patrimonio-carteira'))
    expect(screen.getByTestId('nav-patrimonio')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByTestId('nav-movimentacoes')).not.toHaveAttribute('aria-current')
  })
})

describe('Dock — selo de pendências', () => {
  it('mostra a contagem comprovada, com nome acessível no plural/singular; some quando zera ou não foi lida', () => {
    const aoNavegar = vi.fn()
    const { rerender } = render(<DockNavegacao ativo="home" pendencias={3} icones={ICONES} aoNavegar={aoNavegar} />)
    expect(screen.getByTestId('nav-selo-pendencias')).toHaveTextContent('3')
    expect(screen.getByTestId('nav-pendencias')).toHaveAttribute('aria-label', 'Pendências: 3 decisões')
    // o selo vive dentro do azulejo que é ampliado: acompanha o ícone, nunca fica para trás nem escondido
    expect(screen.getByTestId('nav-selo-pendencias').closest('.dock-tile')).not.toBeNull()

    rerender(<DockNavegacao ativo="home" pendencias={1} icones={ICONES} aoNavegar={aoNavegar} />)
    expect(screen.getByTestId('nav-selo-pendencias')).toHaveTextContent('1')
    expect(screen.getByTestId('nav-pendencias')).toHaveAttribute('aria-label', 'Pendências: 1 decisão')

    rerender(<DockNavegacao ativo="home" pendencias={0} icones={ICONES} aoNavegar={aoNavegar} />)
    expect(screen.queryByTestId('nav-selo-pendencias')).not.toBeInTheDocument()
    expect(screen.getByTestId('nav-pendencias')).toHaveAttribute('aria-label', 'Pendências')

    rerender(<DockNavegacao ativo="home" pendencias={null} icones={ICONES} aoNavegar={aoNavegar} />)
    expect(screen.queryByTestId('nav-selo-pendencias')).not.toBeInTheDocument() // contagem não lida: nenhum selo inventado
  })

  it('o selo não troca o destino nem dispara navegação sozinho; "Despesas" abre no Resumo do mês', async () => {
    const user = userEvent.setup()
    const aoNavegar = vi.fn()
    render(<DockNavegacao ativo="home" pendencias={2} icones={ICONES} aoNavegar={aoNavegar} />)
    expect(aoNavegar).not.toHaveBeenCalled()
    await user.click(screen.getByTestId('nav-pendencias'))
    await user.click(screen.getByTestId('nav-movimentacoes'))
    expect(aoNavegar.mock.calls.map((c) => c[0])).toEqual(['pendencias', 'financeiro'])
  })
})

describe('Dock — foco e teclado', () => {
  it('Tab alcança os itens; setas percorrem em ciclo; Home/End vão aos extremos; Enter e Espaço navegam', async () => {
    const user = userEvent.setup()
    const aoNavegar = vi.fn()
    render(<DockNavegacao ativo="home" pendencias={null} icones={ICONES} aoNavegar={aoNavegar} />)
    await user.tab()
    expect(screen.getByTestId('nav-home')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByTestId('nav-adicionar-documentos')).toHaveFocus()
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(screen.getByTestId('nav-configuracoes')).toHaveFocus() // ciclo
    await user.keyboard('{Home}')
    expect(screen.getByTestId('nav-home')).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getByTestId('nav-configuracoes')).toHaveFocus()
    await user.keyboard('{Enter}')
    await user.keyboard('{ArrowUp}')
    await user.keyboard(' ')
    expect(aoNavegar.mock.calls.map((c) => c[0])).toEqual(['configuracoes', 'pendencias'])
  })

  it('todos os itens são botões nativos focáveis, com rótulo (tooltip) presente no DOM para foco e hover', () => {
    render(<DockNavegacao ativo="home" pendencias={null} icones={ICONES} aoNavegar={vi.fn()} />)
    for (const [testid, rotulo] of MODULOS) {
      const botao = screen.getByTestId(testid)
      expect(botao.tagName).toBe('BUTTON')
      expect(botao).not.toHaveAttribute('tabindex', '-1')
      const dica = botao.querySelector('.dock-label')
      expect(dica).toHaveTextContent(rotulo)
      expect(dica).toHaveAttribute('aria-hidden', 'true') // o nome acessível vem do aria-label; a dica é só visual
    }
  })
})

describe('Dock — movimento reduzido', () => {
  it('com "reduzir movimento": a barra é marcada e nenhum item é ampliado, nem com o ponteiro em cima', async () => {
    simularPreferenciaDeMovimento(true)
    render(<DockNavegacao ativo="home" pendencias={null} icones={ICONES} aoNavegar={vi.fn()} />)
    const barra = screen.getByRole('toolbar')
    expect(barra).toHaveAttribute('data-reduced-motion')
    const item = screen.getByTestId('nav-patrimonio')
    await act(async () => {
      item.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }))
      await new Promise((r) => setTimeout(r, 80))
    })
    const tamanhos = MODULOS.map(([testid]) => screen.getByTestId(testid).style.width)
    expect(new Set(tamanhos).size).toBe(1) // todos no tamanho base
  })

  it('a preferência é acompanhada em tempo real e o ouvinte é removido ao desmontar', () => {
    const midia = simularPreferenciaDeMovimento(false)
    const { unmount } = render(<DockNavegacao ativo="home" pendencias={null} icones={ICONES} aoNavegar={vi.fn()} />)
    const barra = screen.getByRole('toolbar')
    expect(barra).not.toHaveAttribute('data-reduced-motion')
    act(() => midia.mudar(true))
    expect(barra).toHaveAttribute('data-reduced-motion')
    act(() => midia.mudar(false))
    expect(barra).not.toHaveAttribute('data-reduced-motion')
    expect(midia.ouvintes.size).toBe(1)
    unmount()
    expect(midia.ouvintes.size).toBe(0)
  })
})

describe('Dock — sem regressão nas atualizações do shell', () => {
  it('navegar pelo dock não recria a navegação nem perde o foco do item clicado', async () => {
    const user = userEvent.setup()
    backendSilencioso()
    render(<App />)
    const barra = screen.getByRole('toolbar', { name: 'Módulos do Aureon' })
    const botao = screen.getByTestId('nav-patrimonio')
    await user.click(botao)
    await user.click(screen.getByTestId('nav-pendencias'))
    await user.click(botao)
    expect(screen.getByRole('toolbar', { name: 'Módulos do Aureon' })).toBe(barra) // mesmo nó: o dock não é remontado a cada navegação
    expect(screen.getByTestId('nav-patrimonio')).toBe(botao)
    expect(botao).toHaveFocus()
  })

  it('o dock não consulta dado financeiro: montar e animar não chama nenhuma API do backend', async () => {
    const chamadas: string[] = []
    const espia = (caminho: string): unknown => new Proxy(() => { chamadas.push(caminho); return new Promise(() => {}) }, { get: (_t, k) => (k === 'then' ? undefined : espia(`${caminho}.${String(k)}`)) })
    ;(window as unknown as { aureon: unknown }).aureon = espia('aureon')
    render(<DockNavegacao ativo="home" pendencias={4} icones={ICONES} aoNavegar={vi.fn()} />)
    await act(async () => {
      screen.getByTestId('nav-home').dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 5, clientY: 5 }))
      await new Promise((r) => setTimeout(r, 60))
    })
    expect(chamadas).toEqual([])
  })
})

describe('Dock — legendas permanentes e dica após o clique', () => {
  it('os seis nomes ficam sempre no DOM como legenda, sem duplicar o nome acessível do botão', () => {
    render(<DockNavegacao ativo="patrimonio" pendencias={null} icones={ICONES} aoNavegar={vi.fn()} />)
    const legendas = Array.from(document.querySelectorAll('.dock-caption'))
    expect(legendas.map((l) => l.textContent)).toEqual(MODULOS.map(([, rotulo]) => rotulo))
    legendas.forEach((l) => expect(l).toHaveAttribute('aria-hidden', 'true'))
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(MODULOS.map(([, rotulo]) => rotulo))
  })

  it('clique de mouse recolhe a dica do item até o ponteiro sair; ao voltar ela reaparece; clique por teclado não recolhe', async () => {
    const user = userEvent.setup()
    render(<DockNavegacao ativo="home" pendencias={null} icones={ICONES} aoNavegar={vi.fn()} />)
    const item = screen.getByTestId('nav-patrimonio')
    await user.click(item)
    expect(item).toHaveAttribute('data-recolhido')
    await user.unhover(item)
    expect(item).not.toHaveAttribute('data-recolhido')
    item.focus()
    await user.keyboard('{Enter}')
    expect(item).not.toHaveAttribute('data-recolhido')
  })
})
