// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { Financeiro } from './Financeiro'
import { ReceitasIdentificadas } from './ReceitasIdentificadas'
import type { FinanceiroMensalIpc, GrupoReceitaIdentificadaIpc, ReceitasIdentificadasIpc } from '../../../application/ipc-contract'
import { DESPESAS_SEM_PROVA } from './despesas-fixture'

/** Receitas identificadas (UI): só apresenta o DTO; grupo indisponível nunca é R$ 0,00; soma rotulada como parcial. */
const NAO_CONTEMPLADOS = ['aluguel-acoes', 'renda-opcoes', 'renda-acoes-brasil', 'renda-acoes-internacionais', 'renda-cripto', 'outras-receitas'] as const
const g = (p: Partial<GrupoReceitaIdentificadaIpc> & Pick<GrupoReceitaIdentificadaIpc, 'grupo'>): GrupoReceitaIdentificadaIpc => ({
  situacao: 'disponivel',
  motivo: null,
  total: '10.00',
  quantidade: 1,
  processamentoDesatualizado: false,
  ...p
})
const R = (grupos: GrupoReceitaIdentificadaIpc[], totalParcial: string | null): ReceitasIdentificadasIpc => {
  const comValor = grupos.filter((x) => x.total !== null).length
  return { grupos, totalParcial, gruposComValor: comValor, gruposIndisponiveis: grupos.length - comValor, tiposNaoContemplados: NAO_CONTEMPLADOS }
}
const mascarar = (t: string) => t

describe('ReceitasIdentificadas (componente)', () => {
  it('mostra a suspensão e o subtotal disponível juntos, sem expor conta real nem afirmar consolidação completa', () => {
    const receitas = { ...R([g({ grupo: 'Dividendos', total: '50.00', situacao: 'cobertura-parcial' })], '50.00'), coberturaBtg: { estado: 'parcial' as const, contasSuspensas: ['Conta BTG 1'] } }
    render(<ReceitasIdentificadas mascarar={mascarar} receitas={receitas} />)
    expect(screen.getByTestId('financeiro-receitas')).toContainElement(screen.getByTestId('btg-cobertura-parcial'))
    expect(screen.getByTestId('btg-cobertura-parcial')).toHaveTextContent('Conta BTG 1')
    expect(screen.getByTestId('btg-cobertura-parcial')).toHaveTextContent('não são uma consolidação completa')
    expect(screen.getByTestId('financeiro-receitas-total')).toHaveTextContent('R$ 50,00')
  })
  it('rotula a soma como "Receitas identificadas — parcial" e declara os tipos ainda não contemplados', () => {
    render(<ReceitasIdentificadas mascarar={mascarar} receitas={R([g({ grupo: 'Dividendos', total: '30.30', quantidade: 2 })], '30.30')} />)
    expect(screen.getByRole('heading', { name: 'Receitas identificadas — parcial' })).toBeInTheDocument()
    expect(screen.getByTestId('financeiro-receitas-total')).toHaveTextContent('R$ 30,30')
    expect(screen.getByTestId('financeiro-receitas-resumo')).toHaveTextContent('Soma parcial — não é toda a receita do mês')
    const nao = screen.getByTestId('financeiro-receitas-nao-contemplados')
    for (const t of ['Aluguel de ações', 'Renda com Opções', 'Renda com Ações Brasil', 'Renda com Ações Internacionais', 'Renda com Cripto', 'outras receitas']) {
      expect(nao).toHaveTextContent(t)
    }
  })

  it('cada situação é mostrada com o seu rótulo; grupo indisponível mostra "Indisponível" e NUNCA R$ 0,00', () => {
    const grupos: GrupoReceitaIdentificadaIpc[] = [
      g({ grupo: 'Salario', situacao: 'ausencia-nao-confirmada', motivo: 'vigencia-santander-nao-confirmada', total: null, quantidade: 0 }),
      g({ grupo: 'Dividendos', situacao: 'cobertura-parcial', motivo: 'cobertura-parcial-do-mes', total: '30.30', quantidade: 2 }),
      g({ grupo: 'RendimentosFii', situacao: 'identidade-bloqueada', motivo: 'identidade-bloqueada', total: null, quantidade: 0 })
    ]
    render(<ReceitasIdentificadas mascarar={mascarar} receitas={R(grupos, '30.30')} />)
    expect(screen.getByTestId('financeiro-receitas-grupo-Salario')).toHaveAttribute('data-situacao', 'ausencia-nao-confirmada')
    expect(screen.getByTestId('financeiro-receitas-grupo-Salario-valor')).toHaveTextContent('Indisponível')
    expect(screen.getByTestId('financeiro-receitas-grupo-Salario-situacao')).toHaveTextContent('Ausência não confirmada')
    expect(screen.getByTestId('financeiro-receitas-grupo-Salario-situacao')).toHaveTextContent('nenhum crédito Santander entra aqui')
    expect(screen.getByTestId('financeiro-receitas-grupo-Dividendos-situacao')).toHaveTextContent('Cobertura parcial')
    expect(screen.getByTestId('financeiro-receitas-grupo-RendimentosFii-valor')).toHaveTextContent('Indisponível')
    expect(screen.getByTestId('financeiro-receitas-grupo-RendimentosFii-situacao')).toHaveTextContent('Identidade de conta bloqueada')
    expect(screen.getByTestId('financeiro-receitas-resumo')).toHaveTextContent('2 grupos indisponíveis (não somado como zero)')
    expect(document.body.textContent).not.toContain('R$ 0,00')
  })

  it('processamento desatualizado: valor preservado e situação declarada', () => {
    render(<ReceitasIdentificadas mascarar={mascarar} receitas={R([g({ grupo: 'Dividendos', situacao: 'processamento-desatualizado', total: '30.30', quantidade: 2, processamentoDesatualizado: true })], '30.30')} />)
    expect(screen.getByTestId('financeiro-receitas-grupo-Dividendos-situacao')).toHaveTextContent('Processamento desatualizado')
    expect(screen.getByTestId('financeiro-receitas-grupo-Dividendos-valor')).toHaveTextContent('R$ 30,30')
  })

  it('nenhum grupo com valor: "Sem valor confirmado", nunca R$ 0,00; DTO sem grupos não renderiza nada', () => {
    const grupos = [g({ grupo: 'Salario', situacao: 'ausencia-nao-confirmada', total: null, quantidade: 0, motivo: 'sem-movimentacoes-no-mes' })]
    render(<ReceitasIdentificadas mascarar={mascarar} receitas={R(grupos, null)} />)
    expect(screen.getByTestId('financeiro-receitas-total')).toHaveTextContent('Sem valor confirmado')
    const vazio = render(<ReceitasIdentificadas mascarar={mascarar} receitas={R([], null)} />)
    expect(vazio.container).toBeEmptyDOMElement()
  })

  it('o valor mascarado passa pelo controle de privacidade existente', () => {
    render(<ReceitasIdentificadas mascarar={() => '••••'} receitas={R([g({ grupo: 'Dividendos', total: '30.30' })], '30.30')} />)
    expect(screen.getByTestId('financeiro-receitas-total')).toHaveTextContent('••••')
    expect(screen.getByTestId('financeiro-receitas-total')).not.toHaveTextContent('30,30')
  })

})

