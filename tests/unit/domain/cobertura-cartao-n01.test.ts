import { describe, expect, it } from 'vitest'
import { calcularCandidatasPagamentoFatura, coberturaDosPagamentos, emissorDoPagamento, situacaoDoPagamento, type FaturaParaConciliar, type PagamentoParaConciliar, type VinculoAtivo } from '../../../app/domain/conciliacao-pagamento-fatura.js'

/** . Valores sintéticos. */
const BOLETO_ITAU = 'pagamento de boleto outros bancos itau unibanco holding s.a.'
const CARTAO_BCE = 'pagamento cartao credito bce'
const pag = (id: number, centavos: number, data: string, textoNormalizado: string, origemTipo = 'lancamento-santander'): PagamentoParaConciliar => ({ id, data, centavos, origemTipo, textoNormalizado })
const fat = (documentoId: string, emissor: FaturaParaConciliar['emissor'], comprasCentavos: number, vencimento: string | null): FaturaParaConciliar => ({ documentoId, emissor, lancamentos: 3, comprasCentavos, liquidoCentavos: comprasCentavos, vencimento })

function cobrir(ps: PagamentoParaConciliar[], fs: FaturaParaConciliar[], vinculos: Record<number, VinculoAtivo> = {}, mes: (f: FaturaParaConciliar) => { ano: number; mes: number } | null = () => null) {
  const cands = calcularCandidatasPagamentoFatura(ps, fs)
  const disp = new Set(fs.map((f) => f.documentoId))
  return coberturaDosPagamentos(ps.map((p) => {
    const candidatas = cands.filter((c) => c.pagamentoId === p.id)
    const v = vinculos[p.id] ?? null
    return { pagamento: p, candidatas, faturaVinculadaId: v?.faturaDocumentoId ?? null, situacao: situacaoDoPagamento(v, candidatas, disp) }
  }), fs, mes)
}
const tipo = (r: ReturnType<typeof cobrir>, id: number) => r.get(id)!.cobertura

describe('emissor do pagamento', () => {
  it('vem do beneficiário; o banco do extrato só vale quando o texto não nomeia outro', () => {
    expect(emissorDoPagamento(pag(1, 1, '2026-02-02', BOLETO_ITAU))).toBe('itau')
    expect(emissorDoPagamento(pag(1, 1, '2026-04-01', 'itau unibanco holding s.a.', 'lancamento-c6'))).toBe('itau')
    expect(emissorDoPagamento(pag(1, 1, '2026-02-02', CARTAO_BCE))).toBe('santander')
    expect(emissorDoPagamento(pag(1, 1, '2026-02-02', 'pgto fat cartao c6', 'lancamento-c6'))).toBe('c6')
    expect(emissorDoPagamento(pag(1, 1, '2026-02-02', 'outro texto', 'lancamento-banco-a'))).toBeNull()
  })
})

