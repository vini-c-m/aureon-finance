// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Financeiro } from './Financeiro'
import type { FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { DESPESAS_SEM_PROVA } from './despesas-fixture'

/**
 * Fase 2 — "seletor mensal + Financeiro mensal". Esta tela nunca calcula
 * direção/fluxo financeiro sozinha — todo número vem pronto de
 * `window.aureon.financeiro.resumoMensal` (contrato canônico no backend,
 * `app/domain/fluxo-financeiro.ts`). Os testes aqui cobrem navegação de
 * mês, estados honestos de ausência de cobertura e drill-down — nunca
 * recomputam regra financeira para "conferir" o resultado.
 */

const VIGENCIA_SEM_EXTRATO = {
  estado: 'sem-extrato-santander',
  extratos: 0,
  vigentes: 0,
  naoVigentes: 0,
  emConflito: 0,
  naoAvaliados: 0,
  decisoesForaDaVigencia: 0,
  correcoesNaoReconhecidas: 0,
  filtroAtivo: false,
  totaisSantanderIndeterminados: false,
  totaisIncluemDocumentosNaoVigentes: false
} as const

const RESUMO_MARCO: FinanceiroMensalIpc = {
  periodo: { ano: 2026, mes: 3 },
  temCobertura: true,
  movimentacoesNosTotais: 5,
  receitasIdentificadas: { grupos: [], totalParcial: null, gruposComValor: 0, gruposIndisponiveis: 0, tiposNaoContemplados: [] },
  despesasIdentificadas: DESPESAS_SEM_PROVA,
  integridadePromocao: { estado: 'completa' },
  vigenciaSantander: VIGENCIA_SEM_EXTRATO,
  fluxo: {
    entradasQuantidade: 2,
    entradasValor: '1200.00',
    saidasQuantidade: 3,
    saidasValor: '450.00',
    resultadoValor: '750.00',
    ambiguosQuantidade: 1,
    ambiguosValor: '200.00',
    salarioIdentificado: { quantidade: 0, valor: '0.00', demaisEntradasQuantidade: 0, demaisEntradasValor: '0.00' }
  },
  despesasPorCategoria: [{ categoria: 'Transporte', quantidade: 2, valor: '300.00' }],
  outrasMovimentacoes: [{ tipoEconomico: 'PagamentoFatura', quantidade: 1, valor: '150.00' }],
  comparativo: {
    disponivel: true,
    periodoAnterior: { ano: 2026, mes: 2 },
    entradasDeltaValor: '0.00',
    saidasDeltaValor: '-50.00',
    resultadoDeltaValor: '50.00'
  },
  competenciaItauIndeterminada: false,
  coberturaItauFatura: { estado: 'sem-fatura-no-mes' },
  competenciaC6Indeterminada: false,
  insights: [
    { tipo: 'resultadoMes', valor: '750.00' },
    { tipo: 'categoriaMaiorValor', categoria: 'Transporte', valor: '300.00' }
  ]
}

/** O mesmo resumo como mês COMPLETO (fontes verificadas, nada em revisão). */
const ABRIL_COMPLETO: FinanceiroMensalIpc = { ...RESUMO_MARCO, fontesDoMes: { noMes: ['Conta sintética'], naBase: ['Conta sintética'], ausentesNoMes: [] }, fluxo: { ...RESUMO_MARCO.fluxo, ambiguosQuantidade: 0, ambiguosValor: '0.00' } }

const RESUMO_SEM_COBERTURA: FinanceiroMensalIpc = {
  periodo: { ano: 2026, mes: 5 },
  temCobertura: false,
  movimentacoesNosTotais: 0,
  receitasIdentificadas: { grupos: [], totalParcial: null, gruposComValor: 0, gruposIndisponiveis: 0, tiposNaoContemplados: [] },
  despesasIdentificadas: DESPESAS_SEM_PROVA,
  integridadePromocao: { estado: 'completa' },
  vigenciaSantander: VIGENCIA_SEM_EXTRATO,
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

const MESES_DISPONIVEIS: PeriodoIpc[] = [
  { ano: 2026, mes: 2 },
  { ano: 2026, mes: 3 },
  { ano: 2026, mes: 4 }
]

function configurarAureon(
  meses: PeriodoIpc[],
  resumoPorPeriodo: (periodo: PeriodoIpc) => Promise<FinanceiroMensalIpc>,
  c6MesesIndeterminados = false
) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    financeiro: {
      mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: meses, c6MesesIndeterminados }),
      // Resposta sintética obedece à identidade mensal do contrato real.
      resumoMensal: vi.fn().mockImplementation(async (p: PeriodoIpc) => ({ ...await resumoPorPeriodo(p), periodo: p })),
      comprasSemCompetencia: vi.fn().mockResolvedValue(0)
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('Financeiro — leitura do mês selecionado', () => {
  it('Enquanto faltar a leitura que decide o mês de abertura, nada é mostrado como escolhido (nunca um mês provisório que depois muda)', async () => {
    let resolverMarco!: (r: FinanceiroMensalIpc) => void
    // abril tem movimento ambíguo (não é completo): a decisão depende da leitura de março
    configurarAureon([{ ano: 2026, mes: 3 }, { ano: 2026, mes: 4 }], (p) => p.mes === 4 ? Promise.resolve(RESUMO_MARCO) : new Promise((r) => { resolverMarco = r }))
    render(<Financeiro onNavigate={vi.fn()} />)
    await vi.waitFor(() => expect(resolverMarco).toBeTypeOf('function'))
    await new Promise((r) => setTimeout(r, 1800)) // passou do antigo orçamento de 1,5 s
    expect(screen.queryByTestId('financeiro-resumo')).not.toBeInTheDocument()
    resolverMarco(ABRIL_COMPLETO)
    await screen.findByTestId('financeiro-resumo')
    expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Março de 2026')
  })

  it('não mostra números de outro mês enquanto a leitura selecionada está pendente', async () => {
    const user = userEvent.setup()
    let resolverMarco!: (r: FinanceiroMensalIpc) => void
    // abril é um mês COMPLETO (fontes verificadas, sem movimento ambíguo): a abertura o escolhe sem precisar da leitura de março, que fica pendente.
    configurarAureon([{ ano: 2026, mes: 3 }, { ano: 2026, mes: 4 }], (p) => p.mes === 4 ? Promise.resolve(ABRIL_COMPLETO) : new Promise((r) => { resolverMarco = r }))
    render(<Financeiro onNavigate={vi.fn()} />)
    await screen.findByTestId('financeiro-resumo')
    await user.click(screen.getByTestId('financeiro-mes-anterior'))
    expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Março de 2026')
    expect(screen.queryByTestId('financeiro-resumo')).not.toBeInTheDocument()
    expect(screen.getByTestId('financeiro-carregando-mes')).toBeInTheDocument()
    resolverMarco(RESUMO_MARCO)
    await screen.findByTestId('financeiro-resumo')
    expect(screen.getByTestId('financeiro-entradas')).toHaveTextContent('R$ 1.200,00')
  })
})

describe('Financeiro — estado vazio (nenhum mês com movimentações organizadas)', () => {
  it('nunca mostra seletor nem cards quando não há mês disponível', async () => {
    configurarAureon([], async () => RESUMO_SEM_COBERTURA)
    render(<Financeiro onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('financeiro-vazio')).toBeInTheDocument())
    expect(screen.queryByTestId('financeiro-seletor-mes')).not.toBeInTheDocument()
  })
})

