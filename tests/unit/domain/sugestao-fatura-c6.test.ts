import { describe, expect, it } from 'vitest'
import { sugerirMesFaturaC6 } from '../../../app/domain/escopo-fatura.js'

/** A sugestão só existe quando há uma única resposta; nunca decide sozinha. */
const base = { periodoParcial: '03-10', vencimento: null, vencimentosProvados: [] as string[], valoresCentavos: [5000], saidas: [] as Array<{ data: string; centavos: number }> }

describe('sugerirMesFaturaC6', () => {
  it('vencimento já derivado no arquivo é a sugestão', () => {
    expect(sugerirMesFaturaC6({ ...base, vencimento: '2026-03-10' })).toEqual({ ano: 2026, mes: 3, origem: 'vencimento' })
  })
  it('sequência: o único ano em que o mês é vizinho de uma fatura provada', () => {
    expect(sugerirMesFaturaC6({ ...base, vencimentosProvados: ['2026-02-10'] })).toEqual({ ano: 2026, mes: 3, origem: 'sequencia' })
    expect(sugerirMesFaturaC6({ ...base, periodoParcial: '01-10', vencimentosProvados: ['2025-12-10'] })).toEqual({ ano: 2026, mes: 1, origem: 'sequencia' })
  })
  it('sequência não repete um mês já provado, e dois anos possíveis não sugerem nada', () => {
    expect(sugerirMesFaturaC6({ ...base, vencimentosProvados: ['2026-02-10', '2026-03-10'] })).toBeNull()
    expect(sugerirMesFaturaC6({ ...base, vencimentosProvados: ['2026-02-10', '2025-04-10'] })).toBeNull()
  })
  it('pagamento: valor exato perto do vencimento em um único ano', () => {
    expect(sugerirMesFaturaC6({ ...base, saidas: [{ data: '2026-03-12', centavos: 5000 }] })).toEqual({ ano: 2026, mes: 3, origem: 'pagamento' })
    expect(sugerirMesFaturaC6({ ...base, saidas: [{ data: '2026-03-12', centavos: 4999 }] })).toBeNull()
    expect(sugerirMesFaturaC6({ ...base, saidas: [{ data: '2026-03-25', centavos: 5000 }] })).toBeNull()
    expect(sugerirMesFaturaC6({ ...base, saidas: [{ data: '2026-03-12', centavos: 5000 }, { data: '2025-03-09', centavos: 5000 }] })).toBeNull()
  })
  it('sem dia/mês na aba, sem sugestão', () => {
    expect(sugerirMesFaturaC6({ ...base, periodoParcial: null, saidas: [{ data: '2026-03-12', centavos: 5000 }] })).toBeNull()
  })
})
