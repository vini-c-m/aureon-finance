import { describe, expect, it } from 'vitest'
import type { RendasRecebidasMensalIpc } from '../../../application/ipc-contract'
import { selecionarInsightsHome } from './selecionar-home'
import { evolucaoAtivos, ponto, resumoFinanceiro } from './insights-fixture'

const ids = (s: { itens: Array<{ id: string }> }) => s.itens.map((i) => i.id)
const semMascara = (t: string) => t
const P = { ano: 2026, mes: 10 }

describe('Insights da Home (mês escolhido no gráfico de Fluxo)', () => {
  const base = { periodo: P, evolucao: null, rendas: null, decisoes: null, mascarar: semMascara }

  it('mês completo: resultado, variação, maior categoria, o que mais mudou, decisões', () => {
    const s = selecionarInsightsHome({ ...base, resumo: resumoFinanceiro(), decisoes: 4 })
    expect(ids(s)).toEqual(['home-resultado', 'home-variacao-resultado', 'home-maior-categoria', 'home-mais-mudou', 'home-decisoes'])
    expect(s.itens[0]!.numero?.texto).toBe('+ R$ 4.331,85')
    expect(s.itens[1]!.numero?.texto).toBe('- R$ 1.163,25') // variação com o próprio sinal, sem "piorou"
    expect(s.itens[2]!.destino).toEqual({ tela: 'movimentacoes', periodo: P, categoria: 'Moradia' })
    expect(s.itens[4]!.destino).toEqual({ tela: 'pendencias' })
  })

  it('fluxo parcial: suspende o fluxo mas preserva decisões (fonte independente), com a cobertura indicada', () => {
    const r = resumoFinanceiro({ insights: [], integridadePromocao: { estado: 'incompleta', itensProntosNaoPromovidos: 3, abrangencia: 'global' } })
    const s = selecionarInsightsHome({ ...base, resumo: r, decisoes: 2 })
    expect(ids(s)).toEqual(['home-decisoes'])
    expect(s.suspenso).toMatch(/Destaques de fluxo suspensos/)
  })

  it('sem decisões (0) ou fonte não lida (null): nenhum cartão de decisão (nunca "0 decisões" inventado)', () => {
    expect(ids(selecionarInsightsHome({ ...base, resumo: null, decisoes: 0 }))).toEqual([])
    expect(ids(selecionarInsightsHome({ ...base, resumo: null, decisoes: null }))).toEqual([])
  })

  it('saldo do patrimônio: só com ponto do MÊS escolhido e variação provada; é variação do saldo, não rentabilidade', () => {
    const ev = evolucaoAtivos([ponto(2026, 9, '1000.00', [['RF', '1000.00']]), ponto(2026, 10, '1100.00', [['RF', '1100.00']], { valor: '100.00', percentual: 10 })])
    const s = selecionarInsightsHome({ ...base, resumo: null, evolucao: ev })
    const c = s.itens.find((i) => i.id === 'home-saldo-patrimonio')!
    expect(c.numero?.texto).toBe('+ R$ 100,00')
    expect(c.ressalva).toMatch(/não rentabilidade/)
    // outro mês sem ponto: indisponível com motivo
    const out = selecionarInsightsHome({ ...base, periodo: { ano: 2026, mes: 11 }, resumo: null, evolucao: ev })
    expect(ids(out)).toEqual([])
    expect(out.indisponiveis.join(' ')).toMatch(/sem posição Ativos em novembro de 2026/)
  })

  const rendas = (estado: 'completa' | 'parcial', total: string, btgParcial = false): RendasRecebidasMensalIpc =>
    ({
      estado: 'disponivel',
      periodo: P,
      totalRecebido: total,
      gruposContemplados: ['Dividendos', 'RendimentosFii'],
      quantidade: 2,
      cobertura: { estado, contasConhecidas: 1, contasComCoberturaCompleta: estado === 'completa' ? 1 : 0 },
      processamentoDesatualizado: false,
      porGrupo: [],
      porAtivo: [],
      rendas: [],
      periodosDisponiveis: [P],
      ...(btgParcial ? { coberturaBtg: { estado: 'parcial', contasSuspensas: ['x'] } } : {})
    }) as RendasRecebidasMensalIpc

  it('proventos: cobertura completa → "recebidos"; parcial → "identificados" com ressalva; zero com cobertura parcial NUNCA vira cartão', () => {
    expect(selecionarInsightsHome({ ...base, resumo: null, rendas: rendas('completa', '2265.00') }).itens[0]).toMatchObject({ rotulo: 'Proventos recebidos', numero: { texto: 'R$ 2.265,00' } })
    const parcial = selecionarInsightsHome({ ...base, resumo: null, rendas: rendas('parcial', '2265.00') }).itens[0]!
    expect(parcial.rotulo).toBe('Proventos identificados')
    expect(parcial.ressalva).toMatch(/Cobertura parcial/)
    const btg = selecionarInsightsHome({ ...base, resumo: null, rendas: rendas('completa', '10.00', true) }).itens[0]!
    expect(btg.rotulo).toBe('Proventos identificados')
    const zero = selecionarInsightsHome({ ...base, resumo: null, rendas: rendas('parcial', '0.00') })
    expect(ids(zero)).toEqual([])
    expect(zero.indisponiveis.join(' ')).toMatch(/não é possível afirmar/)
    const ausente = selecionarInsightsHome({ ...base, resumo: null, rendas: { estado: 'ausente', motivo: 'sem-extrato-vigente', periodo: P, periodosDisponiveis: [] } })
    expect(ausente.indisponiveis.join(' ')).toMatch(/nenhum extrato BTG cobre o mês/)
  })

  it('proventos ausentes: cada motivo tem a sua frase (sem cobertura, fora do período, cobertura parcial, conflito de versões) — sem colapsar em "nenhum extrato cobre"', () => {
    const frase = (motivo: 'sem-extrato-vigente' | 'periodo-fora-da-cobertura' | 'sem-renda-com-cobertura-parcial' | 'conflito-de-vigencia') =>
      selecionarInsightsHome({ ...base, resumo: null, rendas: { estado: 'ausente', motivo, periodo: P, periodosDisponiveis: [] } }).indisponiveis.join(' ')
    expect(frase('sem-extrato-vigente')).toMatch(/nenhum extrato BTG cobre o mês/)
    expect(frase('periodo-fora-da-cobertura')).toMatch(/fora do período que os extratos BTG cobrem/)
    expect(frase('sem-renda-com-cobertura-parcial')).toMatch(/cobre só parte do mês e nenhum provento foi identificado/)
    expect(frase('sem-renda-com-cobertura-parcial')).not.toMatch(/nenhum extrato BTG cobre o mês/)
    expect(frase('conflito-de-vigencia')).toMatch(/conflito de versões/)
  })

  it('leitura com erro entra como indisponível, nunca como zero', () => {
    const s = selecionarInsightsHome({ ...base, resumo: 'erro', evolucao: 'erro', rendas: 'erro' })
    expect(s.itens).toEqual([])
    expect(s.indisponiveis).toHaveLength(3)
  })

  it('com cobertura completa, a ressalva inclui os rendimentos de ações', () => {
    const item = selecionarInsightsHome({ ...base, resumo: null, rendas: rendas('completa', '2265.00') }).itens.find((i) => i.id === 'home-proventos')!
    expect(item.ressalva).toBe('Só dividendos, JCP, rendimentos de FII e rendimentos de ações da conta BTG.')
  })
})
