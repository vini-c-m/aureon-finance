// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { RevisaoLoteIpc } from '../../../application/ipc-contract'
import { avisarClassificacaoMudou, EVENTO_PENDENCIAS_MUDARAM } from '../home/useDecisoesPendentes'
import { usePendenciasDados } from './usePendenciasDados'

/**
 * O cabeçalho da lista de pendências (gavetas) e a Central usam este carregador. Uma decisão tomada FORA dele (revisão em lote / PIX material) precisa
 * atualizar a contagem na hora; o aviso que o próprio carregador emite não pode disparar uma releitura em laço.
 */
const lote = (materiais: number): RevisaoLoteIpc =>
  ({ estado: 'ok', resumo: { total: 6, comCategoria: 0, soPeloTipo: 0, resolvidas: 0, pendentes: 6, foraDeGrupo: 0, metaResolvidas: 5, faltam: 5, decisoesEstimadas: 1, movimentosEmGrupos: 2, pixTedMateriais: { quantidade: materiais, valor: materiais > 0 ? '6000.00' : '0.00' } }, grupos: [], lotes: [] }) as unknown as RevisaoLoteIpc

function configurar() {
  const obter = vi.fn(async () => lote(1))
  const resumo = vi.fn(async () => ({ necessitaDecisao: 0, grupos: [] }))
  ;(window as unknown as { aureon: unknown }).aureon = {
    pendencias: { resumo },
    revisaoLote: { obter },
    patrimonio: { documentosComCompetenciaPendente: vi.fn(async () => []) },
    home: { resumo: vi.fn(async () => ({ movimentacoesSemFinalidade: 0 })) }
  }
  return { obter, resumo }
}

describe('usePendenciasDados', () => {
  it('decisão em lote confirmada em outra seção: a contagem de "precisa de você" relê na hora', async () => {
    const { obter } = configurar()
    const { result } = renderHook(() => usePendenciasDados())
    await waitFor(() => expect(result.current.carregando).toBe(false))
    expect(result.current.todas.decisoes.find((d) => d.fonte === 'pixTedMaterial')?.quantidade).toBe(1)

    obter.mockImplementation(async () => lote(0)) // o banco registrou a decisão
    act(() => avisarClassificacaoMudou())
    await waitFor(() => expect(result.current.todas.decisoes.find((d) => d.fonte === 'pixTedMaterial')).toBeUndefined())
    expect(result.current.todas.total).toBe(0)
  })

  it('o aviso emitido pelo próprio carregador (aposAcao) não provoca releitura em laço', async () => {
    const { resumo } = configurar()
    const avisos = vi.fn()
    window.addEventListener(EVENTO_PENDENCIAS_MUDARAM, avisos)
    try {
      const { result } = renderHook(() => usePendenciasDados())
      await waitFor(() => expect(result.current.carregando).toBe(false))
      expect(resumo).toHaveBeenCalledTimes(1)
      await act(async () => { await result.current.aposAcao() })
      expect(avisos).toHaveBeenCalledTimes(1)
      await new Promise((r) => setTimeout(r, 30))
      expect(resumo).toHaveBeenCalledTimes(2) // a releitura da ação, e só ela
    } finally {
      window.removeEventListener(EVENTO_PENDENCIAS_MUDARAM, avisos)
    }
  })

  it('avisos em rajada durante uma leitura não abrem leituras em paralelo: a leitura em voo termina e roda mais uma vez', async () => {
    const { resumo } = configurar()
    const { result } = renderHook(() => usePendenciasDados())
    await waitFor(() => expect(result.current.carregando).toBe(false))
    act(() => { avisarClassificacaoMudou(); avisarClassificacaoMudou(); avisarClassificacaoMudou() })
    await waitFor(() => expect(result.current.carregando).toBe(false))
    await new Promise((r) => setTimeout(r, 30))
    expect(resumo.mock.calls.length).toBeLessThanOrEqual(3) // inicial + 1 em voo + 1 repetição
  })
})
