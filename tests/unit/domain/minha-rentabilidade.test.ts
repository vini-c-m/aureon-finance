import { describe, expect, it } from 'vitest'
import { calcularMinhaRentabilidade } from '../../../app/domain/minha-rentabilidade.js'
import type { GrupoRetornoInformado, ValoresFundoInformado } from '../../../app/domain/retorno-informado.js'

/** Minha Rentabilidade: só com prova (sem fluxo no mês + confere com o retorno publicado). Tudo sintético. */
const valores = (o: { ini: number | null; fim: number; pub: number | null; apl?: number | null; res?: number | null }): ValoresFundoInformado => ({
  mes: { fundo: o.pub, benchmark: 1 },
  ano: { fundo: null, benchmark: null },
  dozeMeses: { fundo: null, benchmark: null },
  posicao: { saldoAnterior: o.ini, variacaoNominal: 0, saldoLiquido: o.fim, dataReferencia: '2026-03-31' },
  aplicacoesLiquidas: o.apl ?? null,
  resgatesLiquidos: o.res ?? null
})
const fundo = (nome: string, v: ValoresFundoInformado | null, divergente = false) => ({ nomeFundo: nome, benchmark: 'CDI', divergente, valores: v, porEmissao: [] })
const grupo = (competencia: string, fundos: GrupoRetornoInformado['fundos'], contaId = 'c1'): GrupoRetornoInformado => ({
  contaId,
  contaMascarada: '•••123',
  competencia,
  periodoInicio: `${competencia}-01`,
  periodoFim: `${competencia}-28`,
  emissoes: [],
  fundos
})
const meses = (g: GrupoRetornoInformado[]) => calcularMinhaRentabilidade(g)[0]!.meses

describe('Minha Rentabilidade — fundo calculável', () => {
  it('sem fluxo e conferindo com o publicado: calcula (saldo final − inicial) / inicial, em centavos exatos', () => {
    const [m] = meses([grupo('2026-03', [fundo('A', valores({ ini: 1000, fim: 1011, pub: 1.1 }))])])
    expect(m).toMatchObject({ estado: 'calculada', saldoInicialCentavos: 100000, saldoFinalCentavos: 101100, ganhoCentavos: 1100 })
    expect(m!.estado === 'calculada' && m!.percentual).toBeCloseTo(1.1, 10)
  })

  it('carteira = soma dos centavos de TODOS os fundos (ponderada pelo saldo inicial, não média simples)', () => {
    const [m] = meses([grupo('2026-03', [fundo('A', valores({ ini: 1000, fim: 1010, pub: 1 })), fundo('B', valores({ ini: 9000, fim: 9180, pub: 2 }))])])
    // ganhos 10 + 180 = 190 sobre 10.000 = 1,9% (a média simples dos fundos seria 1,5%)
    expect(m!.estado === 'calculada' && m!.percentual).toBeCloseTo(1.9, 10)
  })

  it('tolera só o arredondamento do publicado (2 casas): 1,0949 confere com 1,09; 1,12 não confere com 1,09', () => {
    expect(meses([grupo('2026-03', [fundo('A', valores({ ini: 10000, fim: 10109.49, pub: 1.09 }))])])[0]!.estado).toBe('calculada')
    const [m] = meses([grupo('2026-03', [fundo('A', valores({ ini: 10000, fim: 10112, pub: 1.09 }))])])
    expect(m).toMatchObject({ estado: 'indisponivel', motivos: [{ motivo: 'nao-confere-com-publicado', quantidade: 1 }] })
  })
})

