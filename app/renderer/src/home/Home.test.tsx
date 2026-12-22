// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor , fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Home } from './Home'
import { BotaoPrivacidade } from '../privacidade'
import { CHAVE_PANORAMA } from '../painel/preferenciasPanorama'
import type { CategoriaResumoCarteiraIpc, FonteResumoCarteiraIpc, PeriodoIpc, ResumoCarteiraMensalIpc, ResumoHome } from '../../../application/ipc-contract'

/**
 * Home adaptativa (ajuste pré-demo #4): "0 movimentações"/"R$ 0,00 de
 * patrimônio" quando um domínio inteiro nunca foi documentado NÃO é um fato
 * financeiro (ausência ≠ zero) — a Home só mostra cards/resumo de um domínio
 * quando ele tem evidência real confirmada.
 */

const VIGENCIA_HOME_OK = {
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
  totaisIncluemDocumentosNaoVigentes: false,
  totaisNaoConfirmados: false
} as const

const RESUMO_BASE: ResumoHome = {
  documentosProcessados: 1,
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
  vigenciaSantander: VIGENCIA_HOME_OK,
  periodo: null,
  pagamentosCartaoSemVinculoComprovado: { quantidade: 0, total: null }
}

const PERIODO_TESTE: PeriodoIpc = { ano: 2026, mes: 4 }

function fonteVazia(origem: FonteResumoCarteiraIpc['origem']): FonteResumoCarteiraIpc {
  return {
    origem,
    temCobertura: false,
    totalDentroDaFonte: null,
    quantidadePosicoes: 0,
    quantidadeSemClassificacao: 0,
    ambiguidadeTemporal: false,
    composicaoPorCategoria: [],
    composicaoPorAtivo: []
  }
}

/** Fonte "Ativos" com cobertura — única fonte de onde `patrimonioTotal` pode vir. */
function fonteAtivosComCobertura(totalCentavos: number, quantidadePosicoes: number, composicaoPorCategoria: CategoriaResumoCarteiraIpc[]): FonteResumoCarteiraIpc {
  return {
    origem: 'Ativos',
    temCobertura: true,
    totalDentroDaFonte: (totalCentavos / 100).toFixed(2),
    quantidadePosicoes,
    quantidadeSemClassificacao: 0,
    ambiguidadeTemporal: false,
    composicaoPorCategoria,
    composicaoPorAtivo: []
  }
}

/** Monta um `ResumoCarteiraMensalIpc` consolidado com "Ativos" cobrindo o total — mesma forma que o backend real produz. */
function resumoCarteiraComAtivos(totalCentavos: number, quantidadePosicoes: number, composicaoPorCategoria: CategoriaResumoCarteiraIpc[] = []): ResumoCarteiraMensalIpc {
  return {
    periodo: PERIODO_TESTE,
    visao: { tipo: 'consolidado' },
    fontes: [fonteVazia('BTG'), fonteVazia('XP'), fonteAtivosComCobertura(totalCentavos, quantidadePosicoes, composicaoPorCategoria)],
    patrimonioTotal: { disponivel: true, total: (totalCentavos / 100).toFixed(2), baseadoEm: 'Ativos', competenciaMensal: false }
  }
}

/** Base patrimonial aprovada (mesma que Patrimônio usa) — `null` = nenhum mês disponível (patrimônio indisponível). */
interface FontesDecisao {
  itens?: number
  santander?: unknown
  itau?: unknown
  c6?: unknown
}

/** As quatro fontes de decisão (mesmos contratos de Pendências). Padrão: todas lidas e sem pendência. */
function fontesDeDecisao(resumo: ResumoHome, f: FontesDecisao = {}) {
  const ok = (v: unknown, padrao: unknown) => (v === undefined ? vi.fn().mockResolvedValue(padrao) : vi.fn().mockImplementation(async () => (v instanceof Error ? Promise.reject(v) : v)))
  return {
    pendencias: { resumo: vi.fn().mockResolvedValue({ prontas: 0, necessitaDecisao: f.itens ?? resumo.pendencias, grupos: [], itensProntos: [] }) },
    vigenciaSantander: { pendencias: ok(f.santander, { estado: 'ok', grupos: [], filtroAtivo: false, santanderIndeterminado: false }) },
    faturasItau: { pendencias: ok(f.itau, { estado: 'ok', grupos: [], semResolucao: [], correspondenciasOcr: [], filtroAtivo: false, itauIndeterminado: false }) },
    faturaC6: { pendencias: ok(f.c6, { estado: 'ok', pendentes: [], decisoesAtivas: [] }) }
  }
}

