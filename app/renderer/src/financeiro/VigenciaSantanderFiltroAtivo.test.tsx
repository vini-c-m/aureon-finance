// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { Financeiro } from './Financeiro'
import { VigenciaSantander, VigenciaSantanderHome, VigenciaSantanderMovimentacoes } from './VigenciaSantander'
import { Home } from '../home/Home'
import { Movimentacoes } from '../movimentacoes/Movimentacoes'
import type { FinanceiroMensalIpc, ResumoHome, VigenciaSantanderHomeIpc, VigenciaSantanderMesIpc } from '../../../application/ipc-contract'
import { DESPESAS_SEM_PROVA } from './despesas-fixture'

/**
 * Regime com o FILTRO por vigência ATIVO: o renderer só reage ao DTO (`filtroAtivo`, `estado`,
 * `totaisSantanderIndeterminados`, `movimentacoesNosTotais`). Mês sem vigente nunca aparece como zero nem como
 * "sem movimentações"; valores parciais são declarados; nenhuma regra financeira é inferida de texto.
 */
const V = (p: Partial<VigenciaSantanderHomeIpc> & Pick<VigenciaSantanderHomeIpc, 'estado'>): VigenciaSantanderHomeIpc => ({
  extratos: 0,
  vigentes: 0,
  naoVigentes: 0,
  emConflito: 0,
  naoAvaliados: 0,
  decisoesForaDaVigencia: 0,
  correcoesNaoReconhecidas: 0,
  filtroAtivo: true,
  totaisIncluemDocumentosNaoVigentes: false,
  totaisSantanderIndeterminados: false,
  totaisNaoConfirmados: false,
  ...p
})
const M = (p: Partial<VigenciaSantanderMesIpc> & Pick<VigenciaSantanderMesIpc, 'estado'>): VigenciaSantanderMesIpc => V(p)

describe('VigenciaSantander (mês) com filtro ativo', () => {
  it('conflito: Santander FORA dos totais, valores não confirmados e "não é zero" — nunca o texto do filtro desligado', () => {
    render(<VigenciaSantander vigencia={M({ estado: 'em-conflito', extratos: 2, emConflito: 2, totaisSantanderIndeterminados: true })} testId="v" />)
    const aviso = screen.getByTestId('v')
    expect(aviso).toHaveAttribute('data-estado', 'em-conflito')
    expect(aviso).toHaveTextContent('FORA dos totais')
    expect(aviso).toHaveTextContent('NÃO são valores confirmados')
    expect(aviso).toHaveTextContent('isto não é zero')
    expect(aviso).not.toHaveTextContent('ainda não está ativo')
  })

  it('não avaliado / sem escopo: fora dos totais e não confirmado', () => {
    render(<VigenciaSantander vigencia={M({ estado: 'nao-avaliada', extratos: 1, naoAvaliados: 1, totaisSantanderIndeterminados: true })} testId="v" />)
    expect(screen.getByTestId('v')).toHaveTextContent('ficam FORA dos totais')
    expect(screen.getByTestId('v')).toHaveTextContent('isto não é zero')
  })

  it('leitura indeterminada: nunca como definida', () => {
    render(<VigenciaSantander vigencia={M({ estado: 'indeterminada', totaisSantanderIndeterminados: true })} testId="v" />)
    expect(screen.getByTestId('v')).toHaveAttribute('data-estado', 'indeterminada')
    expect(screen.getByTestId('v')).toHaveTextContent('não confirmados')
  })

  it('definida: extrato único não mostra nada; extrato além do vigente é informativo (só o vigente entra) e sem alarme', () => {
    const a = render(<VigenciaSantander vigencia={M({ estado: 'definida', extratos: 1, vigentes: 1 })} testId="a" />)
    expect(a.container).toBeEmptyDOMElement()
    const b = render(<VigenciaSantander vigencia={M({ estado: 'definida', extratos: 2, vigentes: 1, naoVigentes: 1 })} testId="b" />)
    expect(b.getByTestId('b')).toHaveTextContent('Só o extrato em uso entra nos totais')
    expect(b.getByTestId('b')).not.toHaveTextContent('ainda não está ativo')
    expect(b.getByTestId('b')).not.toHaveTextContent('NÃO são valores confirmados')
  })

  it('correção do usuário em extrato que não vale, ainda não reconhecida: dita, com o caminho (Pendências)', () => {
    render(<VigenciaSantander vigencia={M({ estado: 'definida', extratos: 2, vigentes: 1, naoVigentes: 1, decisoesForaDaVigencia: 1, correcoesNaoReconhecidas: 1 })} testId="v" />)
    expect(screen.getByTestId('v')).toHaveTextContent('ainda não foi reconhecida')
    expect(screen.getByTestId('v')).toHaveTextContent('Pendências')
  })
})

