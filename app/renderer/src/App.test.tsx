// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from './App'
import { avisarPendenciasMudaram } from './home/useDecisoesPendentes'

//  Compartilha a leitura em voo. Cada teste instala outra API simulada
// uma promessa intencionalmente pendente do teste anterior não pertence a ela.
beforeEach(() => avisarPendenciasMudaram())

describe('App — navegação entre as experiências aprovadas', () => {
  it('abre na Visão geral por padrão', () => {
    render(<App />)
    expect(screen.getByRole('heading', { name: 'Visão geral' })).toBeInTheDocument()
  })

  it('navega da Visão geral para Documentos', async () => {
    const user = userEvent.setup()
    render(<App />)

    await user.click(screen.getByTestId('nav-adicionar-documentos'))

    expect(screen.getByRole('heading', { name: 'Documentos' })).toBeInTheDocument()
  })

  it('expõe as experiências aprovadas, nesta ordem (V1 UX premium: Despesas/Patrimônio; Configurações — correção "identidade própria não pode depender de script/terminal"; Financeiro — Fase 2, mês como contexto), e nenhuma outra', () => {
    render(<App />)
    // O controle de privacidade é global e vive no cabeçalho — a navegação lateral é só a lista de experiências.
    const items = within(screen.getByRole('navigation', { name: 'Navegação principal' })).getAllByRole('button').map((button) => button.querySelector('.dock-caption')?.textContent) // legenda permanente de cada item
    // Seis itens como na imagem aprovada; Entradas e saídas vive em Despesas e Rentabilidade em Patrimônio (abas), não no menu.
    expect(items).toEqual(['Visão geral', 'Documentos', 'Despesas', 'Patrimônio', 'Pendências', 'Configurações'])
  })

  it('Pendências é item do menu lateral e deixa de existir como botão no cabeçalho; o selo mostra só o que precisa de você', async () => {
    const user = userEvent.setup()
    const falha = (): unknown => new Proxy(() => new Promise(() => {}), { get: (_t, k) => (k === 'then' ? undefined : falha()) })
    ;(window as unknown as { aureon: unknown }).aureon = new Proxy({}, { get: () => falha() })
    render(<App />)
    const menu = within(screen.getByRole('navigation', { name: 'Navegação principal' }))
    expect(menu.getByRole('button', { name: 'Pendências' })).toBeInTheDocument()
    expect(screen.getByRole('banner')).not.toContainElement(screen.getByTestId('nav-pendencias'))
    await user.click(screen.getByTestId('nav-pendencias'))
    expect(screen.getByRole('heading', { name: 'Pendências' })).toBeInTheDocument()
    expect(screen.getByTestId('nav-pendencias')).toHaveAttribute('aria-current', 'page')
  })

  it('Despesas abre em Resumo do mês e tem a aba Movimentações; Patrimônio tem Patrimônio e Rentabilidade — o item do menu fica em destaque nas duas', async () => {
    const user = userEvent.setup()
    const falha = (): unknown => new Proxy(() => new Promise(() => {}), { get: (_t, k) => (k === 'then' ? undefined : falha()) })
    ;(window as unknown as { aureon: unknown }).aureon = new Proxy({}, { get: () => falha() })
    render(<App />)
    await user.click(screen.getByTestId('nav-movimentacoes'))
    expect(screen.getByRole('heading', { name: 'Despesas' })).toBeInTheDocument()
    expect(screen.getByTestId('aba-financeiro')).toHaveAttribute('aria-selected', 'true') // abre direto no Resumo do mês
    expect(screen.getByTestId('aba-financeiro')).toHaveTextContent('Resumo do mês')
    await user.click(screen.getByTestId('aba-movimentacoes'))
    expect(screen.getByRole('heading', { name: 'Despesas' })).toBeInTheDocument() // o título é o do grupo
    expect(screen.getByTestId('aba-movimentacoes')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('nav-movimentacoes')).toHaveAttribute('aria-current', 'page')
    await user.click(screen.getByTestId('nav-patrimonio'))
    await user.click(screen.getByTestId('aba-performance'))
    expect(screen.getByRole('heading', { name: 'Patrimônio' })).toBeInTheDocument()
    expect(screen.getByTestId('nav-patrimonio')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByTestId('aba-performance')).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByTestId('nav-financeiro')).toBeNull()
    expect(screen.queryByTestId('nav-performance')).toBeNull()
  })
})