function configurarAureon(resumo: ResumoHome, resumoCarteira: ResumoCarteiraMensalIpc | null = null, fontes: FontesDecisao = {}, extra: Record<string, unknown> = {}) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    ...fontesDeDecisao(resumo, fontes),
    ...extra,
    home: { resumo: vi.fn().mockResolvedValue(resumo) },
    patrimonio: {
      documentosComCompetenciaPendente: vi.fn().mockResolvedValue([]),
      mesesDisponiveis: vi.fn().mockResolvedValue(resumoCarteira ? [PERIODO_TESTE] : []),
      resumoCarteiraMensal: vi.fn().mockResolvedValue(resumoCarteira)
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('Home — personalização só dos complementos', () => {
  it('oculta os quatro sem remontar patrimônio, cobertura ou decisões; padrão restaura', async () => {
    const user = userEvent.setup()
    localStorage.removeItem(CHAVE_PANORAMA)
    configurarAureon({ ...RESUMO_BASE, posicoesConfirmadas: 1 }, resumoCarteiraComAtivos(10000, 1))
    render(<Home onNavigate={vi.fn()} />)
    await screen.findByTestId('personalizar-panorama')
    const hero = screen.getByTestId('home-hero-patrimonio'), cobertura = screen.getByTestId('home-cobertura'), decisoes = screen.getByTestId('home-decisoes')
    try {
      await user.click(screen.getByTestId('personalizar-panorama'))
      for (const c of screen.getAllByRole('checkbox')) await user.click(c)
      await user.click(screen.getByText('Aplicar alterações'))
      expect(document.querySelectorAll('.panorama-card[hidden]')).toHaveLength(4)
      expect(screen.getByTestId('home-hero-patrimonio')).toBe(hero)
      expect(screen.getByTestId('home-cobertura')).toBe(cobertura)
      expect(screen.getByTestId('home-decisoes')).toBe(decisoes)
      expect(hero).toBeVisible(); expect(cobertura.querySelector('summary')).toBeVisible(); expect(decisoes).toBeVisible()
      expect(window.aureon.home.resumo).toHaveBeenCalledTimes(1)
      await user.click(screen.getByTestId('personalizar-panorama')); await user.click(screen.getByText('Restaurar padrão')); await user.click(screen.getByText('Aplicar alterações'))
      expect(document.querySelectorAll('.panorama-card[hidden]')).toHaveLength(0)
      expect(screen.getByTestId('home-hero-patrimonio')).toBe(hero)
    } finally { localStorage.removeItem(CHAVE_PANORAMA) }
  })
  it('preferência com todos ocultos não converte erro de leitura em vazio; recuperação conserva a escolha', async () => {
    localStorage.setItem(CHAVE_PANORAMA, '["retrospectiva","calendario","fluxo-dinheiro","tendencias"]')
    configurarAureon({ ...RESUMO_BASE, posicoesConfirmadas: 1 }, resumoCarteiraComAtivos(10000, 1))
    vi.mocked(window.aureon.home.resumo).mockRejectedValueOnce(new Error('AUREON_LEITURA_INDISPONIVEL'))
    const user = userEvent.setup()
    render(<Home onNavigate={vi.fn()} />)
    try {
      expect(await screen.findByTestId('home-erro')).toHaveTextContent('Não foi possível carregar')
      expect(screen.queryByTestId('home-vazio')).toBeNull()
      await user.click(screen.getByText('Tentar novamente'))
      await screen.findByTestId('personalizar-panorama')
      expect(document.querySelectorAll('.panorama-card[hidden]')).toHaveLength(4)
      expect(screen.getByTestId('home-hero-patrimonio')).toBeVisible()
    } finally { localStorage.removeItem(CHAVE_PANORAMA) }
  })
})

describe('Home adaptativa — só Despesas disponível', () => {
  it('mostra cards e resumo de Despesas, nunca card/resumo de Patrimônio', async () => {
    configurarAureon({ ...RESUMO_BASE, movimentacoesConfirmadas: 7, entradasObservadas: 2, saidasObservadas: 5, saidasValor: '-100.00' })
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-decisoes')).toBeInTheDocument())
    expect(screen.getByTestId('home-manchete')).toHaveTextContent('Visão das suas despesas.')
    expect(screen.getByTestId('home-fluxo')).toBeInTheDocument()
    expect(screen.queryByTestId('home-hero-patrimonio')).not.toBeInTheDocument()
    expect(screen.queryByTestId('home-composicao')).not.toBeInTheDocument()
    expect(screen.queryByText('Patrimônio identificado')).not.toBeInTheDocument()
  })
})

describe('Home adaptativa — só Patrimônio disponível', () => {
  it('mostra card e resumo de Patrimônio, nunca card/resumo de Despesas', async () => {
    configurarAureon({ ...RESUMO_BASE, posicoesConfirmadas: 3, receitasConfirmadas: 1 }, resumoCarteiraComAtivos(10000, 1))
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-decisoes')).toBeInTheDocument())
    expect(screen.getByTestId('home-manchete')).toHaveTextContent('Visão do seu patrimônio.')
    expect(screen.getByTestId('home-hero-patrimonio')).toBeInTheDocument()
    expect(screen.queryByTestId('home-fluxo')).not.toBeInTheDocument()
    expect(screen.queryByText('Entradas observadas')).not.toBeInTheDocument()
    expect(screen.queryByText('Saídas observadas')).not.toBeInTheDocument()
  })
})

describe('Home — conteúdo retirado: Salário identificado, Transferências próprias, nota de pagamentos de cartão e Insights', () => {
  it('nunca aparecem na Home, mesmo com os dados existentes no resumo (continuam nas telas próprias)', async () => {
    configurarAureon({
      ...RESUMO_BASE,
      movimentacoesConfirmadas: 7,
      entradasObservadas: 3,
      saidasObservadas: 4,
      salarioIdentificado: { quantidade: 2, valor: '6500.00', demaisEntradasQuantidade: 1, demaisEntradasValor: '100.00' },
      distribuicaoOutrasMovimentacoes: [{ tipoEconomico: 'TransferenciaInterna', quantidade: 3, valor: '900.00' }],
      pagamentosCartaoSemVinculoComprovado: { quantidade: 2, total: '300.00' },
      insights: [{ tipo: 'entradasSaidas', entradas: 3, saidas: 4 }]
    })
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-decisoes')).toBeInTheDocument())
    for (const id of ['home-salario', 'home-transferencias-proprias', 'home-pagamento-cartao-sem-vinculo', 'home-insights']) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument()
    }
  })
})

describe('Home adaptativa — ambos disponíveis', () => {
  it('mostra visão consolidada com os dois cards e os dois resumos', async () => {
    configurarAureon(
      { ...RESUMO_BASE, movimentacoesConfirmadas: 7, entradasObservadas: 2, saidasObservadas: 5, posicoesConfirmadas: 3, receitasConfirmadas: 1 },
      resumoCarteiraComAtivos(10000, 1)
    )
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-decisoes')).toBeInTheDocument())
    expect(screen.getByTestId('home-manchete')).toHaveTextContent('Visão consolidada das suas finanças.')
    expect(screen.getByTestId('home-fluxo')).toBeInTheDocument()
    expect(screen.getByTestId('home-hero-patrimonio')).toBeInTheDocument()
  })
})

describe('Home — falha ao ler a decisão C6 (competência indeterminada): nunca "Ainda não há dados"', () => {
  it('C6 sozinho e indeterminado (nenhuma movimentação confirmada): mostra o aviso de totais indeterminados, nunca "Ainda não há dados"', async () => {
    configurarAureon({ ...RESUMO_BASE, competenciaC6Indeterminada: true })
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-totais-indeterminados')).toBeInTheDocument())
    expect(screen.getByTestId('home-totais-indeterminados')).toHaveTextContent('Não foi possível ler a escolha de mês da fatura C6')
    expect(screen.queryByTestId('home-vazio')).not.toBeInTheDocument()
  })

  it('C6 indeterminado COM outra fonte confirmada: mantém os valores seguros e mostra o aviso de totais parciais', async () => {
    configurarAureon({ ...RESUMO_BASE, competenciaC6Indeterminada: true, movimentacoesConfirmadas: 1, saidasObservadas: 1, saidasValor: '-30.00' })
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-decisoes')).toBeInTheDocument())
    expect(screen.getByTestId('home-competencia-c6-indeterminada')).toHaveTextContent('PARCIAIS')
    expect(screen.queryByTestId('home-totais-indeterminados')).not.toBeInTheDocument()
    expect(screen.queryByTestId('home-vazio')).not.toBeInTheDocument()
  })
})

describe('Home — falha na guarda de vigência Itaú (itauIndeterminado): nunca "Ainda não há dados"', () => {
  it('Itaú sozinho e indeterminado (nenhuma movimentação confirmada, ex.: única evidência é uma fatura Itaú cuja guarda falhou): mostra o aviso de totais indeterminados, nunca "Ainda não há dados"', async () => {
    configurarAureon({ ...RESUMO_BASE, itauIndeterminado: true })
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-totais-indeterminados')).toBeInTheDocument())
    expect(screen.getByTestId('home-totais-indeterminados')).toHaveTextContent('Não foi possível verificar a versão em uso das faturas Itaú')
    expect(screen.queryByTestId('home-vazio')).not.toBeInTheDocument()
  })

  it('sem falha C6 e sem nenhum dado: continua "Ainda não há dados" (comportamento anterior preservado)', async () => {
    configurarAureon(RESUMO_BASE)
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-vazio')).toBeInTheDocument())
    expect(screen.queryByTestId('home-totais-indeterminados')).not.toBeInTheDocument()
  })
})

