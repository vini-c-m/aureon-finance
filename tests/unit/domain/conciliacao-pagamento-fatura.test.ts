import { describe, expect, it } from 'vitest'
import {
  calcularCandidatasPagamentoFatura,
  coberturaDosPagamentos,
  detectarSuspeitasPagamentoNaoTipado,
  emissorSugeridoPelaOrigem,
  situacaoDoPagamento,
  validarDecisaoConciliacao,
  type FaturaParaConciliar,
  type PagamentoParaConciliar,
  provarPagamentosPorFaturaImportada
} from '../../../app/domain/conciliacao-pagamento-fatura.js'

const pag = (id: number, centavos: number, origemTipo = 'lancamento-c6', data = '2026-03-10'): PagamentoParaConciliar => ({ id, centavos, origemTipo, data })
const fat = (documentoId: string, emissor: FaturaParaConciliar['emissor'], comprasCentavos: number, o: Partial<FaturaParaConciliar> = {}): FaturaParaConciliar => ({
  documentoId,
  emissor,
  lancamentos: 3,
  comprasCentavos,
  liquidoCentavos: comprasCentavos,
  vencimento: null,
  ...o
})

describe('candidatas de conciliação pagamento × fatura', () => {
  it('só há candidata com valor EXATAMENTE igual (compras ou líquido); valor diferente ou total zero nunca casa', () => {
    expect(calcularCandidatasPagamentoFatura([pag(1, 5000)], [fat('a', 'c6', 5001), fat('b', 'c6', 0)])).toEqual([])
    const c = calcularCandidatasPagamentoFatura([pag(1, 4500)], [fat('a', 'c6', 5000, { liquidoCentavos: 4500 })])
    expect(c).toHaveLength(1)
    expect(c[0]!.criterios.valorConfere).toBe('liquido')
    const ambos = calcularCandidatasPagamentoFatura([pag(1, 5000)], [fat('a', 'c6', 5000)])
    expect(ambos[0]!.criterios.valorConfere).toBe('ambos')
  })

  it('confiança média exige par único dos dois lados E segunda evidência (emissor compatível ou data perto do vencimento); nunca alta', () => {
    const [emissor] = calcularCandidatasPagamentoFatura([pag(1, 5000, 'lancamento-c6')], [fat('a', 'c6', 5000)])
    expect(emissor).toMatchObject({ confianca: 'media', criterios: { emissorCompativel: true, dataProximaDoVencimento: null, alternativasDoPagamento: 1, alternativasDaFatura: 1 } })
    const [venc] = calcularCandidatasPagamentoFatura([pag(1, 5000, 'lancamento-banco-a', '2026-03-12')], [fat('a', 'itau', 5000, { vencimento: '2026-03-10' })])
    expect(venc).toMatchObject({ confianca: 'media', criterios: { emissorCompativel: null, dataProximaDoVencimento: true } })
    const [semEvidencia] = calcularCandidatasPagamentoFatura([pag(1, 5000, 'lancamento-banco-a')], [fat('a', 'itau', 5000)])
    expect(semEvidencia!.confianca).toBe('baixa') // só o valor coincide
    const [longe] = calcularCandidatasPagamentoFatura([pag(1, 5000, 'lancamento-banco-a', '2026-04-20')], [fat('a', 'itau', 5000, { vencimento: '2026-03-10' })])
    expect(longe).toMatchObject({ confianca: 'baixa', criterios: { dataProximaDoVencimento: false } })
    for (const c of [emissor, venc, semEvidencia, longe]) expect(['media', 'baixa']).toContain(c!.confianca)
  })

  it('emissor incompatível com o rótulo do extrato nunca passa de baixa, mesmo com valor igual e data no vencimento', () => {
    const [c] = calcularCandidatasPagamentoFatura([pag(1, 5000, 'lancamento-c6', '2026-03-10')], [fat('a', 'itau', 5000, { vencimento: '2026-03-10' })])
    expect(c).toMatchObject({ confianca: 'baixa', criterios: { emissorCompativel: false, dataProximaDoVencimento: true } })
  })

  it('ambiguidade preservada: dois pagamentos iguais ou duas faturas iguais deixam TODAS as candidatas em baixa, com as contagens de alternativas', () => {
    const duasFaturas = calcularCandidatasPagamentoFatura([pag(1, 5000)], [fat('a', 'c6', 5000), fat('b', 'c6', 5000)])
    expect(duasFaturas.map((c) => [c.faturaDocumentoId, c.confianca, c.criterios.alternativasDoPagamento])).toEqual([
      ['a', 'baixa', 2],
      ['b', 'baixa', 2]
    ])
    const doisPagamentos = calcularCandidatasPagamentoFatura([pag(1, 5000), pag(2, 5000)], [fat('a', 'c6', 5000)])
    expect(doisPagamentos.every((c) => c.confianca === 'baixa' && c.criterios.alternativasDaFatura === 2)).toBe(true)
  })

  it('é determinístico e independente da ordem de entrada', () => {
    const p = [pag(2, 700), pag(1, 5000)]
    const f = [fat('b', 'c6', 700), fat('a', 'c6', 5000)]
    expect(calcularCandidatasPagamentoFatura(p, f)).toEqual(calcularCandidatasPagamentoFatura([...p].reverse(), [...f].reverse()))
  })

  it('o rótulo do extrato só sugere emissor onde a evidência foi auditada', () => {
    expect(emissorSugeridoPelaOrigem('lancamento-c6')).toBe('c6')
    expect(emissorSugeridoPelaOrigem('lancamento-santander')).toBe('santander')
    expect(emissorSugeridoPelaOrigem('lancamento-banco-a')).toBeNull()
  })
})

