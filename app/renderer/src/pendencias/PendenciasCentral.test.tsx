// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PendenciasCentral } from './PendenciasCentral'
import { comporDecisoes } from '../home/useDecisoesPendentes'

/**
 * Central de Pendências (rota): quatro submódulos, cartões, filtros e detalhe. Cobre o que o plano prometeu: nenhuma pendência escondida, contagem = `comporDecisoes`,
 * seções fora da contagem sem número, erro nunca vira "Tudo certo", teclado e hospedagem dos componentes reais.
 */
const ITENS_VAZIO = { prontas: 0, necessitaDecisao: 0, grupos: [], itensProntos: [] }
const ITENS_UM = {
  prontas: 0,
  necessitaDecisao: 1,
  itensProntos: [],
  grupos: [{ tipo: 'btg-receita-data-liquidacao-ausente', itensAfetados: 1, opcoes: { tipoResposta: 'data_iso' }, itens: [{ itemPropostoId: 1, descricao: 'DIVIDENDOS FICTICIOS', valor: 5 }] }]
}
const SANT_VAZIO = { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [] }
const ITAU_VAZIO = { estado: 'ok', filtroAtivo: false, grupos: [], semResolucao: [], correspondenciasOcr: [], itauIndeterminado: false }
const C6_VAZIO = { estado: 'ok', pendentes: [], decisoesAtivas: [], documentos: [] }
const C6_UM = { estado: 'ok', pendentes: [{ documentoFisicoId: 'c6-sintetico', importadoEm: '2026-03-01T10:00:00.000Z', itens: 3, total: '10.00', nomeArquivoOriginal: 'fatura-c6.pdf' }], decisoesAtivas: [], documentos: [] }

function configurar(o: { itens?: unknown; sant?: unknown; itau?: unknown; c6?: unknown; semFinalidade?: number; competencias?: unknown } = {}) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    patrimonio: { documentosComCompetenciaPendente: vi.fn().mockResolvedValue(o.competencias ?? []) },
    pendencias: { resumo: vi.fn().mockResolvedValue(o.itens ?? ITENS_VAZIO), aplicarDecisao: vi.fn() },
    vigenciaSantander: { pendencias: vi.fn().mockResolvedValue(o.sant ?? SANT_VAZIO) },
    faturasItau: { pendencias: vi.fn().mockResolvedValue(o.itau ?? ITAU_VAZIO) },
    faturaC6: { pendencias: vi.fn().mockResolvedValue(o.c6 ?? C6_VAZIO) },
    home: { resumo: vi.fn().mockResolvedValue({ movimentacoesSemFinalidade: o.semFinalidade ?? 0 }) }
  }
}

beforeEach(() => vi.clearAllMocks())

describe('Central de Pendências — estrutura', () => {
  it('mostra o carregamento e depois as quatro abas', async () => {
    configurar()
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    expect(screen.getByTestId('pendencias-carregando')).toBeInTheDocument()
    const abas = await screen.findAllByRole('tab')
    expect(abas.map((a) => a.textContent?.replace(/\d+$/, ''))).toEqual(['Visão geral', 'Despesas e Receitas', 'Patrimônio', 'Documentos e Revisões'])
  })

  it('sem decisões e com todas as fontes lidas: "Tudo certo" (mesmo testid de antes) e "A classificar" fora da contagem', async () => {
    configurar({ semFinalidade: 4 })
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('pendencias-vazio')).toHaveTextContent('Nenhuma decisão precisa de você')
    expect(screen.getByTestId('pendencias-cabecalho')).toHaveTextContent('Nenhuma decisão precisa de você agora')
    expect(screen.getByTestId('pendencias-a-classificar')).toHaveTextContent('4 movimentações a classificar — não é uma decisão')
  })

  it('o total do cabeçalho é o MESMO que comporDecisoes entrega ao selo e à Home', async () => {
    configurar({ itens: ITENS_UM, c6: C6_UM })
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    const esperado = comporDecisoes({ itens: ITENS_UM as never, santander: SANT_VAZIO as never, itau: ITAU_VAZIO as never, c6: C6_UM as never, competencias: [] }).total
    expect(esperado).toBe(2)
    expect(await screen.findByTestId('pendencias-cabecalho')).toHaveTextContent(`${esperado} decisões precisam de você`)
    expect(screen.getByTestId('pc-total')).toHaveTextContent(String(esperado))
    expect(screen.getByTestId('pc-aba-visao-geral')).toHaveTextContent(String(esperado))
  })
})