describe('Home adaptativa — nenhum domínio confirmado ainda', () => {
  it('empty state, nunca inventa cards zerados', async () => {
    configurarAureon(RESUMO_BASE)
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-vazio')).toBeInTheDocument())
    expect(screen.queryByTestId('home-decisoes')).not.toBeInTheDocument()
  })

  it('pendência real sem nenhum domínio confirmado: mostra só o card de pendências, nunca resumos vazios', async () => {
    configurarAureon({ ...RESUMO_BASE, pendencias: 1 })
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-decisoes')).toBeInTheDocument())
    expect(screen.getByTestId('home-pendencias')).toHaveTextContent('1 decisão precisa de você')
    expect(screen.queryByTestId('home-fluxo')).not.toBeInTheDocument()
    expect(screen.queryByTestId('home-hero-patrimonio')).not.toBeInTheDocument()
    expect(screen.queryByTestId('home-composicao')).not.toBeInTheDocument()
  })
})

/**
 * Home V3 piloto — hero de
 * Patrimônio, "Transferências próprias" e "A classificar" reaproveitam dado
 * já existente em `ResumoHome`/`PosicaoIpc`, nunca uma métrica nova. "Sem
 * classe identificada" nunca desaparece da mini-composição. Pendências e "A
 * classificar" continuam dois cards/números distintos.
 */
describe('Home V3 piloto — hero, transferências próprias, A classificar, Sem classe identificada', () => {
  it('hero de Patrimônio identificado só aparece quando há patrimônio e mostra fonte+posições, sem associar o total a um mês — nunca um contador legado de "receitas" (Valores em Trânsito)', async () => {
    configurarAureon({ ...RESUMO_BASE, posicoesConfirmadas: 2, receitasConfirmadas: 1 }, resumoCarteiraComAtivos(15000, 2))
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-hero-patrimonio')).toBeInTheDocument())
    expect(screen.getByTestId('home-hero-patrimonio')).toHaveTextContent('Patrimônio identificado')
    expect(screen.getByTestId('home-hero-patrimonio')).toHaveTextContent('150,00')
    expect(screen.getByTestId('home-hero-patrimonio-legenda')).not.toHaveTextContent('Abril de 2026')
    expect(screen.getByTestId('home-hero-patrimonio')).not.toHaveTextContent(/mês declarado/i)
    expect(screen.getByTestId('home-hero-patrimonio-legenda')).toHaveTextContent('Ativos')
    expect(screen.getByTestId('home-hero-patrimonio-legenda')).toHaveTextContent('2 posições')
    expect(screen.getByTestId('home-hero-patrimonio')).not.toHaveTextContent(/receitas identificadas/i)
  })

  it('sem base patrimonial suficiente (nenhum mês disponível), o hero declara indisponibilidade — nunca um número', async () => {
    configurarAureon({ ...RESUMO_BASE, posicoesConfirmadas: 2, receitasConfirmadas: 1 }, null)
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-hero-patrimonio-indisponivel')).toBeInTheDocument())
    expect(screen.queryByTestId('home-hero-patrimonio-valor')).not.toBeInTheDocument() // nunca R$ 0,00 nem número
    expect(screen.getByTestId('home-hero-patrimonio-indisponivel')).toHaveTextContent(/indisponível/i)
  })

  it('Falha ao ler a base patrimonial nunca vira "Nenhuma posição com mês resolvido" — declara a falha, sem número', async () => {
    configurarAureon({ ...RESUMO_BASE, posicoesConfirmadas: 2, receitasConfirmadas: 1 }, null)
    const patr = (window as unknown as { aureon: { patrimonio: Record<string, unknown> } }).aureon.patrimonio
    patr.mesesDisponiveis = vi.fn().mockRejectedValue(new Error('AUREON_LEITURA_INDISPONIVEL'))
    render(<Home onNavigate={vi.fn()} />)

    const aviso = await screen.findByTestId('home-hero-patrimonio-indisponivel')
    expect(aviso).toHaveTextContent('Não foi possível carregar o patrimônio')
    expect(aviso).not.toHaveTextContent('Nenhuma posição com mês resolvido')
    expect(screen.queryByTestId('home-hero-patrimonio-valor')).not.toBeInTheDocument()
  })

  it('sem patrimônio, o hero não aparece', async () => {
    configurarAureon({ ...RESUMO_BASE, movimentacoesConfirmadas: 3, entradasObservadas: 1, saidasObservadas: 2 })
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-decisoes')).toBeInTheDocument())
    expect(screen.queryByTestId('home-hero-patrimonio')).not.toBeInTheDocument()
  })

  it('mini-composição de Patrimônio inclui "Sem classificação identificada" explicitamente — nunca some do denominador', async () => {
    configurarAureon(
      { ...RESUMO_BASE, posicoesConfirmadas: 2, receitasConfirmadas: 0 },
      resumoCarteiraComAtivos(10000, 2, [
        { categoria: 'Renda Variável', subcategoria: 'Ações', valor: '30.00', quantidade: 1, percentualDentroDaFonte: 30 },
        { categoria: null, subcategoria: null, valor: '70.00', quantidade: 1, percentualDentroDaFonte: 70 }
      ])
    )
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-composicao')).toBeInTheDocument())
    expect(screen.getByTestId('home-composicao')).toHaveTextContent('Sem classificação identificada')
  })

  it('"A classificar" mostra o número real, separado do card de Pendências', async () => {
    configurarAureon({
      ...RESUMO_BASE,
      movimentacoesConfirmadas: 20,
      entradasObservadas: 5,
      saidasObservadas: 15,
      movimentacoesComFinalidade: 8,
      movimentacoesSemFinalidade: 12,
      pendencias: 1,
      insights: [{ tipo: 'semFinalidade', quantidade: 12 }]
    })
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-a-classificar')).toBeInTheDocument())
    expect(screen.getByTestId('home-a-classificar')).toHaveTextContent('12 movimentações aguardam classificação')
    expect(screen.getByTestId('home-a-classificar')).not.toHaveTextContent('precisa')
    // "A classificar" nunca entra na contagem de decisões: 1 item, não 13.
    expect(screen.getByTestId('home-pendencias')).toHaveTextContent('1 decisão precisa de você')
  })

  it('sem movimentações a classificar, o card não aparece', async () => {
    configurarAureon({
      ...RESUMO_BASE,
      movimentacoesConfirmadas: 5,
      entradasObservadas: 2,
      saidasObservadas: 3,
      movimentacoesComFinalidade: 5,
      movimentacoesSemFinalidade: 0
    })
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-decisoes')).toBeInTheDocument())
    expect(screen.queryByTestId('home-a-classificar')).not.toBeInTheDocument()
  })

  it('o bloco de Insights deixou de existir na Home; "A classificar" segue como linha própria', async () => {
    configurarAureon({
      ...RESUMO_BASE,
      movimentacoesConfirmadas: 20,
      entradasObservadas: 5,
      saidasObservadas: 15,
      movimentacoesSemFinalidade: 12,
      insights: [
        { tipo: 'entradasSaidas', entradas: 5, saidas: 15 },
        { tipo: 'semFinalidade', quantidade: 12 }
      ]
    })
    render(<Home onNavigate={vi.fn()} />)

    await waitFor(() => expect(screen.getByTestId('home-a-classificar')).toBeInTheDocument())
    expect(screen.queryByTestId('home-insights')).not.toBeInTheDocument()
    expect(screen.queryByTestId('home-insight-semFinalidade')).not.toBeInTheDocument()
  })
})

