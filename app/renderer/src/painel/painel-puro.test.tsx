import { describe, expect, it } from 'vitest'
import type { ResumoCarteiraMensalIpc } from '../../../application/ipc-contract'
import type { DecisoesPendentes } from '../home/useDecisoesPendentes'
import { evolucaoAtivos, ponto, resumoCarteira, resumoFinanceiro } from '../insights/insights-fixture'
import { coberturaDosMeses, coberturaPatrimonial } from './cobertura'
import { mapaDespesas, mapaPatrimonio } from './mapa'
import { montarRadar } from './radar'
import { serieDespesas, serieResultado, serieSaldoAtivos } from './tendencias'
import { BREAKPOINT_LARGO, larguraEhLarga, larguraLateral, MIN_LATERAL, MIN_PRINCIPAL, GAP_LAYOUT } from './useLarguraConteudo'

const P = { ano: 2026, mes: 10 }
const mascara = () => '••••••'
const semMascara = (t: string) => t

describe('breakpoint do layout largo (S-1)', () => {
  it('só liga com a principal ≥ 1114 px e a lateral ≥ 380 px; sem medida (nos testes isolados) é o layout de hoje', () => {
    expect(MIN_PRINCIPAL).toBe(1114)
    expect(MIN_LATERAL).toBe(380)
    expect(BREAKPOINT_LARGO).toBeGreaterThanOrEqual(MIN_PRINCIPAL + GAP_LAYOUT + MIN_LATERAL)
    expect(larguraEhLarga(null)).toBe(false)
    expect(larguraEhLarga(1114)).toBe(false) // janela de 1440 (já testada): vertical
    expect(larguraEhLarga(BREAKPOINT_LARGO - 1)).toBe(false)
    expect(larguraEhLarga(BREAKPOINT_LARGO)).toBe(true)
    expect(larguraEhLarga(3160)).toBe(true)
  })
})

describe('largura da área complementar (cartões largos de Despesas)', () => {
  it('só existe no layout largo e é o que sobra da principal no teto de 1180 px', () => {
    expect(larguraLateral(null)).toBeNull()
    expect(larguraLateral(BREAKPOINT_LARGO - 1)).toBeNull()
    expect(larguraLateral(1710)).toBe(1710 - 1180 - GAP_LAYOUT) // janela de 1920 px: lateral estreita
    expect(larguraLateral(2350)).toBe(2350 - 1180 - GAP_LAYOUT) // 2560 px: lateral larga
  })
  it('preserva a largura mínima da lateral no limite usado pela Home', () => {
    expect(larguraLateral(BREAKPOINT_LARGO)!).toBeGreaterThanOrEqual(MIN_LATERAL - 2)
  })
})