describe('App — controle global de privacidade', () => {
  beforeEach(() => {
    try { localStorage.removeItem('aureon:ocultarValores') } catch { /* sem storage */ }
    // Qualquer leitura de qualquer tela fica pendente (carregando): só interessa o shell/cabeçalho.
    const falha = (): unknown => new Proxy(() => new Promise(() => {}), { get: (_t, k) => (k === 'then' ? undefined : falha()) })
    ;(window as unknown as { aureon: unknown }).aureon = new Proxy({}, { get: () => falha() })
  })

  it('existe UM único controle, no cabeçalho, em toda experiência — e nenhuma tela traz um controle próprio', async () => {
    const user = userEvent.setup()
    render(<App />)
    const abrirTela = async (id: string) => {
      // Entradas e saídas e Rentabilidade são abas dentro de Despesas e de Patrimônio.
      if (id === 'financeiro') { await user.click(screen.getByTestId('nav-movimentacoes')); await user.click(screen.getByTestId('aba-financeiro')) }
      else if (id === 'performance') { await user.click(screen.getByTestId('nav-patrimonio')); await user.click(screen.getByTestId('aba-performance')) }
      else await user.click(screen.getByTestId(`nav-${id}`))
    }
    for (const id of ['home', 'financeiro', 'movimentacoes', 'patrimonio', 'performance', 'adicionar-documentos', 'pendencias', 'configuracoes']) {
      await abrirTela(id)
      const controles = screen.getAllByTestId('botao-ocultar-valores')
      expect(controles, id).toHaveLength(1)
      expect(screen.getByRole('banner')).toContainElement(controles[0]!)
    }
  })

  it('a altura do cabeçalho não depende do CTA: ele some em Home/Adicionar documentos e o controle de privacidade permanece', async () => {
    const user = userEvent.setup()
    render(<App />)
    expect(screen.queryByTestId('app-header-adicionar-documentos')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('nav-movimentacoes'))
    expect(screen.getByTestId('app-header-adicionar-documentos')).toBeInTheDocument()
    expect(screen.getByTestId('botao-ocultar-valores')).toBeInTheDocument()
    // O CTA é o PRIMEIRO do grupo alinhado à direita — os demais botões nunca mudam de posição quando ele aparece
    expect(screen.getByTestId('app-header-adicionar-documentos').parentElement?.firstElementChild).toBe(screen.getByTestId('app-header-adicionar-documentos'))
    expect(screen.getByTestId('botao-tour').parentElement?.lastElementChild).toBe(screen.getByTestId('botao-tour'))
  })

  it('alterna a preferência global, persiste e continua valendo ao trocar de experiência', async () => {
    const user = userEvent.setup()
    render(<App />)
    const botao = screen.getByTestId('botao-ocultar-valores')
    expect(botao).toHaveAttribute('aria-pressed', 'false')
    expect(botao).toHaveTextContent('Ocultar valores')
    await user.click(botao)
    expect(botao).toHaveAttribute('aria-pressed', 'true')
    expect(botao).toHaveTextContent('Mostrar valores')
    expect(localStorage.getItem('aureon:ocultarValores')).toBe('true')
    await user.click(screen.getByTestId('nav-configuracoes'))
    expect(screen.getByTestId('botao-ocultar-valores')).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByTestId('botao-ocultar-valores'))
    expect(localStorage.getItem('aureon:ocultarValores')).toBe('false')
  })
})

describe('App — selo de Pendências na sidebar: mesma contagem composta da Home', () => {
  function fontes(sobras: Record<string, unknown> = {}) {
    ;(window as unknown as { aureon: unknown }).aureon = {
      pendencias: { resumo: vi.fn().mockResolvedValue({ prontas: 0, necessitaDecisao: 0, grupos: [], itensProntos: [] }) },
      vigenciaSantander: { pendencias: vi.fn().mockResolvedValue({ estado: 'ok', grupos: [{ estado: 'em-conflito' }, { estado: 'decidido' }], filtroAtivo: false, santanderIndeterminado: false }) },
      faturasItau: { pendencias: vi.fn().mockResolvedValue({ estado: 'ok', grupos: [{ estado: 'conteudo-distinto' }], semResolucao: [], correspondenciasOcr: [], filtroAtivo: false, itauIndeterminado: false }) },
      faturaC6: { pendencias: vi.fn().mockResolvedValue({ estado: 'ok', pendentes: [{}, {}], decisoesAtivas: [] }) },
      home: { resumo: vi.fn().mockRejectedValue(new Error('fora do cobertura deste teste')) },
      financeiro: { mesesDisponiveis: vi.fn().mockRejectedValue(new Error('x')) },
      patrimonio: { mesesDisponiveis: vi.fn().mockRejectedValue(new Error('x')) },
      ...sobras
    }
  }

  it('o selo soma itens + vigência Santander + Itaú + C6 (nunca só os itens)', async () => {
    fontes()
    render(<App />)
    await waitFor(() => expect(screen.getByTestId('nav-selo-pendencias')).toHaveTextContent('4')) // 0 itens + 1 Santander + 1 Itaú + 2 C6
  })

  it('selo inclui uma competência documental pendente sem dupla contagem', async () => {
    const doc = { documentoFisicoId: 'doc-1', nomeArquivoOriginal: null, criadoEm: '' }
    fontes({ patrimonio: { mesesDisponiveis: vi.fn().mockResolvedValue([]), documentosComCompetenciaPendente: vi.fn().mockResolvedValue([doc, doc]) } })
    render(<App />)
    await waitFor(() => expect(screen.getByTestId('nav-selo-pendencias')).toHaveTextContent('5'))
  })

  it('fonte não lida: o selo mostra só as decisões comprovadas (a Home avisa que pode haver mais) — nada é inventado', async () => {
    fontes({ faturaC6: { pendencias: vi.fn().mockRejectedValue(new Error('falha')) } })
    render(<App />)
    await waitFor(() => expect(screen.getByTestId('nav-selo-pendencias')).toHaveTextContent('2')) // conhecidas: 1 Santander + 1 Itaú
  })
})