describe('Home — integridade da promoção (aviso de valores parciais)', () => {
  it('falha de escopo mantém chamada de atenção visível mesmo com os detalhes recolhidos', async () => {
    configurarAureon({ ...RESUMO_BASE, movimentacoesConfirmadas: 1 })
    Object.assign(window.aureon, { faturasEscopo: { resumo: async () => ({ estado: 'erro' }) } })
    render(<Home onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('home-cobertura').querySelector('summary')).toHaveTextContent('Cobertura exige atenção'))
    expect(screen.getByTestId('home-cobertura')).not.toHaveAttribute('open')
    expect(screen.getByTestId('home-escopo-faturas')).toHaveTextContent('Não foi possível verificar')
  })
  it('agrupa avisos com resumo crítico visível e disclosure acessível sem perder informações', async () => {
    configurarAureon({ ...RESUMO_BASE, movimentacoesConfirmadas: 2, competenciaC6Indeterminada: true,
      integridadePromocao: { estado: 'indeterminada' }, vigenciaSantander: { ...VIGENCIA_HOME_OK, estado: 'em-conflito', emConflito: 2, totaisNaoConfirmados: true } })
    render(<Home onNavigate={vi.fn()} />)
    const cobertura = await screen.findByTestId('home-cobertura')
    expect(cobertura.querySelector('summary')).toHaveTextContent('Totais parciais ou não confirmados')
    expect(cobertura).not.toHaveAttribute('open')
    const user = userEvent.setup()
    // jsdom não implementa a ativação nativa por teclado de summary; Electron cobre Enter.
    await user.click(cobertura.querySelector('summary')!)
    expect(cobertura).toHaveAttribute('open')
    expect(screen.getByTestId('home-integridade')).toBeVisible()
    expect(screen.getByTestId('home-vigencia')).toBeVisible()
    expect(screen.getByTestId('home-competencia-c6-indeterminada')).toBeVisible()
  })
  it('composição positiva não apaga posição negativa do total autorizado', async () => {
    configurarAureon({ ...RESUMO_BASE, posicoesConfirmadas: 2 }, resumoCarteiraComAtivos(3186463, 2, [
      { categoria: 'Positivo sintético', subcategoria: null, valor: '32029.47', quantidade: 1, percentualDentroDaFonte: 100 },
      { categoria: 'Negativo sintético', subcategoria: null, valor: '-165.00', quantidade: 1, percentualDentroDaFonte: -1 }
    ]))
    render(<Home onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('home-hero-patrimonio')).toHaveTextContent('R$ 31.864,63')
    // A classe negativa permanece na legenda e no total; só não vira fatia proporcional.
    expect(screen.getByTestId('home-composicao-negativos')).toHaveTextContent('permanecem no patrimônio identificado')
    expect(screen.getByTestId('home-composicao')).toHaveTextContent('Negativo sintético')
    expect(screen.getByTestId('home-composicao')).toHaveTextContent('fora do gráfico')
  })
  const BASE_COM_DESPESAS = { ...RESUMO_BASE, movimentacoesConfirmadas: 5, entradasObservadas: 1, saidasObservadas: 4 }

  it('completa: nenhum aviso', async () => {
    configurarAureon(BASE_COM_DESPESAS)
    render(<Home onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('home-decisoes')).toBeInTheDocument())
    expect(screen.queryByTestId('home-integridade')).not.toBeInTheDocument()
  })

  it('incompleta: aviso de valores parciais e global; nenhum insight exibido', async () => {
    configurarAureon({
      ...BASE_COM_DESPESAS,
      integridadePromocao: { estado: 'incompleta', itensProntosNaoPromovidos: 126, abrangencia: 'global' },
      insights: []
    })
    render(<Home onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('home-integridade')).toBeInTheDocument())
    const aviso = screen.getByTestId('home-integridade')
    expect(aviso).toHaveAttribute('data-estado', 'incompleta')
    for (const termo of ['126 itens', 'Entradas', 'Saídas', 'Resultado', 'Salário identificado', 'valores parciais', 'todos os períodos exibidos']) {
      expect(aviso).toHaveTextContent(termo)
    }
    expect(screen.queryByTestId('home-insights')).not.toBeInTheDocument()
  })

  it('incompleta com 0 movimentações confirmadas: o aviso aparece, não só "Ainda não há dados"', async () => {
    configurarAureon({ ...RESUMO_BASE, integridadePromocao: { estado: 'incompleta', itensProntosNaoPromovidos: 131, abrangencia: 'global' } })
    render(<Home onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('home-vazio')).toBeInTheDocument())
    expect(screen.getByTestId('home-integridade')).toHaveTextContent('131 itens')
  })

  it('indeterminada: aviso próprio, nunca tratada como completa', async () => {
    configurarAureon({ ...BASE_COM_DESPESAS, integridadePromocao: { estado: 'indeterminada' } })
    render(<Home onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('home-integridade')).toHaveAttribute('data-estado', 'indeterminada'))
  })

  it('itens que exigem decisão humana seguem no fluxo próprio de Pendências (aviso de integridade não os substitui)', async () => {
    configurarAureon({ ...BASE_COM_DESPESAS, pendencias: 3 })
    render(<Home onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('home-pendencias')).toBeInTheDocument())
    expect(screen.queryByTestId('home-integridade')).not.toBeInTheDocument()
  })
})


/* ===================== Home V3-C.1: decisões, fluxo mensal, composição, privacidade ===================== */