describe('Mapa de Despesas (dados comprovados e reconciliados)', () => {
  const cats = [
    { categoria: 'Moradia', quantidade: 2, valor: '4250.00' },
    { categoria: 'Alimentação', quantidade: 3, valor: '2817.40' }
  ]
  const subs = [
    { categoria: 'Moradia', subcategoria: 'Aluguel', quantidade: 1, valor: '3825.00' },
    { categoria: 'Moradia', subcategoria: 'Condomínio', quantidade: 1, valor: '425.00' },
    { categoria: 'Alimentação', subcategoria: 'Mercado', quantidade: 2, valor: '2317.40' },
    { categoria: 'Alimentação', subcategoria: null, quantidade: 1, valor: '500.00' }
  ]

  it('categorias do donut + subcategorias quando a repartição fecha exatamente; percentual sobre o total categorizado', () => {
    const m = mapaDespesas(resumoFinanceiro({ despesasPorCategoria: cats, despesasPorSubcategoria: subs }))!
    expect(m.temSubcategoria).toBe(true)
    expect(m.totalCentavos).toBe(706740)
    expect(m.nos.map((n) => [n.nome, n.centavos])).toEqual([['Moradia', 425000], ['Alimentação', 281740]])
    expect(m.nos[0]!.percentual).toBeCloseTo((425000 / 706740) * 100, 8)
    expect(m.nos[1]!.filhos.map((f) => f.nome)).toEqual(['Mercado', 'Sem subcategoria'])
    // cada nível soma o anterior, em centavos
    for (const n of m.nos) expect(n.filhos.reduce((s, f) => s + f.centavos, 0)).toBe(n.centavos)
  })

  it('repartição que NÃO fecha (centavos ou quantidade) ou categoria órfã: o mapa fica só em categoria, nunca com filho inconsistente', () => {
    const alterada = subs.map((s, i) => (i === 0 ? { ...s, valor: '3825.01' } : s))
    expect(mapaDespesas(resumoFinanceiro({ despesasPorCategoria: cats, despesasPorSubcategoria: alterada }))!.temSubcategoria).toBe(false)
    const qtd = subs.map((s, i) => (i === 1 ? { ...s, quantidade: 5 } : s))
    expect(mapaDespesas(resumoFinanceiro({ despesasPorCategoria: cats, despesasPorSubcategoria: qtd }))!.temSubcategoria).toBe(false)
    const orfa = [...subs, { categoria: 'Fantasma', subcategoria: 'x', quantidade: 1, valor: '1.00' }]
    expect(mapaDespesas(resumoFinanceiro({ despesasPorCategoria: cats, despesasPorSubcategoria: orfa }))!.temSubcategoria).toBe(false)
    const semCampo = mapaDespesas(resumoFinanceiro({ despesasPorCategoria: cats, despesasPorSubcategoria: undefined }))!
    expect(semCampo.temSubcategoria).toBe(false)
    expect(semCampo.nos.every((n) => n.filhos.length === 0)).toBe(true)
  })

  it('sem categoria ou valor não positivo: sem mapa (nada fabricado)', () => {
    expect(mapaDespesas(resumoFinanceiro({ despesasPorCategoria: [] }))).toBeNull()
    expect(mapaDespesas(resumoFinanceiro({ despesasPorCategoria: [{ categoria: 'X', quantidade: 1, valor: '0.00' }] }))).toBeNull()
  })
})