describe('VigenciaSantanderHome com filtro ativo', () => {
  it('conflito: totais parciais (Santander fora), não zero; e o motivo de filtro desligado não aparece', () => {
    render(<VigenciaSantanderHome vigencia={V({ estado: 'em-conflito', extratos: 2, emConflito: 2, totaisSantanderIndeterminados: true, totaisNaoConfirmados: true })} testId="v" />)
    const aviso = screen.getByTestId('v')
    expect(aviso).toHaveTextContent('Totais da Home não confirmados')
    expect(aviso).toHaveTextContent('2 extratos Santander estão em conflito de versão')
    expect(aviso).toHaveTextContent('só extratos em uso entram nos totais')
    expect(aviso).toHaveTextContent('parciais, não zero')
    expect(aviso).not.toHaveTextContent('ainda não está ativo')
  })

  it('correção não reconhecida é o motivo quando o resto está definido', () => {
    render(<VigenciaSantanderHome vigencia={V({ estado: 'definida', extratos: 2, vigentes: 1, naoVigentes: 1, correcoesNaoReconhecidas: 2, totaisNaoConfirmados: true })} testId="v" />)
    expect(screen.getByTestId('v')).toHaveTextContent('2 correções suas em extrato que não vale ainda não foram reconhecidas')
  })

  it('totais confirmados: nada é renderizado', () => {
    const r = render(<VigenciaSantanderHome vigencia={V({ estado: 'definida', extratos: 2, vigentes: 1, naoVigentes: 1 })} testId="v" />)
    expect(r.container).toBeEmptyDOMElement()
  })
})

describe('VigenciaSantanderMovimentacoes', () => {
  it('filtro ativo e mês sem vigente: declara que as movimentações Santander estão fora da lista e que isso não significa que não houve', () => {
    render(<VigenciaSantanderMovimentacoes vigencia={V({ estado: 'em-conflito', extratos: 2, emConflito: 2, totaisSantanderIndeterminados: true, totaisNaoConfirmados: true })} testId="v" />)
    expect(screen.getByTestId('v')).toHaveTextContent('Movimentações do Santander fora da lista')
    expect(screen.getByTestId('v')).toHaveTextContent('2 extratos em conflito de versão')
    expect(screen.getByTestId('v')).toHaveTextContent('Isto não significa que não houve movimentações')
  })

  it('sem bloqueio, ou com o filtro desligado: nada; leitura indeterminada: aviso próprio', () => {
    const a = render(<VigenciaSantanderMovimentacoes vigencia={V({ estado: 'definida', extratos: 1, vigentes: 1 })} testId="a" />)
    expect(a.container).toBeEmptyDOMElement()
    const b = render(<VigenciaSantanderMovimentacoes vigencia={V({ estado: 'em-conflito', emConflito: 2, filtroAtivo: false, totaisNaoConfirmados: true })} testId="b" />)
    expect(b.container).toBeEmptyDOMElement()
    const c = render(<VigenciaSantanderMovimentacoes vigencia={V({ estado: 'indeterminada', filtroAtivo: false, totaisNaoConfirmados: true })} testId="c" />)
    expect(c.getByTestId('c')).toHaveAttribute('data-estado', 'indeterminada')
  })
})