describe('Financeiro — falha ao ler a decisão C6 ao montar o seletor de meses: nunca "nenhum mês" confirmado', () => {
  it('lista de meses VAZIA por falha C6: aviso explícito, nunca "Nenhum mês com movimentações organizadas ainda"', async () => {
    configurarAureon([], async () => RESUMO_SEM_COBERTURA, true)
    render(<Financeiro onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('financeiro-meses-c6-indeterminados')).toBeInTheDocument())
    expect(screen.getByTestId('financeiro-meses-c6-indeterminados')).toHaveTextContent('Não foi possível ler a escolha de mês da fatura C6')
    expect(screen.getByTestId('financeiro-vazio').textContent).not.toContain('Nenhum mês com movimentações organizadas ainda')
  })

  it('lista de meses VAZIA sem falha C6: continua "Nenhum mês com movimentações organizadas ainda" (comportamento anterior preservado)', async () => {
    configurarAureon([], async () => RESUMO_SEM_COBERTURA, false)
    render(<Financeiro onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('financeiro-vazio')).toBeInTheDocument())
    expect(screen.queryByTestId('financeiro-meses-c6-indeterminados')).not.toBeInTheDocument()
    expect(screen.getByText('Nenhum mês com movimentações organizadas ainda.')).toBeInTheDocument()
  })

  it('há meses disponíveis (outra instituição) COM falha C6 ao montar a lista: seletor funciona normalmente, com aviso GLOBAL de que pode haver mês C6 ausente', async () => {
    configurarAureon(MESES_DISPONIVEIS, async () => RESUMO_MARCO, true)
    render(<Financeiro onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('financeiro-resumo')).toBeInTheDocument())
    expect(screen.getByTestId('financeiro-meses-c6-indeterminados')).toHaveTextContent('Pode haver mês com fatura C6 que não aparece nele')
    expect(screen.getByTestId('financeiro-seletor-mes')).toBeInTheDocument()
  })
})