describe('Mapa da carteira (patrimônio informado; negativas fora; reconciliado)', () => {
  const montar = (ativos: Array<[number, string, string | null, string, number]>, total: string, extra: Partial<ResumoCarteiraMensalIpc['fontes'][number]> = {}): ResumoCarteiraMensalIpc => {
    const r = resumoCarteira()
    r.fontes[0] = {
      ...r.fontes[0]!,
      totalDentroDaFonte: total,
      composicaoPorCategoria: [
        { categoria: 'Renda Fixa', subcategoria: null, valor: '0', quantidade: 0, percentualDentroDaFonte: 0 },
        { categoria: null, subcategoria: null, valor: '0', quantidade: 0, percentualDentroDaFonte: 0 }
      ],
      composicaoPorAtivo: ativos.map(([id, ativo, categoria, valor, pct]) => ({ id, ativo, codigoAtivo: null, categoria, subcategoria: null, valor, percentualDentroDaFonte: pct })),
      ...extra
    }
    r.patrimonioTotal = { disponivel: true, total, baseadoEm: 'Ativos', competenciaMensal: false }
    return r
  }

  it('só valor positivo vira área; a posição vendida fica fora do mapa e a soma fecha com o total da fonte', () => {
    const r = montar([[1, 'Tesouro', 'Renda Fixa', '700.00', 70], [2, 'CDB', 'Renda Fixa', '300.00', 30], [3, 'Opção vendida', 'Renda Fixa', '-100.00', -10], [4, 'Sem classe', null, '100.00', 10]], '1000.00')
    const m = mapaPatrimonio(r, null)!
    if (!m.disponivel) throw new Error('mapa deveria estar disponível')
    expect(m.nos.map((n) => [n.nome, n.centavos])).toEqual([['Renda Fixa', 100000], ['Sem classificação identificada', 10000]])
    expect(m.nos[0]!.filhos.map((f) => f.nome)).toEqual(['Tesouro', 'CDB']) // o negativo nunca aparece como participação
    expect(m.foraDoMapa).toEqual([{ nome: 'Opção vendida', centavos: -10000 }])
    expect(m.noMapaCentavos + m.foraDoMapa.reduce((s, f) => s + f.centavos, 0)).toBe(m.totalFonteCentavos)
    // o percentual é o do backend (dentro da fonte), não recalculado sobre os positivos
    expect(m.nos[0]!.percentual).toBe(100)
    expect(m.nos[0]!.filhos[0]!.percentual).toBe(70)
  })

  it('grafias equivalentes (caixa/acento) caem na mesma classe da Composição', () => {
    const r = montar([[1, 'A', 'Renda Fixa', '600.00', 60], [2, 'B', 'renda fixa', '400.00', 40]], '1000.00')
    const m = mapaPatrimonio(r, null)!
    if (!m.disponivel) throw new Error('indisponível')
    expect(m.nos).toHaveLength(1)
    expect(m.nos[0]!.nome).toBe('Renda Fixa')
    expect(m.nos[0]!.filhos).toHaveLength(2)
  })

  it('soma que não confere com o total, fonte ambígua/repetida ou sem total: mapa indisponível com o motivo (nunca um mapa aproximado)', () => {
    const naoConfere = montar([[1, 'A', 'Renda Fixa', '600.00', 60]], '1000.00')
    const m1 = mapaPatrimonio(naoConfere, null)!
    expect(m1.disponivel).toBe(false)
    expect(!m1.disponivel && m1.motivo).toMatch(/não confere/)
    const ambigua = montar([[1, 'A', 'Renda Fixa', '1000.00', 100]], '1000.00', { ambiguidadeTemporal: true })
    expect(mapaPatrimonio(ambigua, null)!.disponivel).toBe(false)
    const repetida = montar([[1, 'A', 'Renda Fixa', '1000.00', 100]], '1000.00', { snapshotsRepetidos: true })
    expect(mapaPatrimonio(repetida, null)!.disponivel).toBe(false)
    const semTotal = montar([[1, 'A', 'Renda Fixa', '1000.00', 100]], '1000.00', { totalDentroDaFonte: null })
    expect(mapaPatrimonio(semTotal, null)!.disponivel).toBe(false)
  })

  it('sem nenhuma fonte com cobertura: nenhum cartão; só posições negativas: indisponível', () => {
    const vazio = resumoCarteira()
    vazio.fontes = vazio.fontes.map((f) => ({ ...f, temCobertura: false }))
    expect(mapaPatrimonio(vazio, null)).toBeNull()
    const soNeg = montar([[1, 'Vendida', 'Renda Fixa', '-100.00', -100]], '-100.00')
    expect(mapaPatrimonio(soNeg, null)!.disponivel).toBe(false)
  })
})