const FIN: FinanceiroMensalIpc = {
  periodo: { ano: 2026, mes: 3 },
  temCobertura: true,
  movimentacoesNosTotais: 5,
  receitasIdentificadas: { grupos: [], totalParcial: null, gruposComValor: 0, gruposIndisponiveis: 0, tiposNaoContemplados: [] },
  despesasIdentificadas: DESPESAS_SEM_PROVA,
  integridadePromocao: { estado: 'completa' },
  vigenciaSantander: M({ estado: 'definida', extratos: 1, vigentes: 1 }),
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

function configurarFinanceiro(resumo: FinanceiroMensalIpc) {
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

describe('Financeiro com filtro ativo — mês sem vigente', () => {
  it('só o Santander no mês: o mês segue acessível, mas Entradas/Saídas/Resultado/Salário ficam INDETERMINADOS — nenhum R$ 0,00 e nenhum "sem movimentações"', async () => {
    configurarFinanceiro({
      ...FIN,
      movimentacoesNosTotais: 0,
      receitasIdentificadas: { grupos: [], totalParcial: null, gruposComValor: 0, gruposIndisponiveis: 0, tiposNaoContemplados: [] },
      despesasIdentificadas: DESPESAS_SEM_PROVA,
      fluxo: { ...FIN.fluxo, entradasQuantidade: 0, entradasValor: '0.00', saidasQuantidade: 0, saidasValor: '0.00', resultadoValor: '0.00' },
      vigenciaSantander: M({ estado: 'em-conflito', extratos: 2, emConflito: 2, totaisSantanderIndeterminados: true }),
      comparativo: { disponivel: false, motivo: 'vigencia_em_conflito' }
    })
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-totais-indeterminados')).toBeInTheDocument())
    expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Março de 2026')
    expect(screen.getByTestId('financeiro-totais-indeterminados')).toHaveTextContent('estão indeterminados')
    expect(screen.getByTestId('financeiro-totais-indeterminados')).toHaveTextContent('Isso não significa valores iguais a zero')
    expect(screen.getByTestId('financeiro-vigencia')).toHaveAttribute('data-estado', 'em-conflito')
    expect(screen.queryByTestId('financeiro-resumo')).not.toBeInTheDocument()
    expect(screen.queryByTestId('financeiro-entradas')).not.toBeInTheDocument()
    expect(screen.queryByTestId('financeiro-sem-cobertura')).not.toBeInTheDocument()
    expect(screen.queryByTestId('financeiro-insights')).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain('R$ 0,00')
  })

  it('outra instituição no mês: valores PARCIAIS declarados (sem o Santander), comparativo pelo motivo de vigência não confirmada', async () => {
    configurarFinanceiro({
      ...FIN,
      vigenciaSantander: M({ estado: 'nao-avaliada', extratos: 1, naoAvaliados: 1, totaisSantanderIndeterminados: true }),
      comparativo: { disponivel: false, motivo: 'vigencia_nao_confirmada' }
    })
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-resumo')).toBeInTheDocument())
    expect(screen.getByTestId('financeiro-totais-parciais')).toHaveTextContent('não incluem o Santander deste mês')
    expect(screen.getByTestId('financeiro-entradas')).toHaveTextContent('R$ 1.200,00')
    expect(screen.getByTestId('financeiro-comparativo-indisponivel')).toHaveTextContent('versão em uso dos extratos Santander')
    expect(screen.queryByTestId('financeiro-totais-indeterminados')).not.toBeInTheDocument()
  })

  it('vigência definida: números normais, sem parcial nem indeterminado', async () => {
    configurarFinanceiro(FIN)
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-resumo')).toBeInTheDocument())
    expect(screen.queryByTestId('financeiro-totais-parciais')).not.toBeInTheDocument()
    expect(screen.queryByTestId('financeiro-totais-indeterminados')).not.toBeInTheDocument()
    expect(screen.queryByTestId('financeiro-vigencia')).not.toBeInTheDocument()
  })
})

const HOME: ResumoHome = {
  documentosProcessados: 2,
  movimentacoesConfirmadas: 0,
  entradasObservadas: 0,
  entradasValor: '0.00',
  salarioIdentificado: { quantidade: 0, valor: '0.00', demaisEntradasQuantidade: 0, demaisEntradasValor: '0.00' },
  saidasObservadas: 0,
  saidasValor: '0.00',
  movimentacoesComFinalidade: 0,
  movimentacoesSemFinalidade: 0,
  distribuicaoCategorias: [],
  distribuicaoOutrasMovimentacoes: [],
  competenciaC6Indeterminada: false,
  itauIndeterminado: false,
  insights: [],
  posicoesConfirmadas: 0,
  receitasConfirmadas: 0,
  pendencias: 0,
  integridadePromocao: { estado: 'completa' },
  vigenciaSantander: V({ estado: 'em-conflito', extratos: 2, emConflito: 2, totaisSantanderIndeterminados: true, totaisNaoConfirmados: true }),
  periodo: null,
  pagamentosCartaoSemVinculoComprovado: { quantidade: 0, total: null }
}

describe('Home com filtro ativo', () => {
  it('só Santander em conflito: NÃO é "Ainda não há dados" — declara valores indeterminados e mantém o aviso de totais não confirmados', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = {
      home: { resumo: vi.fn().mockResolvedValue(HOME) },
      patrimonio: { listarPosicoes: vi.fn().mockResolvedValue([]) },
      movimentacoes: { listar: vi.fn().mockResolvedValue([]) }
    }
    render(<Home onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('home-totais-indeterminados')).toBeInTheDocument())
    expect(screen.getByTestId('home-totais-indeterminados')).toHaveTextContent('Isso não significa valores iguais a zero')
    expect(screen.queryByTestId('home-vazio')).not.toBeInTheDocument()
    expect(screen.getByTestId('home-vigencia')).toHaveTextContent('Totais da Home não confirmados')
    expect(screen.queryByTestId('home-insights')).not.toBeInTheDocument()
  })
})

