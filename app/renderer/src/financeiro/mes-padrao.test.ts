// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { FinanceiroMensalIpc } from '../../../application/ipc-contract'
import { resumoFinanceiro } from '../insights/insights-fixture'
import { escolherMesInicialCompleto, escolherMesPelasLeituras, MESES_EXAMINADOS } from './mes-padrao'

/**
 * Abre no último mês COMPLETO (mesma regra da Retrospectiva), com fallback coerente. Contratos mensais fictícios; hoje = 04/11/2026 (todos os meses de teste
 * já encerraram).
 */
const HOJE = new Date(2026, 10, 4)
const FONTES_OK = { noMes: ['Banco do Brasil (conta)'], naBase: ['Banco do Brasil (conta)'], ausentesNoMes: [] as string[] }
const mes = (m: number) => ({ ano: 2026, mes: m })
const completo = (m: number): FinanceiroMensalIpc => resumoFinanceiro({ periodo: mes(m), fontesDoMes: FONTES_OK })
// julho: só o C6 — a cobertura é "Disponível", mas faltam fontes esperadas (BB, Santander): é PRÉVIA, não completo
const soC6 = (m: number): FinanceiroMensalIpc => resumoFinanceiro({ periodo: mes(m), fontesDoMes: { noMes: ['C6 (cartão)'], naBase: ['C6 (cartão)', 'Banco do Brasil (conta)'], ausentesNoMes: ['Banco do Brasil (conta)'] } })

const lista = (leituras: Record<number, FinanceiroMensalIpc | 'erro' | undefined>) => Object.keys(leituras).map(Number).sort((a, b) => b - a).map((m) => ({ periodo: mes(m), leitura: leituras[m] }))

describe('escolherMesPelasLeituras (regra pura)', () => {
  it('pula o mês recente parcial e escolhe o último COMPLETO (caso de campo: julho só com o C6, abril completo)', () => {
    const r = escolherMesPelasLeituras(lista({ 7: soC6(7), 6: soC6(6), 5: soC6(5), 4: completo(4), 3: completo(3) }), HOJE)
    expect(r).toEqual({ tipo: 'completo', periodo: mes(4) })
  })

  it('o mês mais recente já completo é o escolhido', () => {
    expect(escolherMesPelasLeituras(lista({ 5: completo(5), 4: completo(4) }), HOJE)).toEqual({ tipo: 'completo', periodo: mes(5) })
  })

  it('nenhum completo: o último com cobertura Disponível (mesmo parcial de fontes); marca o tipo como "disponivel"', () => {
    const r = escolherMesPelasLeituras(lista({ 7: soC6(7), 6: soC6(6) }), HOJE)
    expect(r).toEqual({ tipo: 'disponivel', periodo: mes(7) })
  })

  it('nenhum Disponível: o mais recente, sem inventar', () => {
    const sem = (m: number) => resumoFinanceiro({ periodo: mes(m), temCobertura: false })
    expect(escolherMesPelasLeituras(lista({ 7: sem(7), 6: sem(6) }), HOJE)).toEqual({ tipo: 'recente', periodo: mes(7) })
  })

  it('leitura de um mês mais recente ainda pendente: ainda não decide (nunca mostra um mês provisório que depois muda)', () => {
    expect(escolherMesPelasLeituras(lista({ 7: undefined, 4: completo(4) }), HOJE)).toBeNull()
    expect(escolherMesPelasLeituras(lista({ 7: soC6(7), 6: undefined, 4: completo(4) }), HOJE)).toBeNull()
    // já decidido pelo prefixo lido: o que ainda falta (mais antigo) não muda nada
    expect(escolherMesPelasLeituras(lista({ 7: soC6(7), 5: completo(5), 4: undefined }), HOJE)).toEqual({ tipo: 'completo', periodo: mes(5) })
  })

  it('falha de leitura: o mais recente (nada é presumido)', () => {
    expect(escolherMesPelasLeituras(lista({ 7: 'erro', 4: completo(4) }), HOJE)).toEqual({ tipo: 'recente', periodo: mes(7) })
  })

  it('sem meses: nada', () => {
    expect(escolherMesPelasLeituras([], HOJE)).toBeNull()
  })

  it('mês que ainda não terminou nunca é "completo"', () => {
    const outubro = resumoFinanceiro({ periodo: { ano: 2026, mes: 11 }, fontesDoMes: FONTES_OK })
    expect(escolherMesPelasLeituras([{ periodo: { ano: 2026, mes: 11 }, leitura: outubro }, { periodo: mes(10), leitura: completo(10) }], HOJE)).toEqual({ tipo: 'completo', periodo: mes(10) })
  })
})

describe('escolherMesInicialCompleto (leitura sob demanda)', () => {
  it('para no primeiro mês completo (não lê os mais antigos)', async () => {
    const leituras: Record<number, FinanceiroMensalIpc> = { 7: soC6(7), 6: soC6(6), 5: completo(5), 4: completo(4) }
    const ler = vi.fn(async (p: { ano: number; mes: number }) => leituras[p.mes]!)
    const r = await escolherMesInicialCompleto([mes(4), mes(5), mes(6), mes(7)], ler, HOJE)
    expect(r).toEqual({ tipo: 'completo', periodo: mes(5) })
    expect(ler).toHaveBeenCalledTimes(3) // 7, 6, 5
  })

  it(`examina no máximo ${MESES_EXAMINADOS} meses`, async () => {
    const meses = Array.from({ length: 12 }, (_, i) => mes(i + 1))
    const ler = vi.fn(async (p: { ano: number; mes: number }) => soC6(p.mes))
    await escolherMesInicialCompleto(meses, ler, HOJE)
    expect(ler).toHaveBeenCalledTimes(MESES_EXAMINADOS)
  })

  it('o resultado não depende da velocidade das leituras (computador lento = mesmo mês)', async () => {
    vi.useFakeTimers()
    try {
      const leituras: Record<number, FinanceiroMensalIpc> = { 7: soC6(7), 6: soC6(6), 5: completo(5) }
      const ler = vi.fn((p: { ano: number; mes: number }) => new Promise<FinanceiroMensalIpc>((resolver) => setTimeout(() => resolver(leituras[p.mes]!), 5_000)))
      const pendente = escolherMesInicialCompleto([mes(5), mes(6), mes(7)], ler, HOJE)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(await pendente).toEqual({ tipo: 'completo', periodo: mes(5) })
    } finally {
      vi.useRealTimers()
    }
  })

  it('falha de leitura: o mais recente', async () => {
    const ler = vi.fn(async () => {
      throw new Error('x')
    })
    expect(await escolherMesInicialCompleto([mes(3), mes(4)], ler, HOJE)).toEqual({ tipo: 'recente', periodo: mes(4) })
  })
})