describe('Minha Rentabilidade — histórico/dados incompletos: indisponível, nunca valor fictício', () => {
  const motivo = (v: ValoresFundoInformado | null, divergente = false) => {
    const [m] = meses([grupo('2026-03', [fundo('A', v, divergente)])])
    expect(m!.estado).toBe('indisponivel')
    return m!.estado === 'indisponivel' ? m!.motivos[0]!.motivo : null
  }

  it.each([
    ['sem saldo inicial', valores({ ini: null, fim: 1010, pub: 1 }), 'sem-saldo-inicial'],
    ['saldo inicial zero', valores({ ini: 0, fim: 1010, pub: 1 }), 'saldo-inicial-nao-positivo'],
    ['sem retorno publicado para conferir', valores({ ini: 1000, fim: 1010, pub: null }), 'sem-retorno-publicado'],
    ['aplicação no mês (sem datas)', valores({ ini: 1000, fim: 1510, pub: 1, apl: 500 }), 'fluxo-no-mes'],
    ['resgate no mês (sem datas)', valores({ ini: 1000, fim: 510, pub: 1, res: 500 }), 'fluxo-no-mes']
  ])('%s', (_n, v, esperado) => {
    expect(motivo(v)).toBe(esperado)
  })

  it('emissões divergentes e fundo sem posição', () => {
    expect(motivo(null, true)).toBe('emissoes-divergentes')
    expect(motivo({ ...valores({ ini: 1000, fim: 1010, pub: 1 }), posicao: null })).toBe('sem-posicao')
  })

  it('um fundo indisponível torna a carteira do mês indisponível (cobertura parcial nunca vira número)', () => {
    const [m] = meses([grupo('2026-03', [fundo('A', valores({ ini: 1000, fim: 1010, pub: 1 })), fundo('B', valores({ ini: 500, fim: 800, pub: 1, apl: 290 }))])])
    expect(m).toMatchObject({ estado: 'indisponivel' })
    expect(m!.fundos.filter((f) => f.estado === 'calculada')).toHaveLength(1) // o fundo A segue visível no detalhe
  })

  it('documento sem fundos não vira 0%', () => {
    expect(meses([grupo('2026-03', [])])[0]).toMatchObject({ estado: 'indisponivel', motivos: [{ motivo: 'sem-fundos' }] })
  })

  it('fundo com saldo no mês anterior que sumiu do documento (resgate total?) torna o mês indisponível', () => {
    const r = meses([
      grupo('2026-02', [fundo('A', valores({ ini: 900, fim: 1000, pub: 11.11 })), fundo('B', valores({ ini: 900, fim: 2000, pub: 122.22 }))]),
      grupo('2026-03', [fundo('A', valores({ ini: 1000, fim: 1010, pub: 1 }))])
    ])
    expect(r[1]).toMatchObject({ estado: 'indisponivel', motivos: [{ motivo: 'fundo-do-mes-anterior-ausente', quantidade: 1 }] })
  })

  it('o fundo ausente só é verificado contra o mês imediatamente anterior (com lacuna, não há comparação)', () => {
    const r = meses([
      grupo('2026-01', [fundo('A', valores({ ini: 900, fim: 1000, pub: 11.11 })), fundo('B', valores({ ini: 900, fim: 2000, pub: 122.22 }))]),
      grupo('2026-03', [fundo('A', valores({ ini: 1000, fim: 1010, pub: 1 }))])
    ])
    expect(r[1]!.estado).toBe('calculada')
  })
})

describe('Minha Rentabilidade — acumulado no ano', () => {
  const ok = (competencia: string, ini: number, fim: number, pub: number) => grupo(competencia, [fundo('A', valores({ ini, fim, pub }))])

  it('encadeia (1+r) de meses seguidos; começar em janeiro marca o acumulado como do ano inteiro', () => {
    const r = meses([ok('2026-01', 1000, 1010, 1), ok('2026-02', 1010, 1030.2, 2)])
    const a = r[1]!.acumuladoNoAno!
    expect(a).toMatchObject({ desde: '2026-01', ate: '2026-02', meses: 2, inicioEmJaneiro: true })
    expect(a.percentual).toBeCloseTo((1.01 * 1.02 - 1) * 100, 8)
  })

  it('lacuna interrompe a cadeia: não atravessa o mês faltante e declara histórico incompleto', () => {
    const r = meses([ok('2026-01', 1000, 1010, 1), ok('2026-03', 1010, 1020.1, 1)])
    expect(r[1]!.acumuladoNoAno).toMatchObject({ desde: '2026-03', meses: 1, inicioEmJaneiro: false })
  })

  it('mês indisponível no meio quebra a cadeia; ano novo não herda o ano anterior', () => {
    const r = meses([
      ok('2025-12', 1000, 1010, 1),
      ok('2026-01', 1010, 1020.1, 1),
      grupo('2026-02', [fundo('A', valores({ ini: 1020.1, fim: 1100, pub: 1, apl: 70 }))]),
      ok('2026-03', 1100, 1111, 1)
    ])
    expect(r[1]!.acumuladoNoAno).toMatchObject({ desde: '2026-01', meses: 1, inicioEmJaneiro: true })
    expect(r[2]!.acumuladoNoAno).toBeNull()
    expect(r[3]!.acumuladoNoAno).toMatchObject({ desde: '2026-03', meses: 1, inicioEmJaneiro: false })
  })
})

describe('Minha Rentabilidade — contas independentes', () => {
  it('nunca mistura fundos de contas distintas', () => {
    const r = calcularMinhaRentabilidade([
      grupo('2026-03', [fundo('A', valores({ ini: 1000, fim: 1010, pub: 1 }))], 'c1'),
      grupo('2026-03', [fundo('A', valores({ ini: 1000, fim: 1050, pub: 5 }))], 'c2')
    ])
    expect(r).toHaveLength(2)
    expect(r.map((c) => (c.meses[0]!.estado === 'calculada' ? c.meses[0]!.percentual : null)).sort()).toEqual([1, 5])
  })
})
