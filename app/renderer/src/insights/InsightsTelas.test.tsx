// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { InsightsDespesas } from './InsightsDespesas'
import { InsightsHome } from './InsightsHome'
import { InsightsPatrimonio } from './InsightsPatrimonio'
import { evolucaoAtivos, ponto, resumoCarteira, resumoFinanceiro } from './insights-fixture'
import { limparOrigemInsight } from './destino'

const OUT: PeriodoIpc = { ano: 2026, mes: 10 }
const SET: PeriodoIpc = { ano: 2026, mes: 9 }

// Movimento reduzido: a lista renderiza TODOS os destaques (estática), então cada teste confere o conteúdo sem depender da sequência animada.
function reduzirMovimento() {
  window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia
}

beforeEach(() => {
  reduzirMovimento()
  localStorage.clear()
  limparOrigemInsight()
  window.aureon = {} as never
})

describe('InsightsHome — segue o mês do Fluxo e cada fonte vale por si', () => {
  it('mostra os destaques do mês e refaz ao trocar o mês (nunca mistura leitura de outro mês)', async () => {
    const ler = vi.fn(async (p: PeriodoIpc) => resumoFinanceiro({ periodo: p, fluxo: { ...resumoFinanceiro().fluxo, resultadoValor: p.mes === 10 ? '4317.97' : '100.00' }, insights: [{ tipo: 'resultadoMes', valor: p.mes === 10 ? '4317.97' : '100.00' }] }))
    const { rerender } = render(<InsightsHome periodo={OUT} ler={ler} decisoes={2} onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('insight-numero-home-resultado')).toHaveTextContent('+ R$ 4.317,97')
    expect(screen.getByTestId('insights-home')).toHaveTextContent('Outubro de 2026 · mês escolhido no Fluxo')
    expect(screen.getByTestId('insight-numero-home-decisoes')).toHaveTextContent('2')
    rerender(<InsightsHome periodo={SET} ler={ler} decisoes={2} onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('insight-numero-home-resultado')).toHaveTextContent('+ R$ 100,00'))
    expect(ler).toHaveBeenCalledWith(SET)
  })

  it('mês parcial: só o aviso de cobertura e as fontes independentes; clicar em decisões abre Pendências', async () => {
    const onNavigate = vi.fn()
    const ler = vi.fn(async () => resumoFinanceiro({ insights: [], integridadePromocao: { estado: 'incompleta', itensProntosNaoPromovidos: 2, abrangencia: 'global' } }))
    render(<InsightsHome periodo={OUT} ler={ler} decisoes={3} onNavigate={onNavigate} />)
    expect(await screen.findByTestId('insights-home-suspenso')).toHaveTextContent('Destaques de fluxo suspensos')
    expect(screen.queryByTestId('insight-home-resultado')).not.toBeInTheDocument()
    await userEvent.click(screen.getByTestId('insight-home-decisoes'))
    expect(onNavigate).toHaveBeenCalledWith('pendencias')
  })

  it('leitura que falha vira indisponível, nunca zero', async () => {
    const ler = vi.fn(async () => {
      throw new Error('falha')
    })
    render(<InsightsHome periodo={OUT} ler={ler} decisoes={null} onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.queryByTestId('insights-home')).not.toBeInTheDocument())
    expect(document.body).not.toHaveTextContent('R$ 0,00')
  })
})

