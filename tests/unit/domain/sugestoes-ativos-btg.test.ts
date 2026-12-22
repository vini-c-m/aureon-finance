import { describe, expect, it } from 'vitest'
import { lerNomeAtivos, sugerirMesAtivos, sugerirMesPorNome, sugerirTitularAtivos } from '../../../app/domain/identificacao-ativos.js'

/** Sugestões só com resposta única; nada é gravado aqui. Nomes fictícios. */
describe('sugestões de titular e mês', () => {
  const nome = lerNomeAtivos('Ativos Fulana 27-02.xls')
  it('titular: um único conhecido com o primeiro nome', () => {
    expect(sugerirTitularAtivos(nome, ['Fulana Sintetica Teste', 'Fulana  Sintetica Teste', 'Beltrano Teste'])).toBe('Fulana Sintetica Teste')
    expect(sugerirTitularAtivos(nome, ['Fulana Sintetica', 'Fulana Outra'])).toBeNull()
    expect(sugerirTitularAtivos(nome, ['Beltrano Teste'])).toBeNull()
    expect(sugerirTitularAtivos(null, ['Fulana Sintetica'])).toBeNull()
  })
  it('mês do nome; ano das outras carteiras ou da importação', () => {
    expect(sugerirMesAtivos(nome, [2025], '2026-03-01T00:00:00Z')).toEqual({ ano: 2025, mes: 2 })
    expect(sugerirMesAtivos(nome, [], '2026-03-01T00:00:00Z')).toEqual({ ano: 2026, mes: 2 })
    expect(sugerirMesAtivos(nome, [], '2026-01-05T00:00:00Z')).toEqual({ ano: 2025, mes: 2 })
    expect(sugerirMesAtivos(nome, [2025, 2026], '2026-03-01T00:00:00Z')).toBeNull()
  })
  it('BTG: só mês por extenso com ano, uma única vez', () => {
    expect(sugerirMesPorNome('BTG Fulana Fev-2026.xlsx')).toEqual({ ano: 2026, mes: 2 })
    expect(sugerirMesPorNome('extrato março 2026.xlsx')).toEqual({ ano: 2026, mes: 3 })
    expect(sugerirMesPorNome('Dezembro_2025.xlsx')).toEqual({ ano: 2025, mes: 12 })
    for (const n of ['Marcia 2026.xlsx', 'BTG 02-2026.xlsx', 'Fev.xlsx', 'Fev-2026 a Mar-2026.xlsx', 'Julieta 2026.xlsx', null]) expect(sugerirMesPorNome(n)).toBeNull()
  })
})