describe('Financeiro — Salário identificado (subtotal parcial)', () => {
  it('mostra o subtotal parcial e "Demais entradas observadas", sem alterar Entradas', async () => {
    configurarAureon(MESES_DISPONIVEIS, async () => ({
      ...RESUMO_MARCO,
      fluxo: { ...RESUMO_MARCO.fluxo, salarioIdentificado: { quantidade: 2, valor: '6500.00', demaisEntradasQuantidade: 1, demaisEntradasValor: '100.00' } }
    }))
    render(<Financeiro onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('financeiro-salario')).toBeInTheDocument())
    expect(screen.getByTestId('financeiro-salario-valor')).toHaveTextContent('R$ 6.500,00')
    expect(screen.getByTestId('financeiro-salario-demais')).toHaveTextContent('Demais entradas observadas: R$ 100,00')
    expect(screen.getByTestId('financeiro-salario')).toHaveTextContent('Subtotal parcial')
    expect(screen.getByTestId('financeiro-entradas')).toHaveTextContent('R$ 1.200,00')
  })

  it('sem crédito classificado como Salário: declara ausência de identificação, nunca R$ 0,00 nem "sem salário"', async () => {
    configurarAureon(MESES_DISPONIVEIS, async () => RESUMO_MARCO)
    render(<Financeiro onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('financeiro-salario-ausente')).toBeInTheDocument())
    expect(screen.getByTestId('financeiro-salario-ausente')).toHaveTextContent('Isso não significa que não houve salário')
    expect(screen.queryByTestId('financeiro-salario-valor')).not.toBeInTheDocument()
  })
})

describe('Financeiro — mês com cobertura: Entradas/Saídas/Resultado pelo contrato canônico', () => {
  it('mostra o mês mais recente por padrão e os números exatamente como o backend devolveu', async () => {
    configurarAureon(MESES_DISPONIVEIS, async (p) => (p.mes === 4 ? { ...RESUMO_MARCO, periodo: p } : RESUMO_MARCO))
    render(<Financeiro onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('financeiro-resumo')).toBeInTheDocument())
    expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Abril de 2026')
    expect(screen.getByTestId('financeiro-entradas')).toHaveTextContent('R$ 1.200,00')
    expect(screen.getByTestId('financeiro-saidas')).toHaveTextContent('R$ 450,00')
    expect(screen.getByTestId('financeiro-resultado')).toHaveTextContent('R$ 750,00')
  })

  it('nunca oculta a existência de movimentações ambíguas, mas nunca as soma a Entradas/Saídas', async () => {
    configurarAureon(MESES_DISPONIVEIS, async () => RESUMO_MARCO)
    render(<Financeiro onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('financeiro-ambiguos')).toBeInTheDocument())
    expect(screen.getByTestId('financeiro-ambiguos')).toHaveTextContent('1 movimentação')
    expect(screen.getByTestId('financeiro-ambiguos')).toHaveTextContent('R$ 200,00')
    // Ambíguo (R$200,00) nunca é somado ao card de Entradas — continua exatamente R$1.200,00, o valor bruto devolvido pelo backend.
    expect(screen.getByTestId('financeiro-entradas')).toHaveTextContent('R$ 1.200,00')
  })

  it('exibe o comparativo com o mês anterior quando disponível, com sinal — nunca rotula "bom"/"ruim"', async () => {
    configurarAureon(MESES_DISPONIVEIS, async () => RESUMO_MARCO)
    render(<Financeiro onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('financeiro-comparativo')).toBeInTheDocument())
    expect(screen.getByTestId('financeiro-comparativo')).toHaveTextContent('- R$ 50,00')
    expect(screen.getByTestId('financeiro-comparativo')).not.toHaveTextContent('ruim')
    expect(screen.getByTestId('financeiro-comparativo')).not.toHaveTextContent('bom')
  })

  it('o módulo "Insights do mês" foi removido por redundância: a mesma informação está nos módulos próprios (Resultado, categoria)', async () => {
    configurarAureon(MESES_DISPONIVEIS, async () => RESUMO_MARCO)
    render(<Financeiro onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('financeiro-resumo')).toBeInTheDocument())
    expect(screen.queryByTestId('financeiro-insights')).not.toBeInTheDocument()
    // antes repetido em "Resultado do mês: R$ 750,00." e "Sua maior categoria de despesa é Transporte"
    expect(screen.getByTestId('financeiro-resultado')).toHaveTextContent('R$ 750,00')
    expect(screen.getByTestId('financeiro-categoria-Transporte')).toHaveTextContent('Transporte')
  })
})

describe('Financeiro — ausência de cobertura ≠ zero', () => {
  it('mês sem movimentações organizadas mostra estado honesto, nunca cards zerados', async () => {
    configurarAureon(MESES_DISPONIVEIS, async () => RESUMO_SEM_COBERTURA)
    render(<Financeiro onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('financeiro-sem-cobertura')).toBeInTheDocument())
    expect(screen.queryByTestId('financeiro-resumo')).not.toBeInTheDocument()
    expect(screen.queryByTestId('financeiro-entradas')).not.toBeInTheDocument()
  })

  it('comparativo indisponível explica o motivo, nunca omite silenciosamente', async () => {
    const semAnterior: FinanceiroMensalIpc = {
      ...RESUMO_MARCO,
      comparativo: { disponivel: false, motivo: 'periodo_anterior_sem_cobertura', periodoAnterior: { ano: 2026, mes: 2 } }
    }
    configurarAureon(MESES_DISPONIVEIS, async () => semAnterior)
    render(<Financeiro onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('financeiro-comparativo-indisponivel')).toBeInTheDocument())
    expect(screen.getByTestId('financeiro-comparativo-indisponivel')).toHaveTextContent('Fevereiro de 2026')
  })
})

