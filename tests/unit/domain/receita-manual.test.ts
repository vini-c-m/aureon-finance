import { describe, expect, it } from 'vitest'
import {
  derivarCoincidencia,
  elegivelParaSomaFutura,
  encontrarCandidatosExatos,
  refRendaBtg,
  refTransacao,
  ReceitaManualInvalidaError,
  validarChaveSolicitacao,
  validarDadosReceitaManual,
  type CreditoDocumental,
  type DecisaoAtiva,
  type SituacaoFontes
} from '../../../app/domain/receita-manual.js'

const OK: SituacaoFontes = { transacoes: 'consultada', btg: 'consultada' }
const credito = (p: Partial<CreditoDocumental> & { ref: string }): CreditoDocumental => ({
  tipo: 'transacao',
  dataIso: '2026-05-05',
  valorCentavos: 1010,
  documentoFisicoId: 'doc',
  descricao: 'x',
  origem: 'lancamento-santander',
  ...p
})
const RECEITA = { dataRecebimento: '2026-05-05', valorCentavos: 1010 }
const dec = (id: number, candidatoRef: string, tipo: 'vincular' | 'distinto', candidatoTipo: 'transacao' | 'renda-btg' = 'transacao'): DecisaoAtiva => ({ id, candidatoRef, candidatoTipo, tipo })

describe('validarDadosReceitaManual', () => {
  const base = { descricao: '  Salário   de maio ', valorCentavos: 550000, dataRecebimento: '2026-05-05', categoria: 'Receitas', subcategoria: 'Salário' }

  it('normaliza espaços e aceita Salário como CATEGORIA comum (sem tratamento especial)', () => {
    expect(validarDadosReceitaManual(base)).toEqual({ descricao: 'Salário de maio', valorCentavos: 550000, dataRecebimento: '2026-05-05', categoria: 'Receitas', subcategoria: 'Salário' })
    expect(validarDadosReceitaManual({ ...base, categoria: 'Aluguel', subcategoria: undefined }).subcategoria).toBeNull()
    expect(validarDadosReceitaManual({ ...base, subcategoria: '   ' }).subcategoria).toBeNull()
  })

  it('recusa descrição vazia, valor não inteiro/zero/negativo, data inválida e categoria vazia (nunca infere)', () => {
    const campo = (p: Record<string, unknown>) => {
      try {
        validarDadosReceitaManual({ ...base, ...p })
        return null
      } catch (e) {
        return e instanceof ReceitaManualInvalidaError ? e.campo : 'outro'
      }
    }
    expect(campo({ descricao: '  ' })).toBe('descricao')
    expect(campo({ descricao: 'x'.repeat(201) })).toBe('descricao')
    for (const v of [0, -1, 10.5, Number.NaN, '100', undefined]) expect(campo({ valorCentavos: v })).toBe('valor')
    for (const d of ['2026-02-30', '05/05/2026', '2026-5-5', '', undefined]) expect(campo({ dataRecebimento: d })).toBe('data')
    expect(campo({ categoria: '' })).toBe('categoria')
    expect(campo({ subcategoria: 5 })).toBe('subcategoria')
  })

  it('chave de solicitação exige formato seguro', () => {
    expect(validarChaveSolicitacao('cad-2026-05-0001')).toBe('cad-2026-05-0001')
    for (const c of ['curta', 'com espaço aaaaaa', 42, undefined]) expect(() => validarChaveSolicitacao(c)).toThrow(ReceitaManualInvalidaError)
  })
})

describe('encontrarCandidatosExatos', () => {
  it('só data E valor IGUAIS; dois créditos iguais são dois candidatos separados, em ordem determinística; sem fuzzy', () => {
    const creditos = [
      credito({ ref: refTransacao(9) }),
      credito({ ref: refRendaBtg('doc-b', 3), tipo: 'renda-btg' }),
      credito({ ref: refTransacao(2) }),
      credito({ ref: refTransacao(3), valorCentavos: 1011 }), // 1 centavo de diferença
      credito({ ref: refTransacao(4), dataIso: '2026-05-06' }), // 1 dia de diferença
      credito({ ref: refTransacao(5), descricao: 'DESCRIÇÃO COMPLETAMENTE DIFERENTE' }) // igualdade é só data+valor
    ]
    expect(encontrarCandidatosExatos(RECEITA, creditos).map((c) => c.ref)).toEqual(['btg:doc-b:3', 'transacao:2', 'transacao:5', 'transacao:9'])
    expect(encontrarCandidatosExatos(RECEITA, [])).toEqual([])
  })
})