const GRUPO_SANTANDER = {
  grupo: '2026-3-1',
  ano: 2026,
  mes: 3,
  estado: 'em-conflito',
  impressao: 'x',
  extratos: [],
  diasDivergentes: [],
  totalDiasDivergentes: 0,
  decisaoAtiva: null,
  decisaoInvalidadaPorNovoExtrato: false,
  correcoesNaoReconhecidas: 0
}
const GRUPO_ITAU = { grupo: 'i1', vencimento: '2026-04-10', estado: 'conteudo-distinto', impressao: 'y', documentos: [], decisaoAtiva: null, decisaoInvalidadaPorNovoDocumento: false, correcoesEmDocumentosNaoEscolhidos: null }
const C6_PENDENTE = { documentoFisicoId: 'h1', importadoEm: '2026-05-05T10:00:00Z', itens: 3, total: '100.00', nomeArquivoOriginal: null }

const COM_DESPESAS = { ...RESUMO_BASE, movimentacoesConfirmadas: 5, entradasObservadas: 1, saidasObservadas: 4, movimentacoesSemFinalidade: 3 }

describe('Home — decisões: contagem composta pelas quatro fontes, "Tudo certo" só com TODAS lidas e vazias', () => {
  it('sem decisão em nenhuma fonte: "Tudo certo — nenhuma decisão pendente."', async () => {
    configurarAureon(COM_DESPESAS)
    render(<Home onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('home-sem-pendencias')).toHaveTextContent('Tudo certo — nenhuma decisão pendente.')
  })

  it('decisão SÓ de vigência Santander (resumo.pendencias = 0): nunca "Tudo certo"', async () => {
    configurarAureon(COM_DESPESAS, null, { santander: { estado: 'ok', grupos: [GRUPO_SANTANDER], filtroAtivo: false, santanderIndeterminado: false } })
    render(<Home onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('home-pendencias')).toHaveTextContent('1 decisão precisa de você')
    expect(screen.getByTestId('home-decisao-santander')).toHaveTextContent('Santander')
    expect(screen.queryByTestId('home-sem-pendencias')).not.toBeInTheDocument()
  })

  it('Itaú e C6 contam; "decidido" não conta; o total soma as fontes lidas', async () => {
    configurarAureon(COM_DESPESAS, null, {
      itens: 1,
      santander: { estado: 'ok', grupos: [{ ...GRUPO_SANTANDER, estado: 'decidido' }], filtroAtivo: false, santanderIndeterminado: false },
      itau: { estado: 'ok', grupos: [GRUPO_ITAU], semResolucao: [], correspondenciasOcr: [], filtroAtivo: false, itauIndeterminado: false },
      c6: { estado: 'ok', pendentes: [C6_PENDENTE, { ...C6_PENDENTE, documentoFisicoId: 'h2' }], decisoesAtivas: [] }
    })
    render(<Home onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('home-pendencias')).toHaveTextContent('4 decisões precisam de você') // 1 item + 0 Santander + 1 Itaú + 2 C6
    expect(screen.queryByTestId('home-decisao-santander')).not.toBeInTheDocument()
    expect(screen.getByTestId('home-decisao-itau')).toBeInTheDocument()
    expect(screen.getByTestId('home-decisao-c6')).toBeInTheDocument()
    expect(screen.getByTestId('home-link-decisoes')).toHaveTextContent('4 decisões pendentes')
  })

  it('fonte de decisão ilegível: nunca "Tudo certo" — declara que não foi possível verificar', async () => {
    configurarAureon(COM_DESPESAS, null, { c6: new Error('falha') })
    render(<Home onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('home-decisoes-indeterminado')).toHaveTextContent('Não foi possível verificar todas as decisões')
    expect(screen.queryByTestId('home-sem-pendencias')).not.toBeInTheDocument()
  })

  it('fonte ilegível COM outra decisão conhecida: lista a conhecida e avisa que pode haver mais', async () => {
    configurarAureon(COM_DESPESAS, null, { itens: 2, itau: new Error('falha') })
    render(<Home onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('home-pendencias')).toHaveTextContent('2 decisões precisam de você')
    expect(screen.getByTestId('home-decisoes-incompleto')).toBeInTheDocument()
  })

  it('"A classificar" é separado e nunca soma na contagem de decisões', async () => {
    configurarAureon({ ...COM_DESPESAS, movimentacoesSemFinalidade: 12 })
    render(<Home onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('home-sem-pendencias')).toBeInTheDocument()
    expect(screen.getByTestId('home-a-classificar')).toHaveTextContent('12 movimentações aguardam classificação')
  })

  it('a ação de cada decisão leva ao domínio dela (Despesas ou Patrimônio) e é alcançável por teclado', async () => {
    const onNavigate = vi.fn()
    configurarAureon(COM_DESPESAS, null, { santander: { estado: 'ok', grupos: [GRUPO_SANTANDER], filtroAtivo: false, santanderIndeterminado: false } })
    render(<Home onNavigate={onNavigate} />)
    const acao = await screen.findByRole('button', { name: /Resolver em Despesas/ })
    acao.focus()
    await userEvent.keyboard('{Enter}')
    expect(onNavigate).toHaveBeenCalledWith('movimentacoes')
  })
})

type Mensal = import('../../../application/ipc-contract').FinanceiroMensalIpc
const MENSAL_BASE = {
  periodo: { ano: 2026, mes: 4 },
  temCobertura: true,
  movimentacoesNosTotais: 3,
  integridadePromocao: { estado: 'completa' },
  vigenciaSantander: { ...VIGENCIA_HOME_OK, estado: 'sem-extrato-santander' },
  competenciaC6Indeterminada: false,
  competenciaItauIndeterminada: false,
  fluxo: { entradasValor: '9100.00', saidasValor: '4310.58', resultadoValor: '4789.42', ambiguosQuantidade: 0 }
} as unknown as Mensal

function fluxoMock(porMes: Record<number, Partial<Mensal> | Error>) {
  const meses = Object.keys(porMes).map((m) => ({ ano: 2026, mes: Number(m) }))
  return {
    financeiro: {
      mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: meses, c6MesesIndeterminados: false }),
      resumoMensal: vi.fn().mockImplementation(async (p: { ano: number; mes: number }) => {
        const v = porMes[p.mes]
        if (v instanceof Error) throw v
        return { ...MENSAL_BASE, periodo: p, ...v }
      })
    }
  }
}