const BASE: FinanceiroMensalIpc = {
  periodo: { ano: 2026, mes: 5 },
  temCobertura: false,
  movimentacoesNosTotais: 0,
  despesasIdentificadas: DESPESAS_SEM_PROVA,
  receitasIdentificadas: R(
    [
      g({ grupo: 'Salario', situacao: 'ausencia-nao-confirmada', motivo: 'sem-movimentacoes-no-mes', total: null, quantidade: 0 }),
      g({ grupo: 'Dividendos', total: '30.30', quantidade: 2 }),
      g({ grupo: 'RendimentosFii', total: '0.05', quantidade: 1 })
    ],
    '30.35'
  ),
  integridadePromocao: { estado: 'completa' },
  vigenciaSantander: {
    estado: 'sem-extrato-santander',
    extratos: 0,
    vigentes: 0,
    naoVigentes: 0,
    emConflito: 0,
    naoAvaliados: 0,
    decisoesForaDaVigencia: 0,
    correcoesNaoReconhecidas: 0,
    filtroAtivo: false,
    totaisIncluemDocumentosNaoVigentes: false,
    totaisSantanderIndeterminados: false
  },
  fluxo: {
    entradasQuantidade: 0,
    entradasValor: '0.00',
    saidasQuantidade: 0,
    saidasValor: '0.00',
    resultadoValor: '0.00',
    ambiguosQuantidade: 0,
    ambiguosValor: '0.00',
    salarioIdentificado: { quantidade: 0, valor: '0.00', demaisEntradasQuantidade: 0, demaisEntradasValor: '0.00' }
  },
  despesasPorCategoria: [],
  outrasMovimentacoes: [],
  comparativo: { disponivel: false, motivo: 'periodo_atual_sem_cobertura' },
  competenciaItauIndeterminada: false,
  coberturaItauFatura: { estado: 'sem-fatura-no-mes' },
  competenciaC6Indeterminada: false,
  insights: []
}

describe('Financeiro — mês com APENAS proventos', () => {
  it('o mês é selecionável e mostra as receitas; Entradas/Saídas/Resultado NÃO viram R$ 0,00 (sem movimentações organizadas)', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = {
      financeiro: { mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: [{ ano: 2026, mes: 5 }], c6MesesIndeterminados: false }), resumoMensal: vi.fn().mockResolvedValue(BASE) }
    }
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-receitas')).toBeInTheDocument())
    expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Maio de 2026')
    expect(screen.getByTestId('financeiro-sem-cobertura')).toBeInTheDocument()
    expect(screen.queryByTestId('financeiro-entradas')).not.toBeInTheDocument()
    expect(screen.getByTestId('financeiro-receitas-total')).toHaveTextContent('R$ 30,35')
    expect(screen.getByTestId('financeiro-receitas-grupo-Salario-valor')).toHaveTextContent('Indisponível')
  })

  it('mês com transações: as receitas aparecem depois do Salário identificado, e Entradas/Saídas seguem como estão', async () => {
    const comTransacoes: FinanceiroMensalIpc = {
      ...BASE,
      temCobertura: true,
      movimentacoesNosTotais: 5,
      fluxo: { ...BASE.fluxo, entradasQuantidade: 2, entradasValor: '1200.00', saidasQuantidade: 3, saidasValor: '450.00', resultadoValor: '750.00' }
    }
    ;(window as unknown as { aureon: unknown }).aureon = {
      financeiro: { mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: [{ ano: 2026, mes: 5 }], c6MesesIndeterminados: false }), resumoMensal: vi.fn().mockResolvedValue(comTransacoes) }
    }
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-resumo')).toBeInTheDocument())
    expect(screen.getByTestId('financeiro-entradas')).toHaveTextContent('R$ 1.200,00')
    expect(screen.getByTestId('financeiro-receitas')).toBeInTheDocument()
    expect(screen.queryByTestId('financeiro-sem-cobertura')).not.toBeInTheDocument()
  })
})
