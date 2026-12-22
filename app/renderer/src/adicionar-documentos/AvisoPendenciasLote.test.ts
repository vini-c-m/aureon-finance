// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EVENTO_PENDENCIAS_MUDARAM } from '../home/useDecisoesPendentes'
import { enfileirarArquivos, importacaoEmAndamento, INTERVALO_AVISO_LOTE_MS, limparResultadosFinalizados } from './importacao-store'

/**
 *  (pós-homologação 2027): durante um lote, a releitura das pendências sai no máximo uma vez por intervalo e SEMPRE uma última vez ao esvaziar a fila.
 * Fora de lote (um arquivo) continua imediata. Tempo simulado; nenhum arquivo real.
 */
let avisos = 0
let rodada = 0
const contar = () => { avisos += 1 }
const arquivo = (nome: string) => new File([new Uint8Array([1, 2, 3])], nome)

function instalarApi(duracaoMs: number) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    documentos: {
      processarArquivo: vi.fn(async () => {
        await new Promise((r) => setTimeout(r, duracaoMs))
        return { reconhecido: true, modelo: 'banco-a', integridade: { nivel: 'integro', mensagem: '' } }
      })
    }
  }
}
async function ate(fim: () => boolean, passoMs = 250, limiteMs = 600_000) {
  for (let t = 0; t < limiteMs && !fim(); t += passoMs) await vi.advanceTimersByTimeAsync(passoMs)
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.now() + (++rodada) * 3_600_000); avisos = 0; window.addEventListener(EVENTO_PENDENCIAS_MUDARAM, contar) })
afterEach(() => { window.removeEventListener(EVENTO_PENDENCIAS_MUDARAM, contar); limparResultadosFinalizados(); vi.useRealTimers(); delete (window as unknown as { aureon?: unknown }).aureon })

describe('aviso de pendências no lote', () => {
  it('um arquivo (fora de lote): aviso imediato, um só', async () => {
    instalarApi(100)
    enfileirarArquivos([arquivo('a.xlsx')])
    await ate(() => !importacaoEmAndamento())
    expect(avisos).toBe(1)
  })

  it('lote rápido de 5 documentos: o primeiro avisa, os intermediários não, e o último avisa — 2 releituras em vez de 5, nenhuma sobra depois', async () => {
    instalarApi(300)
    enfileirarArquivos(['1', '2', '3', '4', '5'].map((n) => arquivo(`${n}.xlsx`)))
    await ate(() => !importacaoEmAndamento())
    expect(avisos).toBe(2)
    await vi.advanceTimersByTimeAsync(INTERVALO_AVISO_LOTE_MS * 3) // o temporizador pendente foi cancelado no fim
    expect(avisos).toBe(2)
  })

  it('lote lento: no máximo uma releitura por intervalo no meio e uma ao terminar; sempre termina com aviso', async () => {
    instalarApi(5_000)
    enfileirarArquivos(['1', '2', '3', '4', '5', '6'].map((n) => arquivo(`${n}.xlsx`)))
    await ate(() => !importacaoEmAndamento())
    // 30 s de lote: avisos no início, ~a cada 8 s e no fim — bem menos que 6, nunca zero e o último coincide com o fim da fila
    expect(avisos).toBeGreaterThanOrEqual(3)
    expect(avisos).toBeLessThanOrEqual(5)
    const depois = avisos
    await vi.advanceTimersByTimeAsync(INTERVALO_AVISO_LOTE_MS * 3)
    expect(avisos).toBe(depois)
  })
})
