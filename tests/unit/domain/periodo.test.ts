import { describe, expect, it } from 'vitest'
import { determinarPeriodo, mesAnterior, mesSeguinte, periodosIguais, resolverPeriodoEntidade, periodoPorVencimentoDocumento } from '../../../app/domain/periodo.js'

describe('periodo — determinarPeriodo (V1 UX premium, fundação de período)', () => {
  it('deriva ano/mês de uma data ISO completa', () => {
    expect(determinarPeriodo('2026-03-10')).toEqual({ ano: 2026, mes: 3 })
  })

  it('mês de dois dígitos vira número (janeiro = 1, não "01")', () => {
    expect(determinarPeriodo('2026-01-31')).toEqual({ ano: 2026, mes: 1 })
  })

  it('dezembro', () => {
    expect(determinarPeriodo('2026-12-01')).toEqual({ ano: 2026, mes: 12 })
  })

  it('data "dd/mm" sem ano (Itaú Fatura) nunca é aceita — null, nunca inventa ano', () => {
    expect(determinarPeriodo('03/06')).toBeNull()
  })

  it('texto vazio ou não reconhecido — null', () => {
    expect(determinarPeriodo('')).toBeNull()
    expect(determinarPeriodo('sem data')).toBeNull()
  })
})

describe('periodo — resolverPeriodoEntidade (Fase 1, contexto de consulta por domínio)', () => {
  it('lancamento-banco-a: usa data da transação (payload.data)', () => {
    expect(resolverPeriodoEntidade('lancamento-banco-a', { data: '2026-03-02' })).toEqual({ ano: 2026, mes: 3 })
  })

  it('lancamento-santander: usa data da transação (payload.data)', () => {
    expect(resolverPeriodoEntidade('lancamento-santander', { data: '2026-04-01' })).toEqual({ ano: 2026, mes: 4 })
  })

  it('lancamento-c6 (extrato): usa payload.dataPrincipal, nunca dataContabil', () => {
    expect(
      resolverPeriodoEntidade('lancamento-c6', { dataPrincipal: '2026-03-10', dataContabil: '2026-03-11' })
    ).toEqual({ ano: 2026, mes: 3 })
  })

  it('lancamento-fatura-c6: usa payload.data (data da compra) — não é "competência da fatura", que o parser não extrai hoje', () => {
    expect(resolverPeriodoEntidade('lancamento-fatura-c6', { data: '2026-03-05' })).toEqual({ ano: 2026, mes: 3 })
  })

  it('lancamento-fatura-itau: payload.data em "dd/mm" sem ano nunca vira período (evidência incompatível, nunca ano inventado)', () => {
    expect(resolverPeriodoEntidade('lancamento-fatura-itau', { data: '05/03' })).toBeNull()
  })

  it('lancamento-fatura-itau: quando a data já é ISO completa (ex.: golden com ano resolvido a montante), resolve normalmente', () => {
    expect(resolverPeriodoEntidade('lancamento-fatura-itau', { data: '2026-03-05' })).toEqual({ ano: 2026, mes: 3 })
  })

  it('posicao-xp: usa data-base patrimonial (payload.dataPosicao) — única fonte que prova essa data por posição', () => {
    expect(resolverPeriodoEntidade('posicao-xp', { dataPosicao: '2026-02-28' })).toEqual({ ano: 2026, mes: 2 })
  })

  it('posicao-btg: sempre null — nenhuma data de posição extraída hoje', () => {
    expect(resolverPeriodoEntidade('posicao-btg', { codigoAtivo: 'AAAA3' })).toBeNull()
  })

  it('posicao-ativos: sempre null — nenhuma data no payload', () => {
    expect(resolverPeriodoEntidade('posicao-ativos', { ativo: 'X' })).toBeNull()
  })

  it('receita-btg: sempre null MESMO quando dataLiquidacao existe — é liquidação agendada/futura, nunca evento observado no mês', () => {
    expect(resolverPeriodoEntidade('receita-btg', { dataLiquidacao: '2026-03-15' })).toBeNull()
    expect(resolverPeriodoEntidade('receita-btg', { dataLiquidacao: null })).toBeNull()
  })

  it('tipo desconhecido: null, nunca lança e nunca aproxima', () => {
    expect(resolverPeriodoEntidade('formato-nunca-visto', { data: '2026-03-01' })).toBeNull()
  })

  it('campo de data ausente do payload: null, nunca lança', () => {
    expect(resolverPeriodoEntidade('lancamento-banco-a', {})).toBeNull()
  })

  it('nunca usa confirmado_em/data de importação como substituto — resolverPeriodoEntidade não recebe nem aceita esse campo', () => {
    // prova estrutural: passar um campo `confirmadoEm`/`dataImportacao` no payload não influencia o resultado,
    // porque a função só lê os campos de evidência documental mapeados por tipo.
    expect(
      resolverPeriodoEntidade('lancamento-banco-a', { data: '2026-03-02', confirmadoEm: '2026-09-16T00:00:00.000Z' })
    ).toEqual({ ano: 2026, mes: 3 })
  })
})

