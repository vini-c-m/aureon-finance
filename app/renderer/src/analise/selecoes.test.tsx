import { describe, expect, it } from 'vitest'
import { noIntervalo, selecionarMes } from './selecoes'

describe('Intervalo mensal de seleção direta', () => {
  const marco = { ano: 2026, mes: 3 }, abril = { ano: 2026, mes: 4 }
  it('primeiro clique seleciona; segundo estende sem depender de Shift', () => {
    const inicio = selecionarMes(null, marco)
    expect(inicio).toEqual({ inicio: marco, fim: marco })
    expect(selecionarMes(inicio, abril)).toEqual({ inicio: marco, fim: abril })
  })
  it('ordena o intervalo, inclui os limites e exclui meses externos', () => {
    const intervalo = selecionarMes(selecionarMes(null, abril), marco)!
    expect(noIntervalo(marco, intervalo)).toBe(true)
    expect(noIntervalo(abril, intervalo)).toBe(true)
    expect(noIntervalo({ ano: 2026, mes: 2 }, intervalo)).toBe(false)
  })
  it('repetir mês único desfaz; clicar após intervalo recomeça', () => {
    expect(selecionarMes(selecionarMes(null, marco), marco)).toBeNull()
    expect(selecionarMes({ inicio: marco, fim: abril }, abril)).toEqual({ inicio: abril, fim: abril })
  })
  it('funciona também na passagem de ano', () => {
    const dezembro = { ano: 2025, mes: 12 }
    expect(selecionarMes(selecionarMes(null, marco), dezembro)).toEqual({ inicio: dezembro, fim: marco })
  })
})