describe('cobertura dos pagamentos', () => {
  it('boleto ao Itaú pago pelo Santander não é coberto por fatura Santander', () => {
    expect(tipo(cobrir([pag(1, 100000, '2026-02-02', BOLETO_ITAU)], [fat('visa', 'santander', 5000, '2026-02-10')]), 1)).toBe('sem-detalhamento')
  })

  it('valor exato com a fatura do emissor certo é detalhado, mesmo pago por outro banco', () => {
    expect(tipo(cobrir([pag(1, 100000, '2026-03-02', BOLETO_ITAU)], [fat('itau', 'itau', 100000, '2026-03-01')]), 1)).toBe('detalhado')
  })

  it('uma fatura cobre um só pagamento: a Visa paga não cobre também a Master', () => {
    const r = cobrir([pag(1, 5000, '2026-02-02', CARTAO_BCE), pag(2, 300000, '2026-02-18', CARTAO_BCE)], [fat('visa', 'santander', 5000, '2026-02-05')])
    expect(tipo(r, 1)).toBe('detalhado')
    expect(r.get(2)).toEqual({ cobertura: 'sem-detalhamento', semDetalheCentavos: 300000 })
  })

  it('fatura aberta do mesmo emissor e outro valor: a conferir, sem somar', () => {
    const r = cobrir([pag(1, 5000, '2026-03-10', 'pgto', 'lancamento-c6')], [fat('c6', 'c6', 9999, '2026-03-15')])
    expect(r.get(1)).toEqual({ cobertura: 'a-conferir', semDetalheCentavos: 0 })
  })

  it('valor igual fora da janela do vencimento não cobre', () => {
    expect(tipo(cobrir([pag(1, 5000, '2026-02-02', CARTAO_BCE)], [fat('visa', 'santander', 5000, '2026-06-05')]), 1)).toBe('sem-detalhamento')
  })

  it('fatura sem período conhecido nunca deixa o pagamento somar', () => {
    expect(tipo(cobrir([pag(1, 5000, '2026-02-02', CARTAO_BCE)], [fat('s', 'santander', 9999, null)]), 1)).toBe('a-conferir')
  })

  it('vínculo com leitura parcial: só a diferença fica sem detalhe', () => {
    const r = cobrir([pag(1, 10000, '2026-03-10', 'pgto', 'lancamento-c6')], [fat('c6', 'c6', 7000, '2026-03-15')], { 1: { decisao: 'vinculada', faturaDocumentoId: 'c6' } })
    expect(r.get(1)).toEqual({ cobertura: 'detalhado', semDetalheCentavos: 3000 })
  })

  it('declarada como não importada: sem detalhe, e a fatura fica livre', () => {
    const r = cobrir([pag(1, 5000, '2026-03-10', 'pgto', 'lancamento-c6')], [fat('c6', 'c6', 5000, '2026-03-15')], { 1: { decisao: 'fatura-nao-importada', faturaDocumentoId: null } })
    expect(r.get(1)).toEqual({ cobertura: 'sem-detalhamento', semDetalheCentavos: 5000 })
  })

  it('pagamentos recorrentes de mesmo valor casam cada um com a fatura do seu mês, em qualquer ordem', () => {
    const ps = [pag(1, 5000, '2026-02-02', CARTAO_BCE), pag(2, 5000, '2026-03-02', CARTAO_BCE)]
    const fs = [fat('mar', 'santander', 5000, '2026-03-05'), fat('fev', 'santander', 5000, '2026-02-05')]
    for (const [a, b] of [[ps, fs], [[...ps].reverse(), [...fs].reverse()]] as const) {
      const r = cobrir([...a], [...b])
      expect([tipo(r, 1), tipo(r, 2)]).toEqual(['detalhado', 'detalhado'])
    }
  })

  it('cenário equivalente ao auditado: 10 detalhados, 8 sem detalhe, nenhuma fatura sobra', () => {
    const faturas: FaturaParaConciliar[] = []
    const pagamentos: PagamentoParaConciliar[] = []
    for (let i = 0; i < 10; i++) {
      const emissor = (['itau', 'santander', 'c6'] as const)[i % 3]!
      const texto = emissor === 'itau' ? BOLETO_ITAU : emissor === 'santander' ? CARTAO_BCE : 'pgto fat cartao c6'
      faturas.push(fat(`f${i}`, emissor, 10000 + i, `2026-0${(i % 3) + 2}-10`))
      pagamentos.push(pag(i + 1, 10000 + i, `2026-0${(i % 3) + 2}-08`, texto, emissor === 'c6' ? 'lancamento-c6' : 'lancamento-santander'))
    }
    for (let i = 0; i < 8; i++) pagamentos.push(pag(100 + i, 777000 + i, `2026-0${(i % 5) + 2}-20`, i % 2 ? BOLETO_ITAU : 'banco c6 s.a.'))
    const r = cobrir(pagamentos, faturas)
    expect([...r.values()].filter((x) => x.cobertura === 'detalhado')).toHaveLength(10)
    expect([...r.values()].filter((x) => x.cobertura === 'sem-detalhamento')).toHaveLength(8)
    expect([...r.values()].filter((x) => x.cobertura === 'a-conferir')).toHaveLength(0)
  })
})
