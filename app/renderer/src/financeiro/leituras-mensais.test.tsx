import { describe, expect, it, vi } from 'vitest'
import type { FinanceiroMensalIpc } from '../../../application/ipc-contract'
import { criarLeitorMensal, estadoMensal } from './leituras-mensais'

// Somente sinais de apresentação do DTO; não substitui testes de cálculo financeiro.
const dto = {
  temCobertura: true, movimentacoesNosTotais: 2,
  integridadePromocao: { estado: 'completa' },
  vigenciaSantander: { estado: 'sem-extrato-santander', totaisSantanderIndeterminados: false, totaisIncluemDocumentosNaoVigentes: false },
  competenciaC6Indeterminada: false, competenciaItauIndeterminada: false,
  fluxo: { ambiguosQuantidade: 0 }
} as FinanceiroMensalIpc

describe('Leituras mensais: cache isolado, sem novo contrato agregado', () => {
  it('série e seleção compartilham a mesma promessa; outras visitas não a reutilizam', async () => {
    const consultar = vi.fn().mockResolvedValue(dto), p = { ano: 2026, mes: 3 }
    const ler = criarLeitorMensal(consultar)
    expect(ler(p)).toBe(ler(p))
    await ler(p)
    expect(consultar).toHaveBeenCalledTimes(1)
    await criarLeitorMensal(consultar)(p)
    expect(consultar).toHaveBeenCalledTimes(2)
  })
  it('falha não fica congelada no cache e não é convertida em zero', async () => {
    const consultar = vi.fn().mockRejectedValueOnce(new Error('leitura indisponível')).mockResolvedValue(dto)
    const ler = criarLeitorMensal(consultar), p = { ano: 2026, mes: 3 }
    await expect(ler(p)).rejects.toThrow('leitura indisponível')
    expect(await ler(p)).toBe(dto)
    expect(consultar).toHaveBeenCalledTimes(2)
  })
})
describe('Estado de apresentação mensal', () => {
  it('não promete completude documental só por haver números disponíveis', () => expect(estadoMensal(dto)).toBe('Disponível'))
  it('ausência real de cobertura é distinta de indeterminação', () => {
    expect(estadoMensal({ ...dto, temCobertura: false })).toBe('Sem cobertura')
    expect(estadoMensal({ ...dto, temCobertura: false, movimentacoesNosTotais: 0, competenciaC6Indeterminada: true })).toBe('Indeterminado')
  })
  it('retém parcialidade e não altera valores do DTO', () => {
    const parcial = { ...dto, competenciaItauIndeterminada: true }
    const antes = JSON.stringify(parcial)
    expect(estadoMensal(parcial)).toBe('Parcial')
    expect(JSON.stringify(parcial)).toBe(antes)
    expect(estadoMensal({ ...dto, integridadePromocao: { estado: 'indeterminada' } })).toBe('Indeterminado')
  })
})