describe('Home — Fluxo financeiro: estados mensais reais, nunca valor parcial/indeterminado como confirmado', () => {
  it('lê pela fonte canônica resumoMensal (não soma movimentações no renderer) e mostra entradas e saídas do mês selecionado', async () => {
    const extra = fluxoMock({ 3: { fluxo: { entradasValor: '8200.00', saidasValor: '5720.54', resultadoValor: '2479.46', ambiguosQuantidade: 0 } as never }, 4: {} })
    configurarAureon(COM_DESPESAS, null, {}, extra)
    render(<Home onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('home-fluxo-entradas')).toHaveTextContent('R$ 9.100,00')
    expect(screen.getByTestId('home-fluxo-saidas')).toHaveTextContent('R$ 4.310,58')
    expect(extra.financeiro.resumoMensal).toHaveBeenCalledTimes(2)
    // trocar de mês por teclado
    const marco = screen.getByTestId('home-fluxo-mes-2026-03')
    marco.focus()
    await userEvent.keyboard('{Enter}')
    expect(screen.getByTestId('home-fluxo-entradas')).toHaveTextContent('R$ 8.200,00')
  })

  it('mês PARCIAL (Santander em conflito): marcado como parcial, valores nunca como confirmados; tooltip dá o motivo', async () => {
    const extra = fluxoMock({ 4: { vigenciaSantander: { ...VIGENCIA_HOME_OK, estado: 'em-conflito', emConflito: 2, extratos: 2, totaisIncluemDocumentosNaoVigentes: true } as never } })
    configurarAureon(COM_DESPESAS, null, {}, extra)
    render(<Home onNavigate={vi.fn()} />)
    const mes = await screen.findByTestId('home-fluxo-mes-2026-04')
    await waitFor(() => expect(mes).toHaveAttribute('data-estado', 'Parcial'))
    expect(mes).toHaveAccessibleName(/Parcial — não é valor confirmado/)
    expect(screen.getByTestId('home-fluxo-resumo')).toHaveTextContent('parcial')
    act(() => mes.focus())
    expect(await screen.findByText(/Parcial — não é valor confirmado: extratos Santander em conflito/)).toBeInTheDocument()
  })

  it('mês INDETERMINADO e SEM COBERTURA: nenhuma barra de valor, texto "não é zero"; leitura que falha: "indisponível"', async () => {
    const extra = fluxoMock({
      2: { temCobertura: false, movimentacoesNosTotais: 0 },
      3: { integridadePromocao: { estado: 'indeterminada' } as never },
      4: new Error('falha')
    })
    configurarAureon(COM_DESPESAS, null, {}, extra)
    render(<Home onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('home-fluxo-mes-2026-02')).toHaveAttribute('data-estado', 'Sem cobertura'))
    await waitFor(() => expect(screen.getByTestId('home-fluxo-mes-2026-03')).toHaveAttribute('data-estado', 'Indeterminado'))
    await waitFor(() => expect(screen.getByTestId('home-fluxo-mes-2026-04')).toHaveAttribute('data-estado', 'Leitura indisponível'))
    expect(screen.getByTestId('home-fluxo-mes-2026-03')).toHaveAccessibleName(/Indeterminado — não é zero/)
    expect(screen.getByTestId('home-fluxo-mes-2026-02')).toHaveAccessibleName(/Sem cobertura — não é zero/)
    expect(screen.getByTestId('home-fluxo-estado-sel')).toHaveTextContent('Leitura indisponível — não é zero')
    expect(document.querySelectorAll('.home3__barra')).toHaveLength(0)
  })

  it('a explicação do fluxo observado continua acessível (exclusões do contrato)', async () => {
    configurarAureon(COM_DESPESAS, null, {}, fluxoMock({ 4: {} }))
    render(<Home onNavigate={vi.fn()} />)
    const escopo = await screen.findByTestId('home-fluxo-escopo')
    expect(escopo).toHaveTextContent('pagamentos de fatura')
    expect(escopo).toHaveTextContent('transferências entre contas próprias')
    expect(escopo).toHaveTextContent('Estornos contam como Entrada')
    expect(escopo).toHaveTextContent('aportes/resgates')
    expect(escopo).toHaveTextContent('Entradas não são receitas')
  })

  it('sem meses com leitura: estado próprio, nunca zero', async () => {
    configurarAureon(COM_DESPESAS, null, {}, { financeiro: { mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: [], c6MesesIndeterminados: true }), resumoMensal: vi.fn() } })
    render(<Home onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('home-fluxo-sem-meses')).toHaveTextContent('não é zero')
  })
})

const CATEGORIAS = [
  { categoria: 'Renda Fixa', subcategoria: null, valor: '14210.00', quantidade: 2, percentualDentroDaFonte: 44.6 },
  { categoria: 'Ações', subcategoria: null, valor: '9830.61', quantidade: 1, percentualDentroDaFonte: 30.9 },
  { categoria: null, subcategoria: null, valor: '8000.00', quantidade: 1, percentualDentroDaFonte: 25.1 }
]