describe('Financeiro — seletor de mês (dezembro ↔ janeiro, limites de navegação, sem mistura de estado)', () => {
  it('desabilita "próximo" no mês mais recente disponível e "anterior" no mais antigo', async () => {
    configurarAureon(MESES_DISPONIVEIS, async (p) => ({ ...RESUMO_MARCO, periodo: p }))
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Abril de 2026'))

    expect(screen.getByTestId('financeiro-mes-seguinte')).toBeDisabled()
    expect(screen.getByTestId('financeiro-mes-anterior')).not.toBeDisabled()
  })

  it('navega dezembro → janeiro trocando de ano corretamente', async () => {
    const user = userEvent.setup()
    const meses: PeriodoIpc[] = [
      { ano: 2025, mes: 12 },
      { ano: 2026, mes: 1 }
    ]
    configurarAureon(meses, async (p) => ({ ...RESUMO_MARCO, periodo: p, comparativo: { disponivel: false, motivo: 'periodo_anterior_sem_cobertura', periodoAnterior: { ano: p.mes === 1 ? p.ano - 1 : p.ano, mes: p.mes === 1 ? 12 : p.mes - 1 } } }))
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Janeiro de 2026'))

    await user.click(screen.getByTestId('financeiro-mes-anterior'))

    await waitFor(() => expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Dezembro de 2025'))
    expect(screen.getByTestId('financeiro-mes-anterior')).toBeDisabled()
  })

  it('troca rápida de período nunca mistura dados — o resultado final reflete o ÚLTIMO mês pedido, mesmo com respostas fora de ordem', async () => {
    const user = userEvent.setup()
    // Fevereiro resolve DEPOIS de abril (resposta fora de ordem) — a tela nunca pode "voltar" a
    // mostrar fevereiro só porque a promessa dele terminou por último.
    const resumoPorMes: Record<number, () => Promise<FinanceiroMensalIpc>> = {
      2: () => new Promise((resolve) => setTimeout(() => resolve({ ...RESUMO_MARCO, periodo: { ano: 2026, mes: 2 } }), 40)),
      3: () => Promise.resolve({ ...RESUMO_MARCO, periodo: { ano: 2026, mes: 3 } }),
      4: () => Promise.resolve({ ...RESUMO_MARCO, periodo: { ano: 2026, mes: 4 } })
    }
    configurarAureon(MESES_DISPONIVEIS, (p) => resumoPorMes[p.mes]!())
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Abril de 2026'))

    await user.click(screen.getByTestId('financeiro-mes-anterior')) // -> Março (resolve rápido)
    await user.click(screen.getByTestId('financeiro-mes-anterior')) // -> Fevereiro (resolve devagar)

    await waitFor(() => expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Fevereiro de 2026'))
    // Espera o suficiente para qualquer resposta atrasada de março/abril chegar — nunca deve sobrescrever.
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Fevereiro de 2026')
  })
})

describe('Financeiro — Ocultar valores: nenhum valor monetário no DOM', () => {
  it('com valores ocultos o mês, o gráfico de fluxo e as categorias não expõem número (texto, aria-label, title); visível, tudo volta', async () => {
    try { localStorage.setItem('aureon:ocultarValores', 'true') } catch { /* sem storage */ }
    try {
      configurarAureon(MESES_DISPONIVEIS, async (p) => ({ ...RESUMO_MARCO, periodo: p }))
      const { container } = render(<Financeiro onNavigate={vi.fn()} />)
      await waitFor(() => expect(screen.getByTestId('financeiro-categoria-Transporte')).toBeInTheDocument())
      const html = container.innerHTML
      for (const v of ['1.200,00', '750,00', '300,00', '1200.00', '750.00', '300.00']) expect(html, `valor ${v} vazou`).not.toContain(v)
      expect(screen.getByTestId('financeiro-categoria-Transporte')).toHaveAccessibleName(/Transporte/)
      expect(screen.getByTestId('financeiro-categoria-Transporte').getAttribute('aria-label')).not.toMatch(/R\$/)
    } finally {
      try { localStorage.removeItem('aureon:ocultarValores') } catch { /* sem storage */ }
    }
  })
})

describe('Financeiro — nomes completos das categorias (P1)', () => {
  it('a legenda de "Despesas por categoria" traz o NOME completo, o percentual e o valor — nunca só a inicial', async () => {
    configurarAureon(MESES_DISPONIVEIS, async (p) => ({
      ...RESUMO_MARCO,
      periodo: p,
      despesasPorCategoria: [
        { categoria: 'Alimentação', quantidade: 3, valor: '185.50' },
        { categoria: 'Despesas Diversas', quantidade: 1, valor: '39.90' }
      ]
    }))
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-categoria-Alimentação')).toBeInTheDocument())

    for (const nome of ['Alimentação', 'Despesas Diversas']) {
      const linha = screen.getByTestId(`financeiro-categoria-${nome}`)
      expect(linha.querySelector('.donut__nome')?.textContent).toBe(nome)
      expect(linha.querySelector('.donut__pct')?.textContent).toMatch(/^\d+,\d%$/)
      expect(linha.querySelector('.donut__valor')?.textContent).toMatch(/R\$/)
    }
  })
})

describe('Financeiro — drill-down preserva o mês selecionado', () => {
  it('clicar numa categoria navega para Movimentações levando o mesmo período selecionado', async () => {
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    configurarAureon(MESES_DISPONIVEIS, async (p) => ({ ...RESUMO_MARCO, periodo: p }))
    render(<Financeiro onNavigate={onNavigate} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-categoria-Transporte')).toBeInTheDocument())

    await user.click(screen.getByTestId('financeiro-categoria-Transporte'))

    expect(onNavigate).toHaveBeenCalledWith('movimentacoes', { periodo: { ano: 2026, mes: 4 }, categoria: 'Transporte' })
  })

  it('"Ver movimentações do mês" navega com o período, sem categoria', async () => {
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    configurarAureon(MESES_DISPONIVEIS, async (p) => ({ ...RESUMO_MARCO, periodo: p }))
    render(<Financeiro onNavigate={onNavigate} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-ver-movimentacoes')).toBeInTheDocument())

    await user.click(screen.getByTestId('financeiro-ver-movimentacoes'))

    expect(onNavigate).toHaveBeenCalledWith('movimentacoes', { periodo: { ano: 2026, mes: 4 } })
  })
})

describe('Financeiro — integridade da promoção (aviso de valores parciais)', () => {
  const INCOMPLETA = { estado: 'incompleta', itensProntosNaoPromovidos: 126, abrangencia: 'global' } as const

  it('completa: nenhum aviso; comparativo normal (o módulo de insights não existe mais)', async () => {
    configurarAureon(MESES_DISPONIVEIS, async () => RESUMO_MARCO)
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-resumo')).toBeInTheDocument())
    expect(screen.queryByTestId('financeiro-integridade')).not.toBeInTheDocument()
    expect(screen.getByTestId('financeiro-comparativo')).toBeInTheDocument()
    expect(screen.queryByTestId('financeiro-insights')).not.toBeInTheDocument()
  })

  it('incompleta: aviso explícito de valores parciais (Entradas, Saídas, Resultado, Salário), sinal global, sem comparativo nem insights', async () => {
    configurarAureon(MESES_DISPONIVEIS, async () => ({
      ...RESUMO_MARCO,
      integridadePromocao: INCOMPLETA,
      comparativo: { disponivel: false, motivo: 'promocao_incompleta' },
      insights: []
    }))
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-integridade')).toBeInTheDocument())
    const aviso = screen.getByTestId('financeiro-integridade')
    expect(aviso).toHaveAttribute('data-estado', 'incompleta')
    expect(aviso).toHaveTextContent('126 itens já extraídos aguardam processamento e ainda não entram nos totais')
    for (const termo of ['Entradas', 'Saídas', 'Resultado', 'Salário identificado', 'valores parciais', 'todos os períodos exibidos']) {
      expect(aviso).toHaveTextContent(termo)
    }
    expect(screen.getByTestId('financeiro-comparativo-indisponivel')).toHaveTextContent('Indisponível enquanto o processamento estiver pendente')
    expect(screen.queryByTestId('financeiro-insights')).not.toBeInTheDocument()
  })

  it('incompleta sem cobertura: o aviso aparece mesmo assim ("sem movimentações" pode ser só processamento pendente)', async () => {
    configurarAureon(MESES_DISPONIVEIS, async () => ({ ...RESUMO_SEM_COBERTURA, integridadePromocao: INCOMPLETA }))
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-integridade')).toBeInTheDocument())
    expect(screen.getByTestId('financeiro-sem-cobertura')).toBeInTheDocument()
  })

  it('1 item: singular; indeterminada: nunca tratada como completa', async () => {
    configurarAureon(MESES_DISPONIVEIS, async () => ({ ...RESUMO_MARCO, integridadePromocao: { estado: 'incompleta', itensProntosNaoPromovidos: 1, abrangencia: 'global' } }))
    const { unmount } = render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-integridade')).toHaveTextContent('1 item já extraído aguarda processamento e ainda não entra nos totais'))
    unmount()

    configurarAureon(MESES_DISPONIVEIS, async () => ({ ...RESUMO_MARCO, integridadePromocao: { estado: 'indeterminada' } }))
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-integridade')).toHaveAttribute('data-estado', 'indeterminada'))
    expect(screen.getByTestId('financeiro-integridade')).toHaveTextContent('Não foi possível verificar')
  })
})

describe('Financeiro — estrutura: mês → fluxo mensal → categorias → identificadas → cadastro manual', () => {
  const PARCIAL: FinanceiroMensalIpc = {
    ...RESUMO_MARCO,
    vigenciaSantander: { ...VIGENCIA_SEM_EXTRATO, estado: 'em-conflito', extratos: 2, emConflito: 2 }
  }
  const INDETERMINADO: FinanceiroMensalIpc = {
    ...RESUMO_MARCO,
    movimentacoesNosTotais: 0,
    vigenciaSantander: { ...VIGENCIA_SEM_EXTRATO, estado: 'em-conflito', extratos: 2, emConflito: 2, totaisSantanderIndeterminados: true },
    comparativo: { disponivel: false, motivo: 'vigencia_nao_confirmada' }
  }

  it('T5: comparação com extrato Santander sem versão definida aparece, declarada parcial (nunca como completa)', async () => {
    configurarAureon(MESES_DISPONIVEIS, async () => ({ ...RESUMO_MARCO, comparativo: { disponivel: true, periodoAnterior: { ano: 2026, mes: 2 }, entradasDeltaValor: '0.00', saidasDeltaValor: '-10.00', resultadoDeltaValor: '10.00', parcial: { motivos: ['vigencia-santander-nao-confirmada'] } } }))
    render(<Financeiro onNavigate={vi.fn()} />)
    await screen.findByTestId('financeiro-resumo')
    expect(screen.getByTestId('financeiro-comparativo-parcial')).toHaveTextContent('Parcial')
    expect(screen.queryByTestId('financeiro-comparativo-indisponivel')).toBeNull()
  })

  it('ordem dos módulos responde às perguntas: mês e valores, evolução, para onde foi, somas parciais, cadastro manual', async () => {
    configurarAureon(MESES_DISPONIVEIS, async () => RESUMO_MARCO)
    render(<Financeiro onNavigate={vi.fn()} />)
    await screen.findByTestId('financeiro-resumo')
    await screen.findByTestId('financeiro-categoria-Transporte')
    const ordem = ['financeiro-modulo-mes', 'financeiro-despesas-categoria', 'financeiro-serie-mensal', 'financeiro-identificadas', 'receitas-manuais']
    const nos = ordem.map((id) => screen.getByTestId(id))
    for (let i = 1; i < nos.length; i++) expect(nos[i - 1]!.compareDocumentPosition(nos[i]!) & Node.DOCUMENT_POSITION_FOLLOWING, `${ordem[i - 1]} antes de ${ordem[i]}`).toBeTruthy()
    // o mês, as Entradas/Saídas e a variação vivem no MESMO módulo (não "um card por número")
    const modulo = screen.getByTestId('financeiro-modulo-mes')
    for (const id of ['financeiro-mes-atual', 'financeiro-entradas', 'financeiro-saidas', 'financeiro-resultado', 'financeiro-comparativo']) expect(modulo).toContainElement(screen.getByTestId(id))
  })

  it('o fluxo mensal é um gráfico de barras agrupadas; tabela mês a mês fica recolhida; clicar num mês muda o mês analisado', async () => {
    const user = userEvent.setup()
    configurarAureon(MESES_DISPONIVEIS, async () => RESUMO_MARCO)
    render(<Financeiro onNavigate={vi.fn()} />)
    await screen.findByTestId('financeiro-resumo')
    await waitFor(() => expect(document.querySelectorAll('.gf__barra').length).toBe(6))
    expect(screen.getByTestId('financeiro-serie-tabela')).not.toHaveAttribute('open')
    await user.click(screen.getByTestId('financeiro-grafico-mes-2026-03'))
    expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Março de 2026')
  })

  it('mês Parcial: estado e MOTIVOS explícitos, valores presentes mas nunca apresentados como confirmados', async () => {
    configurarAureon(MESES_DISPONIVEIS, async () => PARCIAL)
    render(<Financeiro onNavigate={vi.fn()} />)
    await screen.findByTestId('financeiro-resumo')
    expect(screen.getByTestId('financeiro-estado-mes')).toHaveTextContent('Parcial — não é valor confirmado')
    expect(screen.getByTestId('financeiro-estado-motivos')).toHaveTextContent('extratos Santander em conflito')
    expect(screen.getByTestId('financeiro-entradas')).toHaveTextContent('R$ 1.200,00')
    // as barras do mês parcial são hachuradas, nunca cheias
    await waitFor(() => expect(document.querySelectorAll('.gf__barra').length).toBe(6))
    expect([...document.querySelectorAll('.gf__barra')].every((b) => b.getAttribute('fill')!.startsWith('url('))).toBe(true)
  })

  it('mês Indeterminado: nenhum valor, nenhuma barra, "não é zero"; mês Sem cobertura idem — ausência nunca vira zero', async () => {
    configurarAureon(MESES_DISPONIVEIS, async (p) => (p.mes === 4 ? INDETERMINADO : { ...RESUMO_SEM_COBERTURA, periodo: p }))
    render(<Financeiro onNavigate={vi.fn()} />)
    await screen.findByTestId('financeiro-totais-indeterminados')
    expect(screen.getByTestId('financeiro-estado-mes')).toHaveTextContent('Indeterminado — não é zero')
    expect(screen.queryByTestId('financeiro-resumo')).not.toBeInTheDocument()
    expect(screen.queryByTestId('financeiro-entradas')).not.toBeInTheDocument()
    await waitFor(() => expect(document.querySelectorAll('.gf__vazio-linha').length).toBe(3))
    expect(document.querySelectorAll('.gf__barra')).toHaveLength(0)
    expect(screen.getByTestId('financeiro-grafico-mes-2026-04')).toHaveAccessibleName(/Indeterminado — não é zero/)
    expect(screen.getByTestId('financeiro-grafico-mes-2026-02')).toHaveAccessibleName(/Sem cobertura — não é zero/)
    expect(screen.queryByTestId('financeiro-insights')).not.toBeInTheDocument()
  })

  it('cada categoria do donut leva às movimentações do mês; percentual = parte do total categorizado exibido', async () => {
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    configurarAureon(MESES_DISPONIVEIS, async () => ({ ...RESUMO_MARCO, despesasPorCategoria: [{ categoria: 'Moradia', quantidade: 2, valor: '300.00' }, { categoria: 'Lazer', quantidade: 1, valor: '100.00' }] }))
    render(<Financeiro onNavigate={onNavigate} />)
    await screen.findByTestId('financeiro-categoria-Moradia')
    expect(screen.getByTestId('financeiro-categoria-Moradia')).toHaveTextContent('75,0%')
    expect(screen.getByTestId('financeiro-categoria-Lazer')).toHaveTextContent('25,0%')
    expect(screen.getByTestId('financeiro-categoria-Moradia')).toHaveTextContent('2 movs.')
    await user.click(screen.getByTestId('financeiro-categoria-Lazer'))
    expect(onNavigate).toHaveBeenCalledWith('movimentacoes', { periodo: { ano: 2026, mes: 4 }, categoria: 'Lazer' })
  })

  it('cadastro manual preservado: segue no fim da tela, com a ação "Nova receita manual" disponível', async () => {
    configurarAureon(MESES_DISPONIVEIS, async () => RESUMO_MARCO)
    render(<Financeiro onNavigate={vi.fn()} />)
    await screen.findByTestId('financeiro-resumo')
    expect(screen.getByTestId('receitas-manuais')).toBeInTheDocument()
    expect(screen.getByTestId('receitas-manuais-nova')).toBeInTheDocument()
  })
})

describe('Financeiro — semântica de Entradas/Saídas/Resultado e fluxo bancário bruto (F03, Pacote 3)', () => {
  const COM_BRUTO: FinanceiroMensalIpc = {
    ...RESUMO_MARCO,
    fluxo: { ...RESUMO_MARCO.fluxo, brutoExtrato: { creditosQuantidade: 10, creditosValor: '5000.00', debitosQuantidade: 7, debitosValor: '4100.00' } },
    outrasMovimentacoes: [{ tipoEconomico: 'ResgateInvestimento', quantidade: 2, valor: '3000.00' }]
  }

  it('declara que o Resultado é fluxo de caixa observado — não receita, despesa nem lucro — e que terceiros entram sem prova de natureza', async () => {
    configurarAureon([{ ano: 2026, mes: 3 }], async () => COM_BRUTO)
    render(<Financeiro onNavigate={vi.fn()} />)
    const nota = await screen.findByTestId('financeiro-semantica-fluxo')
    expect(nota).toHaveTextContent(/transferências entre suas contas, pagamentos de fatura e movimentações de investimento/i)
    expect(nota).toHaveTextContent(/sem prova de que sejam receita ou despesa/i)
    expect(nota).toHaveTextContent(/fluxo de caixa observado, não é lucro nem resultado econômico/i)
  })

  it('o fluxo bancário BRUTO continua consultável: créditos e débitos dos extratos antes das exclusões, com a explicação do que inclui', async () => {
    const user = userEvent.setup()
    configurarAureon([{ ano: 2026, mes: 3 }], async () => COM_BRUTO)
    render(<Financeiro onNavigate={vi.fn()} />)
    const bruto = await screen.findByTestId('financeiro-fluxo-bruto')
    await user.click(bruto.querySelector('summary')!)
    expect(bruto).toHaveTextContent('R$ 5.000,00')
    expect(bruto).toHaveTextContent('10 movimentações')
    expect(bruto).toHaveTextContent('R$ 4.100,00')
    expect(bruto).toHaveTextContent('7 movimentações')
    expect(bruto).toHaveTextContent(/transferências entre suas contas, pagamentos de\s*fatura e resgates, que não são receita nem despesa/i)
  })

  it('resgate de investimento aparece em Outras movimentações (fora de Entradas/Saídas/Resultado), nunca como receita', async () => {
    configurarAureon([{ ano: 2026, mes: 3 }], async () => COM_BRUTO)
    render(<Financeiro onNavigate={vi.fn()} />)
    const item = await screen.findByTestId('financeiro-outra-movimentacao-ResgateInvestimento')
    expect(item).toHaveTextContent('R$ 3.000,00')
    expect(screen.getByTestId('financeiro-entradas')).toHaveTextContent('R$ 1.200,00') // inalterado: o resgate não entra nas Entradas
  })

  it('aporte em investimento aparece separado das despesas, com nota de que não é consumo nem aumenta o patrimônio', async () => {
    const comAporte = {
      ...COM_BRUTO,
      outrasMovimentacoes: [...COM_BRUTO.outrasMovimentacoes, { tipoEconomico: 'AporteInvestimento', quantidade: 2, valor: '1500.00' }]
    }
    configurarAureon([{ ano: 2026, mes: 3 }], async () => comAporte as typeof COM_BRUTO)
    render(<Financeiro onNavigate={vi.fn()} />)
    const item = await screen.findByTestId('financeiro-outra-movimentacao-AporteInvestimento')
    expect(item).toHaveTextContent('Aporte em investimento')
    expect(item).toHaveTextContent('R$ 1.500,00')
    expect(screen.getByTestId('financeiro-nota-aporte')).toHaveTextContent(/não são despesa de consumo/i)
    expect(screen.getByTestId('financeiro-nota-aporte')).toHaveTextContent(/posições comprovadas/i)
    expect(screen.getByTestId('financeiro-saidas')).toHaveTextContent('R$ 450,00') // as Saídas não carregam o aporte
  })

  it('sem o campo bruto (leitor antigo do DTO) a tela continua íntegra e não inventa o bloco', async () => {
    configurarAureon([{ ano: 2026, mes: 3 }], async () => RESUMO_MARCO)
    render(<Financeiro onNavigate={vi.fn()} />)
    await screen.findByTestId('financeiro-resumo')
    expect(screen.queryByTestId('financeiro-fluxo-bruto')).not.toBeInTheDocument()
  })
})

describe('Financeiro — PIX/TED sem finalidade identificada (indicadores separados)', () => {
  it('mostra entradas e saídas sem finalidade à parte, sem tirá-las dos totais de entradas e saídas', async () => {
    configurarAureon([{ ano: 2026, mes: 3 }], async () => ({ ...RESUMO_MARCO, entradasSemFinalidade: { quantidade: 2, valor: '375.00' }, saidasSemFinalidade: { quantidade: 5, valor: '620.00' } }))
    render(<Financeiro onNavigate={vi.fn()} />)
    await screen.findByTestId('financeiro-resumo')
    expect(screen.getByTestId('financeiro-entradas')).toHaveTextContent('R$ 1.200,00')
    expect(screen.getByTestId('financeiro-saidas')).toHaveTextContent('R$ 450,00')
    expect(screen.getByTestId('financeiro-entradas-sem-finalidade')).toHaveTextContent('Entradas sem finalidade identificada')
    expect(screen.getByTestId('financeiro-entradas-sem-finalidade')).toHaveTextContent('R$ 375,00')
    expect(screen.getByTestId('financeiro-entradas-sem-finalidade')).toHaveTextContent('2 PIX/TED, já incluídos nas entradas')
    expect(screen.getByTestId('financeiro-saidas-sem-finalidade')).toHaveTextContent('Saídas sem finalidade identificada')
    expect(screen.getByTestId('financeiro-saidas-sem-finalidade')).toHaveTextContent('R$ 620,00')
  })

  it('sem PIX/TED sem finalidade no mês, os indicadores nem aparecem', async () => {
    configurarAureon([{ ano: 2026, mes: 3 }], async () => ({ ...RESUMO_MARCO, entradasSemFinalidade: { quantidade: 0, valor: '0.00' }, saidasSemFinalidade: { quantidade: 0, valor: '0.00' } }))
    render(<Financeiro onNavigate={vi.fn()} />)
    await screen.findByTestId('financeiro-resumo')
    expect(screen.queryByTestId('financeiro-entradas-sem-finalidade')).not.toBeInTheDocument()
    expect(screen.queryByTestId('financeiro-saidas-sem-finalidade')).not.toBeInTheDocument()
  })
})
