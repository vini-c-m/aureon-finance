// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { Financeiro } from './Financeiro'
import { VigenciaSantander } from './VigenciaSantander'
import type { FinanceiroMensalIpc, VigenciaSantanderMesIpc } from '../../../application/ipc-contract'
import { DESPESAS_SEM_PROVA } from './despesas-fixture'

/**
 * Vigência dos extratos Santander no Financeiro (informativa; o filtro está DESLIGADO). O renderer só reage
 * ao `estado` do DTO. Mês em conflito segue acessível, com o aviso explícito de valores NÃO confirmados.
 */
const V = (p: Partial<VigenciaSantanderMesIpc> & Pick<VigenciaSantanderMesIpc, 'estado'>): VigenciaSantanderMesIpc => ({
  extratos: 0,
  vigentes: 0,
  naoVigentes: 0,
  emConflito: 0,
  naoAvaliados: 0,
  decisoesForaDaVigencia: 0,
  correcoesNaoReconhecidas: 0,
  filtroAtivo: false,
  totaisSantanderIndeterminados: false,
  totaisIncluemDocumentosNaoVigentes: false,
  ...p
})

describe('VigenciaSantander (componente)', () => {
  it('sem extrato Santander, ou definida sem duplicidade: nada é renderizado', () => {
    const a = render(<VigenciaSantander vigencia={V({ estado: 'sem-extrato-santander' })} testId="v" />)
    expect(a.container).toBeEmptyDOMElement()
    const b = render(<VigenciaSantander vigencia={V({ estado: 'definida', extratos: 1, vigentes: 1 })} testId="v" />)
    expect(b.container).toBeEmptyDOMElement()
  })

  it('em conflito: valores NÃO confirmados, filtro ainda não ativo, comparações ocultas; singular/plural e decisões do usuário', () => {
    render(<VigenciaSantander vigencia={V({ estado: 'em-conflito', extratos: 2, emConflito: 2, decisoesForaDaVigencia: 2, totaisIncluemDocumentosNaoVigentes: true })} testId="v" />)
    const aviso = screen.getByTestId('v')
    expect(aviso).toHaveAttribute('data-estado', 'em-conflito')
    expect(aviso).toHaveTextContent('2 extratos divergem entre si')
    expect(aviso).toHaveTextContent('O filtro de versão em uso ainda não está ativo')
    expect(aviso).toHaveTextContent('NÃO são valores confirmados')
    expect(aviso).toHaveTextContent('2 correções suas estão em extrato que não é o que está em uso e não se perde')
  })

  it('não avaliada / definida com não vigentes / indeterminada: cada estado tem o seu aviso', () => {
    const a = render(<VigenciaSantander vigencia={V({ estado: 'nao-avaliada', extratos: 2, naoAvaliados: 1, totaisIncluemDocumentosNaoVigentes: true })} testId="a" />)
    expect(a.getByTestId('a')).toHaveTextContent('Ainda não avaliamos qual extrato Santander vale')
    const b = render(<VigenciaSantander vigencia={V({ estado: 'definida', extratos: 3, vigentes: 1, naoVigentes: 2, totaisIncluemDocumentosNaoVigentes: true })} testId="b" />)
    expect(b.getByTestId('b')).toHaveTextContent('2 extratos além do que está em uso')
    expect(b.getByTestId('b')).toHaveTextContent('podem contar o mesmo movimento mais de uma vez')
    const c = render(<VigenciaSantander vigencia={V({ estado: 'indeterminada' })} testId="c" />)
    expect(c.getByTestId('c')).toHaveAttribute('data-estado', 'indeterminada')
    expect(c.getByTestId('c')).toHaveTextContent('Não foi possível verificar a versão em uso')
  })
})

const BASE: FinanceiroMensalIpc = {
  periodo: { ano: 2026, mes: 3 },
  temCobertura: true,
  movimentacoesNosTotais: 5,
  receitasIdentificadas: { grupos: [], totalParcial: null, gruposComValor: 0, gruposIndisponiveis: 0, tiposNaoContemplados: [] },
  despesasIdentificadas: DESPESAS_SEM_PROVA,
  integridadePromocao: { estado: 'completa' },
  vigenciaSantander: V({ estado: 'sem-extrato-santander' }),
  fluxo: {
    entradasQuantidade: 2,
    entradasValor: '1200.00',
    saidasQuantidade: 3,
    saidasValor: '450.00',
    resultadoValor: '750.00',
    ambiguosQuantidade: 0,
    ambiguosValor: '0.00',
    salarioIdentificado: { quantidade: 0, valor: '0.00', demaisEntradasQuantidade: 0, demaisEntradasValor: '0.00' }
  },
  despesasPorCategoria: [],
  outrasMovimentacoes: [],
  comparativo: { disponivel: false, motivo: 'periodo_anterior_sem_cobertura', periodoAnterior: { ano: 2026, mes: 2 } },
  competenciaItauIndeterminada: false,
  coberturaItauFatura: { estado: 'sem-fatura-no-mes' },
  competenciaC6Indeterminada: false,
  insights: []
}

function configurar(resumo: FinanceiroMensalIpc) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    financeiro: {
      mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: [{ ano: 2026, mes: 3 }], c6MesesIndeterminados: false }),
      resumoMensal: vi.fn().mockResolvedValue(resumo)
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('Financeiro — mês em conflito continua acessível', () => {
  it('mostra o mês e os valores com o aviso explícito; comparativo indisponível pelo motivo de conflito; nunca "sem movimentações"', async () => {
    configurar({
      ...BASE,
      vigenciaSantander: V({ estado: 'em-conflito', extratos: 2, emConflito: 2, totaisIncluemDocumentosNaoVigentes: true }),
      comparativo: { disponivel: false, motivo: 'vigencia_em_conflito' }
    })
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-vigencia')).toHaveAttribute('data-estado', 'em-conflito'))
    expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Março de 2026')
    expect(screen.getByTestId('financeiro-resumo')).toBeInTheDocument()
    expect(screen.getByTestId('financeiro-entradas')).toHaveTextContent('R$ 1.200,00')
    expect(screen.queryByTestId('financeiro-sem-cobertura')).not.toBeInTheDocument()
    expect(screen.getByTestId('financeiro-comparativo-indisponivel')).toHaveTextContent('em conflito')
    expect(screen.queryByTestId('financeiro-insights')).not.toBeInTheDocument()
  })

  it('sem conflito: nenhum aviso de vigência', async () => {
    configurar(BASE)
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-resumo')).toBeInTheDocument())
    expect(screen.queryByTestId('financeiro-vigencia')).not.toBeInTheDocument()
  })
})