describe('Home — Patrimônio e Composição: evolução indisponível, percentual do backend, donut por teclado', () => {
  it('Com o mês do documento identificado, a Home rotula a posição com o mês e manda a evolução para Patrimônio — sem afirmar que "não há mês comprovado" e sem desenhar série', async () => {
    const base = resumoCarteiraComAtivos(3204061, 3, CATEGORIAS)
    const comMes = { ...base, patrimonioTotal: { ...base.patrimonioTotal, referencia: { tipo: 'mes-do-documento', periodo: PERIODO_TESTE, origem: 'identificada-pelo-xp', titulares: ['Titular A'] } } } as ResumoCarteiraMensalIpc
    configurarAureon({ ...RESUMO_BASE, posicoesConfirmadas: 3 }, comMes)
    const navegar = vi.fn()
    render(<Home onNavigate={navegar} />)
    const evolucao = await screen.findByTestId('home-evolucao-indisponivel')
    fireEvent.click(await screen.findByTestId('home-ver-evolucao'))
    expect(navegar).toHaveBeenCalledWith('patrimonio', { periodo: PERIODO_TESTE })
    // No lugar do aviso, um atalho direto para o gráfico de Patrimônio
    expect(screen.getByTestId('home-ver-evolucao')).toHaveTextContent('Ver evolução mensal em Patrimônio')
    expect(evolucao.textContent).not.toMatch(/indisponível/i)
    expect(evolucao.textContent).not.toMatch(/mês comprovado suficiente|não pertence a um mês específico/)
    expect(screen.getByTestId('home-hero-patrimonio-legenda')).toHaveTextContent(/posição de [a-zç]+ de 20\d\d/)
    expect(document.querySelector('[data-testid="home-hero-patrimonio"] svg')).toBeNull()
  })

  it('evolução: espaço existe, declara indisponibilidade e nunca fabrica série nem associa o total a um mês', async () => {
    configurarAureon({ ...RESUMO_BASE, posicoesConfirmadas: 3 }, resumoCarteiraComAtivos(3204061, 3, CATEGORIAS))
    render(<Home onNavigate={vi.fn()} />)
    const evolucao = await screen.findByTestId('home-evolucao-indisponivel')
    expect(evolucao).toHaveTextContent('Evolução indisponível')
    expect(evolucao).toHaveTextContent('mês comprovado suficiente')
    expect(document.querySelector('[data-testid="home-hero-patrimonio"] svg')).toBeNull()
    expect(screen.getByTestId('home-hero-patrimonio')).toHaveTextContent('Informado pela fonte Ativos')
  })

  it('percentuais vêm do backend (não recalculados) e "Sem classificação identificada" fica por último, neutra', async () => {
    configurarAureon({ ...RESUMO_BASE, posicoesConfirmadas: 3 }, resumoCarteiraComAtivos(3204061, 3, CATEGORIAS))
    render(<Home onNavigate={vi.fn()} />)
    const leg = await screen.findByTestId('home-composicao-legenda')
    const itens = leg.querySelectorAll('li')
    expect(itens).toHaveLength(3)
    expect(itens[0]).toHaveTextContent('Renda Fixa')
    expect(itens[0]).toHaveTextContent('44,6%')
    expect(itens[2]).toHaveTextContent('Sem classificação identificada')
    expect(itens[2]).toHaveTextContent('25,1%')
  })

  it('donut por teclado: foco destaca a classe (centro com nome, percentual e valor), Enter fixa, aria-pressed reflete', async () => {
    configurarAureon({ ...RESUMO_BASE, posicoesConfirmadas: 3 }, resumoCarteiraComAtivos(3204061, 3, CATEGORIAS))
    render(<Home onNavigate={vi.fn()} />)
    const acoes = await screen.findByTestId('home-composicao-item-Ações')
    expect(acoes).toHaveAccessibleName(/Ações, 30,9%, R\$ 9\.830,61/)
    act(() => acoes.focus())
    expect(screen.getByTestId('home-composicao-centro')).toHaveTextContent('Ações')
    expect(screen.getByTestId('home-composicao-centro')).toHaveTextContent('30,9%')
    expect(screen.getByTestId('home-composicao-centro')).toHaveTextContent('R$ 9.830,61')
    await userEvent.keyboard('{Enter}')
    expect(acoes).toHaveAttribute('aria-pressed', 'true')
    act(() => acoes.blur())
    expect(screen.getByTestId('home-composicao-centro')).toHaveTextContent('Ações') // seleção fixada continua
    await userEvent.keyboard('{Enter}')
  })

  it('classe negativa não vira fatia proporcional: só as positivas desenham arco; a negativa permanece na legenda', async () => {
    configurarAureon(
      { ...RESUMO_BASE, posicoesConfirmadas: 3 },
      resumoCarteiraComAtivos(3204061, 3, [
        { categoria: 'A', subcategoria: null, valor: '300.00', quantidade: 1, percentualDentroDaFonte: 101 },
        { categoria: 'B', subcategoria: null, valor: '200.00', quantidade: 1, percentualDentroDaFonte: 67 },
        { categoria: 'Neg', subcategoria: null, valor: '-100.00', quantidade: 1, percentualDentroDaFonte: -18 }
      ])
    )
    render(<Home onNavigate={vi.fn()} />)
    await screen.findByTestId('home-composicao')
    expect(document.querySelectorAll('.donut__fatia')).toHaveLength(2)
    expect(screen.getByTestId('home-composicao-item-Neg')).toHaveAccessibleName(/fora do gráfico proporcional/)
    expect(screen.getByTestId('home-composicao-negativos')).toBeInTheDocument()
  })

  it('patrimônio indisponível: estado próprio, nunca R$ 0,00 e sem donut', async () => {
    configurarAureon({ ...RESUMO_BASE, posicoesConfirmadas: 3 }, null)
    render(<Home onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('home-hero-patrimonio-indisponivel')).toBeInTheDocument()
    expect(screen.queryByTestId('home-composicao')).not.toBeInTheDocument()
    expect(screen.getByTestId('home-hero-patrimonio')).not.toHaveTextContent('R$ 0,00')
  })
})

// O controle de privacidade pertence ao shell (App): aqui é montado ao lado da Home, como no app real.
describe('Home — privacidade: com valores ocultos nenhum valor monetário permanece no DOM (texto, aria-label, title, tooltip)', () => {
  it('valores ocultos: patrimônio, fluxo, donut e tooltips sem vazamento; visíveis voltam ao normal', async () => {
    const extra = fluxoMock({ 3: { fluxo: { entradasValor: '8200.00', saidasValor: '5720.54', resultadoValor: '0', ambiguosQuantidade: 0 } as never }, 4: {} })
    configurarAureon({ ...COM_DESPESAS, posicoesConfirmadas: 3 }, resumoCarteiraComAtivos(3204061, 3, CATEGORIAS), {}, extra)
    const { container } = render(<><BotaoPrivacidade /><Home onNavigate={vi.fn()} /></>)
    await screen.findByTestId('home-fluxo-entradas')

    const valores = ['32.040,61', '9.100,00', '4.310,58', '8.200,00', '5.720,54', '14.210,00', '9.830,61', '8.000,00']
    // visível: os valores estão presentes
    for (const v of valores.slice(0, 3)) expect(container.textContent).toContain(v)

    await userEvent.click(screen.getByTestId('botao-ocultar-valores'))
    // interação com tooltip e seleção enquanto oculto
    act(() => screen.getByTestId('home-fluxo-mes-2026-03').focus())
    act(() => screen.getByTestId('home-composicao-item-Ações').focus())

    const html = container.innerHTML
    for (const v of valores) expect(html, `valor ${v} vazou`).not.toContain(v)
    for (const n of ['32040.61', '9100.00', '4310.58', '8200.00', '14210.00']) expect(html, `decimal ${n} vazou`).not.toContain(n)
    // nomes e percentuais podem permanecer
    expect(html).toContain('Renda Fixa')
    expect(html).toContain('44,6%')
    expect(screen.getByTestId('home-fluxo-mes-2026-03')).toHaveAccessibleName(/valores ocultos/)

    await userEvent.click(screen.getByTestId('botao-ocultar-valores'))
    expect(container.textContent).toContain('9.100,00')
  })
})

describe('Home — Fluxo declara compras sem competência (nunca zero, nunca escondidas)', () => {
  it('compras documentais sem competência mensal ficam fora dos meses e a Home diz isso', async () => {
    const extra = fluxoMock({ 4: {} })
    ;(extra.financeiro as Record<string, unknown>)['comprasSemCompetencia'] = vi.fn().mockResolvedValue(3)
    configurarAureon(COM_DESPESAS, null, {}, extra)
    render(<Home onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('home-fluxo-sem-competencia')).toHaveTextContent('3 compras documentais sem mês definido')
    expect(screen.getByTestId('home-fluxo-sem-competencia')).toHaveTextContent('não significa ausência')
  })
})