describe('situação, suspeitas e validação', () => {
  const candMedia = calcularCandidatasPagamentoFatura([pag(1, 5000)], [fat('a', 'c6', 5000)])
  const candBaixa = calcularCandidatasPagamentoFatura([pag(1, 5000, 'lancamento-banco-a')], [fat('a', 'itau', 5000)])

  it('sem decisão: média única = candidato; baixa/múltiplas = ambíguo; nenhuma = sem-fatura. Candidato NUNCA vira conciliado sozinho', () => {
    const disp = new Set(['a'])
    expect(situacaoDoPagamento(null, candMedia, disp)).toBe('conciliado-automatico')
    expect(situacaoDoPagamento(null, candMedia, disp, new Set([candMedia[0]!.faturaDocumentoId]))).toBe('ambiguo') // fatura já vinculada pela pessoa
    expect(situacaoDoPagamento(null, candBaixa, disp)).toBe('ambiguo')
    expect(situacaoDoPagamento(null, [], disp)).toBe('sem-fatura')
  })

  it('com decisão humana: conciliado, fatura não importada declarada, ou vínculo cuja fatura sumiu (indisponível)', () => {
    expect(situacaoDoPagamento({ decisao: 'vinculada', faturaDocumentoId: 'a' }, [], new Set(['a']))).toBe('conciliado')
    expect(situacaoDoPagamento({ decisao: 'vinculada', faturaDocumentoId: 'a' }, [], new Set())).toBe('fatura-vinculada-indisponivel')
    expect(situacaoDoPagamento({ decisao: 'fatura-nao-importada', faturaDocumentoId: null }, [], new Set())).toBe('fatura-nao-importada')
  })

  it('suspeita: saída não tipada com valor igual ao total de uma fatura é só alerta de possível dupla contagem', () => {
    const s = detectarSuspeitasPagamentoNaoTipado([{ id: 9, data: '2026-03-11', centavos: 15050, origemTipo: 'lancamento-c6' }], [fat('b', 'c6', 15050)])
    expect(s).toEqual([{ lancamentoId: 9, faturaDocumentoId: 'b', confianca: 'media', dataProximaDoVencimento: null }])
    expect(detectarSuspeitasPagamentoNaoTipado([{ id: 9, data: '2026-03-11', centavos: 15051, origemTipo: 'lancamento-c6' }], [fat('b', 'c6', 15050)])).toEqual([])
  })

  it('validação: só pagamento tipado; vínculo exige fatura disponível; "não importada" não aceita fatura; valor diferente NÃO é recusado (o humano pode saber que é parcial)', () => {
    const base = { pagamentosTipados: new Set([1]), faturasDisponiveis: new Set(['a']) }
    expect(validarDecisaoConciliacao({ ...base, decisao: 'vinculada', pagamentoId: 2, faturaDocumentoId: 'a' })).toBe('pagamento-inexistente-ou-nao-tipado')
    expect(validarDecisaoConciliacao({ ...base, decisao: 'vinculada', pagamentoId: 1, faturaDocumentoId: null })).toBe('fatura-obrigatoria')
    expect(validarDecisaoConciliacao({ ...base, decisao: 'vinculada', pagamentoId: 1, faturaDocumentoId: 'x' })).toBe('fatura-inexistente')
    expect(validarDecisaoConciliacao({ ...base, decisao: 'fatura-nao-importada', pagamentoId: 1, faturaDocumentoId: 'a' })).toBe('fatura-nao-permitida')
    expect(validarDecisaoConciliacao({ ...base, decisao: 'vinculada', pagamentoId: 1, faturaDocumentoId: 'a' })).toBeNull()
    expect(validarDecisaoConciliacao({ ...base, decisao: 'fatura-nao-importada', pagamentoId: 1, faturaDocumentoId: null })).toBeNull()
  })
})