describe('derivarCoincidencia — estados explícitos', () => {
  const a = credito({ ref: 'transacao:1' })
  const b = credito({ ref: 'transacao:2' })

  it('sem candidato (fontes verificadas)', () => {
    expect(derivarCoincidencia([], [], OK).estado).toBe('sem-candidato')
    expect(derivarCoincidencia([], [], { transacoes: 'consultada', btg: 'sem-cobertura' }).estado).toBe('sem-candidato')
  })

  it('candidato sem decisão = pendente; vários candidatos ficam separados e cada um precisa de decisão', () => {
    const r = derivarCoincidencia([a, b], [dec(1, 'transacao:1', 'distinto')], OK)
    expect(r.estado).toBe('pendente-decisao')
    expect(r.candidatos.map((c) => [c.candidato.ref, c.decisao?.tipo ?? null])).toEqual([['transacao:1', 'distinto'], ['transacao:2', null]])
  })

  it('vinculado a um candidato específico (os demais decididos) e confirmado distinto de todos', () => {
    expect(derivarCoincidencia([a, b], [dec(1, 'transacao:1', 'vincular'), dec(2, 'transacao:2', 'distinto')], OK).estado).toBe('vinculado-documental')
    expect(derivarCoincidencia([a, b], [dec(1, 'transacao:1', 'distinto'), dec(2, 'transacao:2', 'distinto')], OK).estado).toBe('confirmado-distinto')
    // vincular a um enquanto o outro segue sem decisão: NÃO está resolvido.
    expect(derivarCoincidencia([a, b], [dec(1, 'transacao:1', 'vincular')], OK).estado).toBe('pendente-decisao')
  })

  it('fonte não verificada = verificacao-indisponivel (nunca sem-candidato); decisão dessa fonte fica SUSPENSA, não obsoleta', () => {
    for (const fontes of [
      { transacoes: 'incerta', btg: 'consultada' },
      { transacoes: 'consultada', btg: 'identidade-bloqueada' },
      { transacoes: 'consultada', btg: 'falha' }
    ] as SituacaoFontes[]) {
      const r = derivarCoincidencia([], [dec(7, 'btg:doc:1', 'vincular', 'renda-btg'), dec(8, 'transacao:1', 'vincular')], fontes)
      expect(r.estado).toBe('verificacao-indisponivel')
    }
    const suspensa = derivarCoincidencia([], [dec(7, 'btg:doc:1', 'vincular', 'renda-btg')], { transacoes: 'consultada', btg: 'identidade-bloqueada' })
    expect(suspensa.decisoesObsoletas).toEqual([]) // BTG ilegível: não se invalida
  })

  it('decisão cujo candidato sumiu com a fonte VERIFICADA é obsoleta (documento perdeu vigência)', () => {
    const r = derivarCoincidencia([a], [dec(1, 'transacao:1', 'vincular'), dec(2, 'btg:doc:1', 'vincular', 'renda-btg')], OK)
    expect(r.decisoesObsoletas).toEqual([2])
    expect(r.estado).toBe('vinculado-documental')
  })
})

describe('elegivelParaSomaFutura — contrato: nenhum estado pendente soma silenciosamente', () => {
  it('só ATIVA com sem-candidato ou confirmado-distinto', () => {
    expect(elegivelParaSomaFutura('ativa', 'sem-candidato')).toBe(true)
    expect(elegivelParaSomaFutura('ativa', 'confirmado-distinto')).toBe(true)
    for (const e of ['pendente-decisao', 'vinculado-documental', 'verificacao-indisponivel'] as const) expect(elegivelParaSomaFutura('ativa', e)).toBe(false)
    for (const e of ['sem-candidato', 'confirmado-distinto'] as const) expect(elegivelParaSomaFutura('cancelada', e)).toBe(false)
  })
})