describe('Radar financeiro (priorização e navegação, sem criar pendência)', () => {
  const decisoes: DecisoesPendentes = {
    estado: 'pronto',
    total: 2,
    paraConferir: 3,
    incompleto: false,
    decisoes: [
      { fonte: 'ativosSemClassificacao', nivel: 'para-conferir', quantidade: 3, titulo: '3 ativos sem classificação', detalhe: 'O valor aparece como sem classificação.' },
      { fonte: 'santander', nivel: 'precisa-de-voce', quantidade: 2, titulo: '2 extratos Santander em conflito', detalhe: 'Escolha a versão.' },
      { fonte: 'competencia', nivel: 'precisa-de-voce', quantidade: 1, titulo: '1 documento sem mês', detalhe: 'Informe o mês.' }
    ]
  }

  it('ordem fixa (precisa → conferir → info) e filtro por domínio', () => {
    const d = montarRadar({ dominio: 'despesas', decisoes, periodo: P, mascarar: semMascara })
    expect(d.itens.map((i) => i.id)).toEqual(['decisao-santander'])
    const p = montarRadar({ dominio: 'patrimonio', decisoes, periodo: P, mascarar: semMascara })
    expect(p.itens.map((i) => i.id)).toEqual(['decisao-competencia', 'decisao-ativosSemClassificacao'])
    const h = montarRadar({ dominio: 'home', decisoes, periodo: P, mascarar: semMascara })
    expect(h.itens.map((i) => i.nivel)).toEqual(['precisa', 'precisa', 'conferir'])
  })

  it('destinos levam ao lugar onde a pendência é resolvida, no mesmo mês', () => {
    const p = montarRadar({ dominio: 'patrimonio', decisoes, periodo: P, mascarar: semMascara }).itens
    expect(p[0]!.destino).toEqual({ tela: 'patrimonio', periodo: P, gaveta: 'competencia' })
    expect(p[1]!.destino).toEqual({ tela: 'patrimonio', periodo: P, gaveta: 'semclass' })
    expect(montarRadar({ dominio: 'despesas', decisoes, periodo: P, mascarar: semMascara }).itens[0]!.destino).toEqual({ tela: 'financeiro', periodo: P, gaveta: 'pendencias' })
    expect(montarRadar({ dominio: 'home', decisoes, periodo: P, mascarar: semMascara }).itens[0]!.destino).toEqual({ tela: 'pendencias' })
  })

  it('contagens já lidas do mês entram em "Para conferir"; nada é recalculado e o valor respeita Ocultar valores', () => {
    const r = resumoFinanceiro({ saidasSemFinalidade: { quantidade: 3, valor: '960.00' }, cartoesForaDosTotais: { itens: [{ data: '2026-10-01', instituicao: 'X', valor: '10.00' } as never] }, fluxo: { ...resumoFinanceiro().fluxo, ambiguosQuantidade: 2, ambiguosValor: '480.00' } })
    const { itens } = montarRadar({ dominio: 'despesas', decisoes: { ...decisoes, decisoes: [] }, periodo: P, resumo: r, mascarar: mascara })
    expect(itens.map((i) => [i.id, i.quantidade])).toEqual([['sem-finalidade', 3], ['ambiguos', 2], ['cartoes-fora', 1]])
    expect(JSON.stringify(itens)).not.toContain('960')
    expect(itens.find((i) => i.id === 'sem-finalidade')!.destino).toEqual({ tela: 'movimentacoes', periodo: P, sub: 'sem-finalidade' })
  })

  it('fonte que não pôde ser lida NUNCA vira "nada pendente"; carregando não é "vazio"', () => {
    const r = montarRadar({ dominio: 'despesas', decisoes: { ...decisoes, decisoes: [], incompleto: true }, periodo: P, mascarar: semMascara })
    expect(r.incompleto).toBe(true)
    expect(r.itens.map((i) => i.id)).toEqual(['leitura-incompleta'])
    expect(montarRadar({ dominio: 'home', decisoes: { ...decisoes, estado: 'carregando', decisoes: [] }, periodo: P, mascarar: semMascara }).lido).toBe(false)
  })

  it('"A classificar" só na Home e nunca como decisão', () => {
    const h = montarRadar({ dominio: 'home', decisoes: { ...decisoes, decisoes: [] }, periodo: P, aClassificar: 4, mascarar: semMascara })
    expect(h.itens[0]).toMatchObject({ id: 'a-classificar', nivel: 'conferir', quantidade: 4 })
    expect(montarRadar({ dominio: 'despesas', decisoes: { ...decisoes, decisoes: [] }, periodo: P, aClassificar: 4, mascarar: semMascara }).itens).toEqual([])
  })
})