describe('Cobertura do pagamento (Cartão sem detalhamento)', () => {
  const mes = () => null
  const sem = (p: PagamentoParaConciliar, fs: FaturaParaConciliar[], vinc: Parameters<typeof situacaoDoPagamento>[0] = null) => {
    const cands = calcularCandidatasPagamentoFatura([p], fs)
    return coberturaDosPagamentos([{ pagamento: p, candidatas: cands, faturaVinculadaId: vinc?.faturaDocumentoId ?? null, situacao: situacaoDoPagamento(vinc, cands, new Set(fs.map((f) => f.documentoId))) }], fs, mes).get(p.id)!.cobertura
  }
  it('sem nenhuma fatura: sem detalhamento; vínculo confirmado: detalhado; declarado como não importada: sem detalhamento mesmo com fatura', () => {
    expect(sem(pag(1, 5000), [])).toBe('sem-detalhamento')
    expect(sem(pag(1, 5000), [fat('a', 'c6', 9999, { vencimento: '2026-03-10' })], { decisao: 'vinculada', faturaDocumentoId: 'a' })).toBe('detalhado')
    expect(sem(pag(1, 5000), [fat('a', 'c6', 5000, { vencimento: '2026-03-10' })], { decisao: 'fatura-nao-importada', faturaDocumentoId: null })).toBe('sem-detalhamento')
  })
  // Continua sem somar, mas agora a dúvida fica visível como "a conferir" em vez de ser declarada como detalhada.
  it('valor diferente (pagamento parcial) mas fatura do mesmo emissor na janela do vencimento: a conferir — nunca arrisca contar duas vezes', () => {
    expect(sem(pag(1, 5000, 'lancamento-c6', '2026-03-10'), [fat('a', 'c6', 9999, { vencimento: '2026-03-15' })])).toBe('a-conferir')
    expect(sem(pag(1, 5000, 'lancamento-c6', '2026-03-10'), [fat('a', 'c6', 9999, { vencimento: '2026-05-15' })])).toBe('sem-detalhamento') // vencimento fora da janela
    expect(sem(pag(1, 5000, 'lancamento-c6', '2026-03-10'), [fat('a', 'c6', 9999, { vencimento: '2026-02-01' })])).toBe('sem-detalhamento') // já passou além da janela
  })
  it('fatura de OUTRO emissor nunca cobre (nem por valor igual); fatura sem vencimento cobre só pelo mês provado', () => {
    expect(sem(pag(1, 5000, 'lancamento-c6'), [fat('a', 'itau', 5000, { vencimento: '2026-03-10' })])).toBe('sem-detalhamento')
    const cobre = (mesFatura: { ano: number; mes: number }) => {
      const p = pag(1, 5000, 'lancamento-c6', '2026-03-10')
      const fs = [fat('a', 'c6', 9999)]
      return coberturaDosPagamentos([{ pagamento: p, situacao: 'sem-fatura', candidatas: [], faturaVinculadaId: null }], fs, () => mesFatura).get(p.id)!.cobertura
    }
    expect(cobre({ ano: 2026, mes: 3 })).toBe('a-conferir')
    expect(cobre({ ano: 2026, mes: 4 })).toBe('a-conferir') // paga no mês anterior ao do vencimento
    expect(cobre({ ano: 2026, mes: 6 })).toBe('sem-detalhamento')
  })
})

