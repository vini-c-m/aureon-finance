import { describe, expect, it } from 'vitest'
import {
  agregarRendasRecebidas,
  avaliarCoberturaDoPeriodo,
  derivarPeriodosDisponiveis,
  grupoDaNatureza,
  identificarAtivo,
  NaturezaRendaDesconhecidaError,
  type RendaParaAgregacao
} from '../../../app/domain/rendas-recebidas.js'

let seq = 0
const renda = (parcial: Partial<RendaParaAgregacao> & Pick<RendaParaAgregacao, 'dataCredito' | 'natureza' | 'valorCentavos'>): RendaParaAgregacao => ({
  documentoFisicoId: 'doc-a',
  linha: ++seq,
  ticker: 'TEST3',
  descricaoOriginal: 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3',
  processamentoDesatualizado: false,
  ...parcial
})

const MAIO = { ano: 2026, mes: 5 }

describe('grupo de apresentação × natureza documental', () => {
  it('Dividendo e JCP → Dividendos; Rendimento FII → RendimentosFii; natureza fora do contrato falha explicitamente', () => {
    expect(grupoDaNatureza('Dividendo')).toBe('Dividendos')
    expect(grupoDaNatureza('JurosSobreCapital')).toBe('Dividendos')
    expect(grupoDaNatureza('RendimentoFii')).toBe('RendimentosFii')
    expect(() => grupoDaNatureza('AluguelAcoes')).toThrow(NaturezaRendaDesconhecidaError)
    expect(() => grupoDaNatureza('Reembolso')).toThrow(NaturezaRendaDesconhecidaError)
  })

  it('Dividendos + JCP agrupam em Dividendos preservando as naturezas individuais; FII fica separado', () => {
    const r = agregarRendasRecebidas(
      [
        renda({ dataCredito: '2026-05-05', natureza: 'Dividendo', valorCentavos: 1000 }),
        renda({ dataCredito: '2026-05-06', natureza: 'JurosSobreCapital', valorCentavos: 2500 }),
        renda({ dataCredito: '2026-05-07', natureza: 'RendimentoFii', valorCentavos: 300, ticker: 'TSTF11' })
      ],
      MAIO
    )
    expect(r.porGrupo.map((g) => [g.grupo, g.totalCentavos, g.quantidade])).toEqual([
      ['Dividendos', 3500, 2],
      ['RendimentosFii', 300, 1]
    ])
    expect(r.porGrupo[0]!.porNatureza).toEqual([
      { natureza: 'Dividendo', totalCentavos: 1000, quantidade: 1 },
      { natureza: 'JurosSobreCapital', totalCentavos: 2500, quantidade: 1 }
    ])
    // A natureza original de cada renda individual nunca é sobrescrita pelo grupo.
    expect(r.rendas.map((x) => [x.natureza, x.grupo])).toEqual([
      ['Dividendo', 'Dividendos'],
      ['JurosSobreCapital', 'Dividendos'],
      ['RendimentoFii', 'RendimentosFii']
    ])
    expect(r.totalCentavos).toBe(3800)
  })
})

describe('soma exata em centavos e filtro por data do crédito', () => {
  it('soma inteira (sem erro de ponto flutuante) e o total é a soma dos grupos e dos ativos', () => {
    const valores = [10, 20, 30, 1, 1, 1, 33, 33, 34] // centavos que somados como float 0.1+0.2 quebrariam
    const rendas = valores.map((v, i) => renda({ dataCredito: '2026-05-10', natureza: 'Dividendo', valorCentavos: v, ticker: i % 2 ? 'AAAA3' : 'BBBB3' }))
    const r = agregarRendasRecebidas(rendas, MAIO)
    expect(r.totalCentavos).toBe(163)
    expect(r.porGrupo.reduce((s, g) => s + g.totalCentavos, 0)).toBe(r.totalCentavos)
    expect(r.porAtivo.reduce((s, a) => s + a.totalCentavos, 0)).toBe(r.totalCentavos)
    expect(Number.isInteger(r.totalCentavos)).toBe(true)
  })

  it('o mês é decidido pela data do crédito: fronteiras do mês e do ano', () => {
    const rendas = [
      renda({ dataCredito: '2026-04-30', natureza: 'Dividendo', valorCentavos: 1 }),
      renda({ dataCredito: '2026-05-01', natureza: 'Dividendo', valorCentavos: 10 }),
      renda({ dataCredito: '2026-05-31', natureza: 'Dividendo', valorCentavos: 100 }),
      renda({ dataCredito: '2026-06-01', natureza: 'Dividendo', valorCentavos: 1000 }),
      renda({ dataCredito: '2025-05-15', natureza: 'Dividendo', valorCentavos: 10000 })
    ]
    expect(agregarRendasRecebidas(rendas, MAIO).totalCentavos).toBe(110)
    expect(agregarRendasRecebidas(rendas, { ano: 2025, mes: 5 }).totalCentavos).toBe(10000)
    expect(agregarRendasRecebidas(rendas, { ano: 2026, mes: 7 })).toMatchObject({ totalCentavos: 0, quantidade: 0, porGrupo: [], porAtivo: [], rendas: [] })
  })
})