describe('Central de Pendências — submódulos', () => {
  it('Fatura C6 fica em Documentos e Revisões;: Patrimônio e Despesas não a mostram', async () => {
    configurar({ c6: C6_UM })
    const u = userEvent.setup()
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    await screen.findByTestId('pc-aba-documentos')
    await u.click(screen.getByTestId('pc-aba-documentos'))
    expect(screen.getByTestId('pc-cartao-c6')).toBeInTheDocument()
    expect(screen.getByTestId('pc-cartao-c6')).toHaveTextContent('1 fatura C6 aguarda')
    await u.click(screen.getByTestId('pc-aba-despesas-receitas'))
    expect(screen.queryByTestId('pc-cartao-c6')).toBeNull()
    await u.click(screen.getByTestId('pc-aba-patrimonio'))
    expect(screen.queryByTestId('pc-cartao-c6')).toBeNull()
  })

  it('Documento sem mês vai para Documentos e carrega o chip de origem Patrimônio', async () => {
    configurar({ competencias: [{ documentoFisicoId: 'doc-1', nomeArquivoOriginal: null, criadoEm: '' }] })
    const u = userEvent.setup()
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    await u.click(await screen.findByTestId('pc-aba-documentos'))
    const cartao = screen.getByTestId('pc-cartao-competencia')
    expect(within(cartao).getByText('Patrimônio')).toBeInTheDocument()
    expect(cartao).toHaveTextContent('Precisa de você')
  })

  it('As quatro seções fora da contagem aparecem identificadas e SEM número', async () => {
    configurar()
    const u = userEvent.setup()
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    await u.click(await screen.findByTestId('pc-aba-despesas-receitas'))
    for (const id of ['conciliacaoCartao', 'cartoesNovos', 'loteCategorizacao', 'pixSemFinalidade']) {
      const c = screen.getByTestId(`pc-cartao-${id}`)
      expect(c).toHaveTextContent('fora da contagem')
      expect(c.querySelector('.pc-card__q')).toBeNull()
    }
    // a aba continua dizendo que nada obrigatório está aberto, sem inventar totais
    expect(screen.getByTestId('pc-sub-despesas-receitas')).toHaveTextContent('Nada obrigatório aqui.')
  })

  it('abrir um cartão hospeda o componente REAL da fonte (gaveta) e Esc fecha devolvendo o foco', async () => {
    configurar({ c6: C6_UM })
    const u = userEvent.setup()
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    await u.click(await screen.findByTestId('pc-aba-documentos'))
    const cartao = screen.getByTestId('pc-cartao-c6')
    await u.click(cartao)
    const gaveta = await screen.findByRole('dialog')
    expect(within(gaveta).getByTestId('fatura-c6')).toBeInTheDocument()
    await u.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('itens a decidir: a ação "Confirmar data" continua desabilitada até informar a data (mesma salvaguarda)', async () => {
    configurar({ itens: ITENS_UM })
    const u = userEvent.setup()
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    await u.click(await screen.findByTestId('pc-aba-patrimonio'))
    await u.click(screen.getByTestId('pc-cartao-itens'))
    expect(await screen.findByTestId('aplicar-1')).toBeDisabled()
    expect(screen.getByText('Informe a data para confirmar.')).toBeInTheDocument()
  })
})

describe('Central de Pendências — nada escondido', () => {
  it('fonte que não pôde ser lida: cartão "não pôde ser lida" e nunca "Tudo certo"', async () => {
    configurar({ c6: { estado: 'erro' } })
    const u = userEvent.setup()
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('pendencias-incompleto')).toBeInTheDocument()
    expect(screen.queryByTestId('pendencias-vazio')).toBeNull()
    await u.click(screen.getByTestId('pc-aba-documentos'))
    expect(screen.getByTestId('pc-cartao-c6')).toHaveTextContent('não pôde ser lida')
    expect(screen.getByTestId('pc-sub-documentos')).not.toHaveTextContent('Nada obrigatório aqui.')
  })

  it('decisão já registrada continua visível (Registradas) e não conta como pendente', async () => {
    const grupo = {
      grupo: 'g', ano: 2026, mes: 1, estado: 'decidido', impressao: 'i', extratos: [], diasDivergentes: [], totalDiasDivergentes: 0, decisaoAtiva: null
    }
    configurar({ sant: { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [grupo] } })
    const u = userEvent.setup()
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    await u.click(await screen.findByTestId('pc-aba-documentos'))
    expect(screen.getByTestId('pc-cartao-santander')).toHaveTextContent('Decisão registrada')
    expect(screen.getByTestId('pendencias-cabecalho')).toHaveTextContent('Nenhuma decisão precisa de você agora')
    await u.click(screen.getByTestId('pc-f-situacao-registradas'))
    expect(screen.getByTestId('pc-cartao-santander')).toBeInTheDocument()
  })
})

describe('Central de Pendências — filtros e teclado', () => {
  it('filtro de módulo recorta pelo mesmo domínio das gavetas; "Limpar filtros" restaura', async () => {
    configurar({ c6: C6_UM, itens: ITENS_UM })
    const u = userEvent.setup()
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    await u.click(await screen.findByTestId('pc-aba-visao-geral'))
    expect(screen.getByTestId('pc-fila')).toHaveTextContent('fatura C6')
    await u.click(screen.getByTestId('pc-f-modulo-patrimonio'))
    expect(screen.getByTestId('pc-fila')).not.toHaveTextContent('fatura C6')
    expect(screen.getByTestId('pc-fila')).toHaveTextContent('item')
    await u.click(screen.getByTestId('pc-f-limpar'))
    expect(screen.getByTestId('pc-fila')).toHaveTextContent('fatura C6')
  })

  it('Sem fonte que exponha mês, o filtro de Mês nem aparece', async () => {
    configurar({ c6: C6_UM })
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    await screen.findByTestId('pc-filtros')
    expect(screen.queryByLabelText('Mês')).toBeNull()
  })

  it('setas navegam entre as abas (tablist com foco móvel)', async () => {
    configurar()
    const u = userEvent.setup()
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    const primeira = await screen.findByTestId('pc-aba-visao-geral')
    primeira.focus()
    await u.keyboard('{ArrowRight}')
    await waitFor(() => expect(screen.getByTestId('pc-aba-despesas-receitas')).toHaveAttribute('aria-selected', 'true'))
    expect(screen.getByTestId('pc-aba-despesas-receitas')).toHaveAttribute('tabindex', '0')
    expect(primeira).toHaveAttribute('tabindex', '-1')
    await u.keyboard('{End}')
    await waitFor(() => expect(screen.getByTestId('pc-aba-documentos')).toHaveAttribute('aria-selected', 'true'))
  })

  it('"Resolver a primeira" abre a primeira decisão da fila na ordem da lista completa', async () => {
    configurar({ c6: C6_UM, itens: ITENS_UM })
    const u = userEvent.setup()
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    await u.click(await screen.findByTestId('pc-resolver-primeira'))
    // na lista completa "Itens a decidir" vem antes da fatura C6
    expect(await screen.findByRole('dialog')).toHaveAccessibleName(/item/i)
  })
})

/** Resumo expansível das consultas; falha fica à vista fora da lista recolhida. */
describe('Pendências — consultas resumidas', () => {
  it('uma linha com a contagem e a lista completa recolhida', async () => {
    configurar()
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    const resumo = await screen.findByTestId('pc-fontes-resumo')
    await waitFor(() => expect(resumo.textContent).toMatch(/consultas responderam/))
    expect(screen.getByTestId('pc-fontes').closest('details')).not.toHaveAttribute('open')
  })

  it('consulta com erro aparece pelo nome, fora da lista recolhida', async () => {
    configurar({ c6: { estado: 'erro' } })
    render(<PendenciasCentral onNavigate={vi.fn()} />)
    const falhas = await screen.findByTestId('pc-fontes-falhas')
    expect(falhas).toHaveTextContent('Faturas C6 · não lida')
    expect(falhas.closest('details')).toBeNull()
  })
})
