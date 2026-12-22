// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { Pendencias } from './Pendencias'
import { comporDecisoes } from '../home/useDecisoesPendentes'
import userEvent from '@testing-library/user-event'

/**
 * Pendências como fila de decisões: a contagem do topo é A MESMA do selo/Home (`comporDecisoes`)
 * "A classificar" nunca é decisão; vazio só com todas as fontes lidas.
 */
const ITENS_UM = {
  prontas: 0,
  necessitaDecisao: 1,
  itensProntos: [],
  grupos: [{ tipo: 'btg-receita-data-liquidacao-ausente', itensAfetados: 1, opcoes: { tipoResposta: 'data_iso' }, itens: [{ itemPropostoId: 1, descricao: 'DIVIDENDOS FICTICIOS', valor: 5 }] }]
}
const ITENS_VAZIO = { prontas: 0, necessitaDecisao: 0, grupos: [], itensProntos: [] }
const SANT_VAZIO = { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [] }
const ITAU_VAZIO = { estado: 'ok', filtroAtivo: false, grupos: [], semResolucao: [], correspondenciasOcr: [] }
const C6_VAZIO = { estado: 'ok', pendentes: [], decisoesAtivas: [], documentos: [] }

function configurar(o: { itens?: unknown; sant?: unknown; itau?: unknown; c6?: unknown; semFinalidade?: number } = {}) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    patrimonio: { documentosComCompetenciaPendente: vi.fn().mockResolvedValue([]) },
    pendencias: { resumo: vi.fn().mockResolvedValue(o.itens ?? ITENS_VAZIO), aplicarDecisao: vi.fn() },
    vigenciaSantander: { pendencias: vi.fn().mockResolvedValue(o.sant ?? SANT_VAZIO) },
    faturasItau: { pendencias: vi.fn().mockResolvedValue(o.itau ?? ITAU_VAZIO) },
    faturaC6: { pendencias: vi.fn().mockResolvedValue(o.c6 ?? C6_VAZIO) },
    home: { resumo: vi.fn().mockResolvedValue({ movimentacoesSemFinalidade: o.semFinalidade ?? 0 }) }
  }
}

beforeEach(() => vi.clearAllMocks())

describe('Pendências — fila de decisões', () => {
  it('competência pendente entra uma vez na contagem e navega ao Patrimônio', async () => {
    configurar()
    const doc = { documentoFisicoId: 'ativos-sintetico', nomeArquivoOriginal: null, criadoEm: '' }
    window.aureon.patrimonio.documentosComCompetenciaPendente = vi.fn().mockResolvedValue([doc, doc])
    const onNavigate = vi.fn()
    render(<Pendencias onNavigate={onNavigate} />)
    expect(await screen.findByTestId('pendencias-cabecalho')).toHaveTextContent('1 decisão')
    expect(screen.queryByText('Tudo certo')).not.toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Informar mês no Patrimônio' }))
    expect(onNavigate).toHaveBeenCalledWith('patrimonio')
  })

  it('falha na consulta de competências nunca produz Tudo certo', async () => {
    configurar()
    window.aureon.patrimonio.documentosComCompetenciaPendente = vi.fn().mockRejectedValue(new Error('falha'))
    render(<Pendencias />)
    expect(await screen.findByTestId('pendencias-incompleto')).toBeInTheDocument()
    expect(screen.queryByText('Tudo certo')).not.toBeInTheDocument()
  })
  it('o total do topo é o mesmo que comporDecisoes entrega ao selo da sidebar', async () => {
    const fontes = { itens: ITENS_UM as never, santander: SANT_VAZIO as never, itau: ITAU_VAZIO as never, c6: C6_VAZIO as never }
    configurar({ itens: ITENS_UM })
    render(<Pendencias onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('pendencias-cabecalho')).toBeInTheDocument())
    expect(comporDecisoes(fontes).total).toBe(1)
    expect(screen.getByTestId('pendencias-cabecalho')).toHaveTextContent('1 decisão precisa de você')
    expect(screen.getByTestId('pendencias-tipos')).toBeInTheDocument()
  })

  it('"A classificar" é separado e explicitamente NÃO é decisão: não altera o total nem impede "Tudo certo"', async () => {
    configurar({ semFinalidade: 4 })
    render(<Pendencias onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('pendencias-vazio')).toBeInTheDocument())
    expect(screen.getByTestId('pendencias-vazio')).toHaveTextContent('Nenhuma decisão precisa de você')
    expect(screen.getByTestId('pendencias-a-classificar')).toHaveTextContent('4 movimentações a classificar')
    expect(screen.getByTestId('pendencias-a-classificar')).toHaveTextContent('não é uma decisão')
  })

  it('vazio informa as quatro fontes verificadas', async () => {
    configurar()
    render(<Pendencias onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('pendencias-verificadas')).toBeInTheDocument())
    expect(screen.getByTestId('pendencias-verificadas')).toHaveTextContent('faturas C6')
  })

  it('fonte que não pôde ser lida: nunca "Tudo certo" e o topo avisa que o total pode estar incompleto', async () => {
    configurar({ c6: { estado: 'erro' } })
    render(<Pendencias onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('pendencias-incompleto')).toBeInTheDocument())
    expect(screen.queryByTestId('pendencias-vazio')).toBeNull()
    expect(screen.getByTestId('pendencias-cabecalho')).not.toHaveTextContent('Nenhuma decisão precisa de você')
  })

  it('ação desabilitada comunica o porquê (dica visível)', async () => {
    configurar({ itens: ITENS_UM })
    render(<Pendencias onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('aplicar-1')).toBeDisabled())
    expect(screen.getByText('Informe a data para confirmar.')).toBeInTheDocument()
  })
})