describe('períodos disponíveis', () => {
  it('derivados só das datas reais dos créditos, sem fabricar meses intermediários, em ordem cronológica', () => {
    const p = derivarPeriodosDisponiveis([{ dataCredito: '2026-08-03' }, { dataCredito: '2026-03-31' }, { dataCredito: '2026-03-01' }, { dataCredito: '2025-12-30' }])
    expect(p).toEqual([
      { ano: 2025, mes: 12 },
      { ano: 2026, mes: 3 },
      { ano: 2026, mes: 8 }
    ])
  })
})

describe('análise por ativo', () => {
  it('agrupa por ticker e ordena por total decrescente', () => {
    const r = agregarRendasRecebidas(
      [
        renda({ dataCredito: '2026-05-02', natureza: 'Dividendo', valorCentavos: 500, ticker: 'AAAA3' }),
        renda({ dataCredito: '2026-05-03', natureza: 'JurosSobreCapital', valorCentavos: 700, ticker: 'BBBB3' }),
        renda({ dataCredito: '2026-05-04', natureza: 'Dividendo', valorCentavos: 400, ticker: 'AAAA3' })
      ],
      MAIO
    )
    expect(r.porAtivo.map((a) => [a.ativo, a.totalCentavos, a.quantidade])).toEqual([
      [{ tipo: 'ticker', ticker: 'AAAA3' }, 900, 2],
      [{ tipo: 'ticker', ticker: 'BBBB3' }, 700, 1]
    ])
    expect(r.porAtivo[0]!.porNatureza).toEqual([{ natureza: 'Dividendo', totalCentavos: 900, quantidade: 2 }])
  })

  it('FII sem ticker é representado explicitamente pela identificação textual da fonte — sem ticker inventado, sem fuzzy, sem juntar com ativo com ticker', () => {
    const semTicker = (data: string, centavos: number, descricao: string) =>
      renda({ dataCredito: data, natureza: 'RendimentoFii', valorCentavos: centavos, ticker: null, descricaoOriginal: descricao })
    const r = agregarRendasRecebidas(
      [
        semTicker('2026-05-11', 950, 'RENDIMENTO - FUNDO SINTETICO FII - CETIP'),
        semTicker('2026-05-12', 50, 'RENDIMENTO -  FUNDO   SINTETICO FII - CETIP'), // só espaços diferentes: mesma identificação textual
        semTicker('2026-05-13', 70, 'RENDIMENTO - FUNDO SINTETICO FII 2 - CETIP'), // texto diferente: outro ativo (nenhum fuzzy)
        renda({ dataCredito: '2026-05-14', natureza: 'RendimentoFii', valorCentavos: 10, ticker: 'TSTF11' })
      ],
      MAIO
    )
    expect(r.porAtivo.map((a) => a.ativo)).toEqual([
      { tipo: 'sem-ticker', identificacao: 'RENDIMENTO - FUNDO SINTETICO FII - CETIP' },
      { tipo: 'sem-ticker', identificacao: 'RENDIMENTO - FUNDO SINTETICO FII 2 - CETIP' },
      { tipo: 'ticker', ticker: 'TSTF11' }
    ])
    expect(r.porAtivo[0]).toMatchObject({ totalCentavos: 1000, quantidade: 2 })
    expect(identificarAtivo({ ticker: null, descricaoOriginal: '  X   Y ' })).toEqual({ tipo: 'sem-ticker', identificacao: 'X Y' })
  })
})