describe('periodo — mesAnterior/mesSeguinte/periodosIguais (Fase 2 — Financeiro mensal)', () => {
  it('mesAnterior dentro do mesmo ano', () => {
    expect(mesAnterior({ ano: 2026, mes: 3 })).toEqual({ ano: 2026, mes: 2 })
  })

  it('mesAnterior de janeiro cai em dezembro do ano anterior', () => {
    expect(mesAnterior({ ano: 2026, mes: 1 })).toEqual({ ano: 2025, mes: 12 })
  })

  it('mesSeguinte dentro do mesmo ano', () => {
    expect(mesSeguinte({ ano: 2026, mes: 3 })).toEqual({ ano: 2026, mes: 4 })
  })

  it('mesSeguinte de dezembro cai em janeiro do ano seguinte', () => {
    expect(mesSeguinte({ ano: 2026, mes: 12 })).toEqual({ ano: 2027, mes: 1 })
  })

  it('mesSeguinte(mesAnterior(p)) volta ao período original, mesmo na virada de ano', () => {
    const dezembro = { ano: 2025, mes: 12 }
    expect(mesSeguinte(mesAnterior({ ano: 2026, mes: 1 }))).toEqual({ ano: 2026, mes: 1 })
    expect(mesAnterior(mesSeguinte(dezembro))).toEqual(dezembro)
  })

  it('periodosIguais compara ano e mês, nunca referência de objeto', () => {
    expect(periodosIguais({ ano: 2026, mes: 3 }, { ano: 2026, mes: 3 })).toBe(true)
    expect(periodosIguais({ ano: 2026, mes: 3 }, { ano: 2026, mes: 4 })).toBe(false)
    expect(periodosIguais({ ano: 2025, mes: 12 }, { ano: 2026, mes: 12 })).toBe(false)
  })
})

describe('periodoPorVencimentoDocumento (D2 — mês da fatura pelo vencimento impresso)', () => {
  it('usa o mês do vencimento dd/mm/aaaa', () => {
    expect(periodoPorVencimentoDocumento('15/04/2026')).toEqual({ ano: 2026, mes: 4 })
    expect(periodoPorVencimentoDocumento('05/01/2027')).toEqual({ ano: 2027, mes: 1 })
  })
  it('data inexistente, formato diferente ou ausência: null, nunca aproximado', () => {
    expect(periodoPorVencimentoDocumento('31/02/2026')).toBeNull()
    expect(periodoPorVencimentoDocumento('2026-04-15')).toBeNull()
    expect(periodoPorVencimentoDocumento('15/4/2026')).toBeNull()
    expect(periodoPorVencimentoDocumento(null)).toBeNull()
    expect(periodoPorVencimentoDocumento(undefined)).toBeNull()
  })
})