describe('Pagamento reconhecido pela fatura importada exige evidência no próprio texto, nunca só valor e data', () => {
  const fatura = (over: Partial<FaturaParaConciliar> = {}): FaturaParaConciliar => ({ documentoId: 'f1', emissor: 'itau', lancamentos: 2, comprasCentavos: 15000, liquidoCentavos: 15000, vencimento: '2026-03-10', ...over })
  const saida = (textoNormalizado: string, over: Partial<PagamentoParaConciliar> = {}): PagamentoParaConciliar => ({ id: 1, data: '2026-03-09', centavos: 15000, origemTipo: 'lancamento-banco-a', textoNormalizado, ...over })
  const provar = (saidas: PagamentoParaConciliar[], faturas = [fatura()], vinculadas = new Set<string>()) =>
    provarPagamentosPorFaturaImportada(saidas, faturas, new Set(saidas.map((s) => s.id)), vinculadas).map((p) => p.pagamentoId)

  it('reconhece quando o texto diz pagamento de fatura/cartão de crédito, ou nomeia o emissor daquela fatura', () => {
    expect(provar([saida('pagamento de fatura')])).toEqual([1])
    expect(provar([saida('pagamento cartao credito bce')], [fatura({ emissor: 'santander' })])).toEqual([1])
    expect(provar([saida('pagamento de boleto itau unibanco s.a.')])).toEqual([1])
  })

  it.each(['pagamento de boleto escola ficticia', 'compra cartao debito mercado', 'debito automatico condominio', 'aluguel de marco'])('valor e data coincidentes sem evidência de cartão NÃO retiram a despesa (%s)', (texto) => {
    expect(provar([saida(texto)])).toEqual([])
  })

  it('PIX/TED nunca, mesmo citando fatura ou o emissor', () => {
    expect(provar([saida('pix enviado pagamento de fatura itau unibanco')])).toEqual([])
    expect(provar([saida('ted itau unibanco')])).toEqual([])
  })

  it('ambiguidade, fora da janela, sem vencimento, outro emissor ou fatura já vinculada: nada é reconhecido', () => {
    expect(provar([saida('pagamento de fatura')], [fatura(), fatura({ documentoId: 'f2' })])).toEqual([])
    expect(provar([saida('pagamento de fatura'), saida('mercado', { id: 2 })])).toEqual([])
    expect(provar([saida('pagamento de fatura', { data: '2026-04-09' })])).toEqual([])
    expect(provar([saida('pagamento de fatura')], [fatura({ vencimento: null })])).toEqual([])
    expect(provar([saida('pagamento de boleto banco c6 s.a.')])).toEqual([])
    expect(provar([saida('pagamento de fatura')], [fatura()], new Set(['f1']))).toEqual([])
  })
})