describe('Movimentações com filtro ativo', () => {
  it('lista vazia por bloqueio de vigência: nunca "Nenhuma movimentação organizada ainda"; expõe o bloqueio', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = {
      financeiro: { mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: [], c6MesesIndeterminados: false }), comprasSemCompetencia: vi.fn().mockResolvedValue(0) }, // meses do recorte: sem a leitura a tela mostra o erro, de propósito
      movimentacoes: {
        listar: vi.fn().mockResolvedValue([]),
        vigenciaSantander: vi.fn().mockResolvedValue(V({ estado: 'em-conflito', extratos: 2, emConflito: 2, totaisSantanderIndeterminados: true, totaisNaoConfirmados: true }))
      },
      home: { resumo: vi.fn().mockResolvedValue(HOME) }
    }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-vigencia')).toBeInTheDocument())
    expect(screen.getByTestId('movimentacoes-vazio')).toHaveTextContent('ocultas até a versão em uso ser definida')
    expect(screen.getByTestId('movimentacoes-vazio')).not.toHaveTextContent('Nenhuma movimentação organizada ainda')
  })

  it('sem bloqueio e sem movimentações: o texto de vazio original', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = {
      financeiro: { mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: [], c6MesesIndeterminados: false }), comprasSemCompetencia: vi.fn().mockResolvedValue(0) }, // meses do recorte: sem a leitura a tela mostra o erro, de propósito
      movimentacoes: { listar: vi.fn().mockResolvedValue([]), vigenciaSantander: vi.fn().mockResolvedValue(V({ estado: 'sem-extrato-santander' })) },
      home: { resumo: vi.fn().mockResolvedValue(HOME) }
    }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-vazio')).toHaveTextContent('Nenhuma movimentação organizada ainda'))
    expect(screen.queryByTestId('movimentacoes-vigencia')).not.toBeInTheDocument()
  })

  it('leitura do estado de vigência que falha nunca some em silêncio: aviso de não verificado', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = {
      financeiro: { mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: [], c6MesesIndeterminados: false }), comprasSemCompetencia: vi.fn().mockResolvedValue(0) }, // meses do recorte: sem a leitura a tela mostra o erro, de propósito
      movimentacoes: { listar: vi.fn().mockResolvedValue([]), vigenciaSantander: vi.fn().mockRejectedValue(new Error('falha')) },
      home: { resumo: vi.fn().mockResolvedValue(HOME) }
    }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-vigencia')).toHaveAttribute('data-estado', 'indeterminada'))
  })
})