describe('InsightsDespesas', () => {
  it('mostra os destaques do mês e lê os 2 meses anteriores (mesmo leitor) para "presentes mês a mês"', async () => {
    const meses: PeriodoIpc[] = [{ ano: 2026, mes: 8 }, SET, OUT]
    const mes = (p: PeriodoIpc) => resumoFinanceiro({ periodo: p, gastosPorEstabelecimento: { itens: [{ nome: 'Escola Saber', quantidade: 1, valor: '1150.00' }, { nome: p.mes === 10 ? 'Outro' : 'X', quantidade: 1, valor: '10.00' }], outros: null } })
    const ler = vi.fn(async (p: PeriodoIpc) => mes(p))
    render(<InsightsDespesas resumo={mes(OUT)} meses={meses} ler={ler} />)
    expect(await screen.findByTestId('insight-despesas-concentracao')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('insight-despesas-recorrentes')).toHaveTextContent('3 meses distintos (ago, set e out): Escola Saber'))
    expect(ler).toHaveBeenCalledTimes(2)
  })

  it('menos de 3 meses: declara o motivo em vez de afirmar recorrência', async () => {
    render(<InsightsDespesas resumo={resumoFinanceiro()} meses={[SET, OUT]} ler={vi.fn()} />)
    expect(await screen.findByTestId('insights-despesas-indisponiveis')).toHaveTextContent('presença mês a mês: menos de 3 meses')
    expect(screen.queryByTestId('insight-despesas-recorrentes')).not.toBeInTheDocument()
  })

  it('mês sem cobertura: nada (a faixa não aparece, sem zeros)', () => {
    const { container } = render(<InsightsDespesas resumo={resumoFinanceiro({ temCobertura: false, insights: [] } as Partial<FinanceiroMensalIpc>)} meses={[OUT]} ler={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('InsightsPatrimonio', () => {
  const ev = evolucaoAtivos([
    ponto(2026, 9, '1000.00', [['Renda Fixa', '600.00'], ['Ações', '300.00'], [null, '100.00']], { valor: '10.00', percentual: 1 }),
    ponto(2026, 10, '1100.00', [['Renda Fixa', '600.00'], ['Ações', '400.00'], [null, '100.00']], { valor: '100.00', percentual: 10 })
  ])

  it('consolidado: composição do Ativos + lista de mudanças de participação (pontos percentuais exatos)', async () => {
    render(<InsightsPatrimonio periodo={OUT} titular={null} resumo={resumoCarteira()} evolucao={ev} />)
    expect(await screen.findByTestId('insight-numero-patrimonio-maior-classe')).toHaveTextContent('60,0%')
    expect(screen.getByTestId('insight-patrimonio-sem-classe')).toBeInTheDocument()
    // Ações 30% → 36,4%; Renda Fixa 60% → 54,5%
    expect(screen.getByTestId('insights-patrimonio-mudanca-Ações')).toHaveTextContent('+6,4 p.p.')
    expect(screen.getByTestId('insights-patrimonio-mudanca-Renda Fixa')).toHaveTextContent('-5,5 p.p.')
  })

  it('visão por titular: nada de BTG nem lista de participação; o motivo fica declarado', async () => {
    render(<InsightsPatrimonio periodo={OUT} titular="Titular A" resumo={resumoCarteira()} evolucao={ev} />)
    expect(await screen.findByTestId('insights-patrimonio-indisponiveis')).toHaveTextContent('BTG não comprova titular')
    expect(screen.queryByTestId('insights-patrimonio-mudancas')).not.toBeInTheDocument()
  })

  it('proventos com cobertura BTG parcial viram "identificados" com a ressalva', async () => {
    window.aureon = {
      rendasRecebidas: {
        mensal: vi.fn().mockResolvedValue({ estado: 'disponivel', periodo: OUT, totalRecebido: '2265.00', gruposContemplados: ['Dividendos'], quantidade: 1, cobertura: { estado: 'completa', contasConhecidas: 1, contasComCoberturaCompleta: 1 }, processamentoDesatualizado: false, porGrupo: [], porAtivo: [], rendas: [], periodosDisponiveis: [OUT], coberturaBtg: { estado: 'parcial', contasSuspensas: ['x'] } })
      }
    } as never
    render(<InsightsPatrimonio periodo={OUT} titular={null} resumo={resumoCarteira()} evolucao={ev} />)
    const c = await screen.findByTestId('insight-patrimonio-proventos')
    expect(c).toHaveTextContent('Proventos identificados')
    expect(c).toHaveTextContent('Cobertura parcial')
  })
})