describe('Cobertura documental (só declara o que os contratos provam)', () => {
  const mes = (m: number, noMes: string[], extra: Parameters<typeof resumoFinanceiro>[0] = {}) => ({ periodo: { ano: 2026, mes: m }, resumo: resumoFinanceiro({ periodo: { ano: 2026, mes: m }, fontesDoMes: { noMes, naBase: ['C6 (cartão)', 'Itaú (cartão)'], ausentesNoMes: ['C6 (cartão)', 'Itaú (cartão)'].filter((f) => !noMes.includes(f)) }, ...extra }) })

  it('por fonte e por mês: presente / ausente (declarado) / sem leitura; ausência não vira zero', () => {
    const c = coberturaDosMeses([mes(8, ['C6 (cartão)', 'Itaú (cartão)']), { periodo: { ano: 2026, mes: 9 }, resumo: 'erro' }, mes(10, ['C6 (cartão)'])])!
    expect(c.linhas.find((l) => l.fonte === 'Itaú (cartão)')!.meses.map((m) => m.estado)).toEqual(['presente', 'sem-leitura', 'ausente'])
    expect(c.linhas.find((l) => l.fonte === 'C6 (cartão)')!.meses.map((m) => m.estado)).toEqual(['presente', 'sem-leitura', 'presente'])
  })

  it('qualificadores só do mês escolhido, com os sinais do DTO (Itaú parcial, promoção incompleta)', () => {
    const c = coberturaDosMeses([mes(10, ['C6 (cartão)'], { coberturaItauFatura: { estado: 'parcial', secoesNaoExtraidas: ['internacional'] }, integridadePromocao: { estado: 'incompleta', itensProntosNaoPromovidos: 2, abrangencia: 'global' } })])!
    expect(c.avisos.join(' | ')).toMatch(/Inclusão nos totais incompleta/)
    expect(c.avisos.join(' | ')).toMatch(/seções não extraídas \(internacional\)/)
    expect(coberturaDosMeses([mes(10, [], { temCobertura: false })])!.avisos).toEqual([])
  })

  it('sem `fontesDoMes` ou com erro no mês atual: nenhuma cobertura inventada', () => {
    expect(coberturaDosMeses([{ periodo: P, resumo: 'erro' }])).toBeNull()
    expect(coberturaDosMeses([{ periodo: P, resumo: resumoFinanceiro({ fontesDoMes: undefined }) }])).toBeNull()
  })

  it('patrimônio: estado por fonte do mês (sem documento, repetido, sobreposto, ambíguo) e leitura do Sumário BTG', () => {
    const r = resumoCarteira()
    r.fontes[1] = { ...r.fontes[1]!, temCobertura: true, snapshotsRepetidos: true }
    r.fontes[2] = { ...r.fontes[2]!, temCobertura: true, sobreposicaoDocumental: true }
    r.coberturaBtg = [{ documentoFisicoId: 'x', dataFim: '2026-10-31', itens: [], totalDeclarado: '1', totalLido: '1', percentualLido: 96.4, consolidavel: false }]
    const c = coberturaPatrimonial(r)
    expect(c.linhas.map((l) => [l.origem, l.estado])).toEqual([['Ativos', 'ok'], ['BTG', 'repetida'], ['XP', 'sobreposta']])
    expect(c.btg).toEqual([{ percentualLido: 96.4, consolidavel: false }])
  })
})

describe('Tendências comprováveis', () => {
  const lei = (m: number, extra: Parameters<typeof resumoFinanceiro>[0]) => ({ periodo: { ano: 2026, mes: m }, resumo: resumoFinanceiro({ periodo: { ano: 2026, mes: m }, ...extra }) })

  it('resultado e despesas só de meses com cobertura integral; mês parcial/sem leitura NÃO vira ponto e é contado', () => {
    const f = (v: string) => ({ ...resumoFinanceiro().fluxo, resultadoValor: v })
    const l = [lei(7, { fluxo: f('100.00') }), lei(8, { fluxo: f('250.50'), insights: [] }), { periodo: { ano: 2026, mes: 9 }, resumo: 'erro' as const }, lei(10, { fluxo: f('-40.00') })]
    const s = serieResultado(l)
    expect(s.pontos.map((p) => [p.periodo.mes, p.centavos])).toEqual([[7, 10000], [10, -4000]])
    expect(s.fora).toBe(2)
    const d = serieDespesas([lei(10, {})])
    expect(d.pontos[0]!.centavos).toBe(425000 + 281740 + 124000 + 115000) // soma exata de despesasPorCategoria
  })

  it('saldo Ativos: só pontos "ok" até o mês escolhido (inclusive), últimos n; mês ambíguo fica de fora', () => {
    const ev = evolucaoAtivos([
      ponto(2026, 5, '100.00', [['RF', '100.00']]),
      ponto(2026, 6, '110.00', [['RF', '110.00']]),
      ponto(2026, 7, null, [['RF', '1.00']]),
      ponto(2026, 8, '130.00', [['RF', '130.00']]),
      ponto(2026, 11, '999.00', [['RF', '999.00']])
    ])
    const s = serieSaldoAtivos(ev, { ano: 2026, mes: 10 }, 3)
    expect(s.pontos.map((p) => p.centavos)).toEqual([11000, 13000])
    expect(s.fora).toBe(1)
  })
})
