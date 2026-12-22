// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { escolherMesInicial } from './DespesasContexto'

/** O mês inicial de Despesas é o ÚLTIMO mês "Disponível", não o último com qualquer dado. Contratos mensais fictícios. */
const contrato = (parcial: boolean) => ({
  temCobertura: true, movimentacoesNosTotais: 3, competenciaC6Indeterminada: false, competenciaItauIndeterminada: false,
  integridadePromocao: { estado: parcial ? 'incompleta' : 'completa' }, fluxo: { ambiguosQuantidade: 0 },
  vigenciaSantander: { estado: 'sem-conflito', totaisSantanderIndeterminados: false, totaisIncluemDocumentosNaoVigentes: false }
})
const instalar = (ler: (p: { ano: number; mes: number }) => unknown) => { ;(window as unknown as { aureon: unknown }).aureon = { financeiro: { resumoMensal: vi.fn(async (p) => ler(p)) } } }
const MESES = [{ ano: 2026, mes: 2 }, { ano: 2026, mes: 3 }, { ano: 2026, mes: 4 }]

describe('Mês inicial', () => {
  it('pula o mês mais recente PARCIAL e abre no último Disponível', async () => {
    instalar((p) => contrato(p.mes === 4))
    expect(await escolherMesInicial(MESES)).toEqual({ ano: 2026, mes: 3 })
  })
  it('nenhum Disponível ou falha de leitura → o mais recente', async () => {
    instalar(() => contrato(true))
    expect(await escolherMesInicial(MESES)).toEqual({ ano: 2026, mes: 4 })
    instalar(() => { throw new Error('x') })
    expect(await escolherMesInicial(MESES)).toEqual({ ano: 2026, mes: 4 })
    expect(await escolherMesInicial([])).toBeNull()
  })
})