describe('Home V3-C.2 — resumo de patrimônio conciso e legenda da composição à prova de dados difíceis', () => {
  const NOME_LONGO = 'Fundos de Investimento Multimercado Estruturado de Crédito Privado Internacional Longo Prazo'
  const DIFICEIS = [
    { categoria: NOME_LONGO, subcategoria: 'Gestão ativa', valor: '9000.00', quantidade: 2, percentualDentroDaFonte: 128.6 },
    { categoria: 'Renda Fixa', subcategoria: null, valor: '3000.00', quantidade: 1, percentualDentroDaFonte: 42.9 },
    { categoria: 'Ações', subcategoria: null, valor: '2000.00', quantidade: 1, percentualDentroDaFonte: 28.6 },
    { categoria: 'FIIs', subcategoria: null, valor: '1000.00', quantidade: 1, percentualDentroDaFonte: 14.3 },
    { categoria: 'Previdência', subcategoria: null, valor: '500.00', quantidade: 1, percentualDentroDaFonte: 7.1 },
    { categoria: 'Cripto', subcategoria: null, valor: '100.00', quantidade: 1, percentualDentroDaFonte: 1.4 },
    { categoria: null, subcategoria: null, valor: '400.00', quantidade: 1, percentualDentroDaFonte: 5.7 },
    { categoria: 'Passivo sintético', subcategoria: null, valor: '-8000.00', quantidade: 1, percentualDentroDaFonte: -114.3 }
  ]

  it('resumo do patrimônio: só fonte e posições; a ressalva detalhada vive na Cobertura', async () => {
    configurarAureon({ ...RESUMO_BASE, posicoesConfirmadas: 3 }, resumoCarteiraComAtivos(3204061, 4, CATEGORIAS))
    render(<Home onNavigate={vi.fn()} />)
    const legenda = await screen.findByTestId('home-hero-patrimonio-legenda')
    expect(legenda).toHaveTextContent('Informado pela fonte Ativos · 4 posições')
    expect(screen.getByTestId('home-hero-patrimonio-ressalva')).toHaveTextContent('Outras fontes permanecem separadas em Patrimônio.')
    expect(screen.getByTestId('home-hero-patrimonio')).not.toHaveTextContent(/BTG|XP|titular/)
    // a explicação completa continua acessível (disclosure de cobertura)
    expect(screen.getByTestId('home-cobertura-patrimonio')).toHaveTextContent('BTG Ações já está incluído')
    expect(screen.getByTestId('home-cobertura-patrimonio')).toHaveTextContent('cobertura por titular não é comprovada')
    // evolução: título e estado honesto preservados
    expect(screen.getByTestId('home-evolucao-indisponivel')).toHaveTextContent('Evolução indisponível')
  })

  it('stress: 8 categorias, nome longo, >100%, negativo e "sem classificação": tudo listado, nome completo acessível, só positivos viram arco', async () => {
    configurarAureon({ ...RESUMO_BASE, posicoesConfirmadas: 3 }, resumoCarteiraComAtivos(2000000, 8, DIFICEIS))
    render(<Home onNavigate={vi.fn()} />)
    const leg = await screen.findByTestId('home-composicao-legenda')
    const itens = leg.querySelectorAll('li')
    expect(itens).toHaveLength(8)
    // nome longo: ellipsis visual, mas o nome COMPLETO está no title e no nome acessível
    const longo = screen.getByTestId(`home-composicao-item-${NOME_LONGO} · Gestão ativa`)
    expect(longo.querySelector('.donut__nome')).toHaveAttribute('title', `${NOME_LONGO} · Gestão ativa`)
    expect(longo).toHaveAccessibleName(new RegExp(NOME_LONGO))
    expect(longo).toHaveTextContent('128,6%') // percentual do backend, mesmo acima de 100%
    // negativo: percentual negativo do backend, marcado fora do gráfico
    const neg = screen.getByTestId('home-composicao-item-Passivo sintético')
    expect(neg).toHaveTextContent('-114,3%')
    expect(neg).toHaveTextContent('fora do gráfico')
    // "Sem classificação identificada" continua presente (neutra) junto das demais classes
    expect(leg).toHaveTextContent('Sem classificação identificada')
    // arcos: 7 positivas (inclui a não identificada), o negativo não desenha
    expect(document.querySelectorAll('.donut__fatia')).toHaveLength(7)
    expect(screen.getByTestId('home-composicao-negativos')).toBeInTheDocument()
  })

  it('stress com valores ocultos: legenda continua completa, sem nenhum valor monetário no DOM (nem no title)', async () => {
    configurarAureon({ ...RESUMO_BASE, posicoesConfirmadas: 3 }, resumoCarteiraComAtivos(2000000, 8, DIFICEIS))
    const { container } = render(<><BotaoPrivacidade /><Home onNavigate={vi.fn()} /></>)
    await screen.findByTestId('home-composicao-legenda')
    await userEvent.click(screen.getByTestId('botao-ocultar-valores'))
    const html = container.innerHTML
    for (const v of ['9.000,00', '3.000,00', '8.000,00', '20.000,00', '9000.00', '-8000.00']) expect(html, `valor ${v} vazou`).not.toContain(v)
    expect(html).toContain('128,6%')
    expect(screen.getByTestId('home-composicao-legenda').querySelectorAll('li')).toHaveLength(8)
  })
})

describe('Home — PIX/TED sem finalidade identificada no fluxo do mês', () => {
  beforeEach(() => {
    try {
      localStorage.removeItem('aureon:ocultarValores') // outro teste do arquivo pode ter ocultado os valores
    } catch {
      /* sem armazenamento: nada a limpar */
    }
  })
  it('mostra entradas e saídas sem finalidade como indicadores separados, já contidos nos totais observados', async () => {
    const extra = fluxoMock({ 4: { entradasSemFinalidade: { quantidade: 3, valor: '875.00' }, saidasSemFinalidade: { quantidade: 7, valor: '1200.90' } } as never })
    configurarAureon(COM_DESPESAS, null, {}, extra)
    render(<Home onNavigate={vi.fn()} />)
    await screen.findByTestId('home-fluxo-entradas')
    await waitFor(() => expect(screen.getByTestId('home-fluxo-entradas')).toHaveTextContent('R$ 9.100,00'))
    expect(screen.getByTestId('home-fluxo-saidas')).toHaveTextContent('R$ 4.310,58')
    expect(screen.getByTestId('home-fluxo-entradas-sem-finalidade')).toHaveTextContent('Entradas sem finalidade identificada')
    expect(screen.getByTestId('home-fluxo-entradas-sem-finalidade')).toHaveTextContent('R$ 875,00')
    expect(screen.getByTestId('home-fluxo-entradas-sem-finalidade')).toHaveTextContent('3 PIX/TED, já incluídos nas entradas')
    expect(screen.getByTestId('home-fluxo-saidas-sem-finalidade')).toHaveTextContent('R$ 1.200,90')
  })

  it('sem PIX/TED sem finalidade, os indicadores não aparecem', async () => {
    const extra = fluxoMock({ 4: {} })
    configurarAureon(COM_DESPESAS, null, {}, extra)
    render(<Home onNavigate={vi.fn()} />)
    await screen.findByTestId('home-fluxo-entradas')
    expect(screen.queryByTestId('home-fluxo-entradas-sem-finalidade')).not.toBeInTheDocument()
    expect(screen.queryByTestId('home-fluxo-saidas-sem-finalidade')).not.toBeInTheDocument()
  })
})