describe('determinismo, processamento desatualizado e fatos distintos', () => {
  it('resultado independe da ordem de chegada das rendas', () => {
    const base = [
      renda({ dataCredito: '2026-05-05', natureza: 'Dividendo', valorCentavos: 1000, documentoFisicoId: 'doc-b', linha: 20 }),
      renda({ dataCredito: '2026-05-05', natureza: 'Dividendo', valorCentavos: 1000, documentoFisicoId: 'doc-a', linha: 30 }),
      renda({ dataCredito: '2026-05-01', natureza: 'JurosSobreCapital', valorCentavos: 400, ticker: 'BBBB3', documentoFisicoId: 'doc-a', linha: 10 }),
      renda({ dataCredito: '2026-05-09', natureza: 'RendimentoFii', valorCentavos: 400, ticker: null, descricaoOriginal: 'RENDIMENTO - F FII - CETIP', documentoFisicoId: 'doc-c', linha: 5 })
    ]
    const a = agregarRendasRecebidas(base, MAIO)
    for (const ordem of [[3, 2, 1, 0], [1, 3, 0, 2], [2, 0, 3, 1]]) {
      expect(agregarRendasRecebidas(ordem.map((i) => base[i]!), MAIO)).toEqual(a)
    }
  })

  it('processamento desatualizado é propagado no agregado e na renda individual', () => {
    const r = agregarRendasRecebidas(
      [
        renda({ dataCredito: '2026-05-05', natureza: 'Dividendo', valorCentavos: 1 }),
        renda({ dataCredito: '2026-05-06', natureza: 'Dividendo', valorCentavos: 2, processamentoDesatualizado: true })
      ],
      MAIO
    )
    expect(r.processamentoDesatualizado).toBe(true)
    expect(r.rendas.map((x) => x.processamentoDesatualizado)).toEqual([false, true])
    expect(agregarRendasRecebidas([renda({ dataCredito: '2026-05-05', natureza: 'Dividendo', valorCentavos: 1 })], MAIO).processamentoDesatualizado).toBe(false)
  })

  it('lançamentos idênticos legítimos continuam fatos distintos (nenhuma deduplicação)', () => {
    const tres = [1, 2, 3].map((linha) => renda({ dataCredito: '2026-05-29', natureza: 'Dividendo', valorCentavos: 4239, linha }))
    const r = agregarRendasRecebidas(tres, MAIO)
    expect(r.quantidade).toBe(3)
    expect(r.totalCentavos).toBe(12717)
  })

  it('natureza fora do contrato dentro do período interrompe a agregação com erro explícito', () => {
    expect(() => agregarRendasRecebidas([renda({ dataCredito: '2026-05-05', natureza: 'AluguelAcoes', valorCentavos: 1 })], MAIO)).toThrow(NaturezaRendaDesconhecidaError)
  })
})

describe('cobertura do período', () => {
  const c = (contaId: string, inicio: string, fim: string) => ({ contaId, inicio, fim })

  it('completa só quando TODA conta conhecida cobre o mês inteiro (inclusive por extratos adjacentes)', () => {
    expect(avaliarCoberturaDoPeriodo(MAIO, [c('a', '2026-05-01', '2026-05-31')])).toEqual({ estado: 'completa', contasConhecidas: 1, contasComCoberturaCompleta: 1 })
    expect(avaliarCoberturaDoPeriodo(MAIO, [c('a', '2026-04-15', '2026-05-15'), c('a', '2026-05-16', '2026-06-30')]).estado).toBe('completa')
  })

  it('parcial quando alguma conta não cobre o mês inteiro; nenhuma quando nenhum dia é coberto', () => {
    expect(avaliarCoberturaDoPeriodo(MAIO, [c('a', '2026-05-01', '2026-05-31'), c('b', '2026-06-01', '2026-06-30')]).estado).toBe('parcial')
    expect(avaliarCoberturaDoPeriodo(MAIO, [c('a', '2026-05-01', '2026-05-30')]).estado).toBe('parcial')
    expect(avaliarCoberturaDoPeriodo(MAIO, [c('a', '2026-06-01', '2026-06-30')])).toEqual({ estado: 'nenhuma', contasConhecidas: 1, contasComCoberturaCompleta: 0 })
    expect(avaliarCoberturaDoPeriodo(MAIO, []).estado).toBe('nenhuma')
  })
})
