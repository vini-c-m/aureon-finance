import { EventEmitter } from 'node:events'
import { Worker } from 'node:worker_threads'
import { describe, expect, it, vi } from 'vitest'
import { OcrJobManager, type WorkerOcrLike } from '../../../app/main/ocr-job-manager.js'
import type { ResultadoOcrItau } from '../../../app/ingestion/itau-ocr/contrato.js'

/** Worker falso: `terminate` emite 'exit' ≠ 0 como o worker real, antes de resolver. */
class WorkerFalso extends EventEmitter {
  readonly mensagens: Array<Record<string, unknown>> = []
  encerrado = false
  postMessage(mensagem: unknown) { this.mensagens.push(mensagem as Record<string, unknown>) }
  async terminate() {
    this.encerrado = true
    this.emit('exit', 1)
    return 1
  }
}

const resultado: ResultadoOcrItau = {
  documentoFisicoId: 'b'.repeat(64), paginas: 1, paginasVazias: [], linhasDocumentais: 0, lancamentosAtuais: 0,
  classificacoes: { A: 0, B: 0, C: 0 }, vencimento: null, totalImpressoCentavos: null, linhas: []
}
const recursos = { workerPath: '', corePath: '', langPath: '' }
const esperar = () => new Promise<void>((r) => setTimeout(r, 0))

function criar() {
  const workers: WorkerFalso[] = []
  const manager = new OcrJobManager(recursos, vi.fn(), 10_000, () => { const w = new WorkerFalso(); workers.push(w); return w as unknown as WorkerOcrLike })
  return { manager, workers }
}

describe('OcrJobManager — recuperação após falha do worker', () => {
  it('worker morre no meio do job: o job falha, um worker novo é criado UMA vez e o item da fila roda nele', async () => {
    const { manager, workers } = criar()
    const primeiro = manager.iniciar(new Uint8Array([1]))
    const segundo = manager.iniciar(new Uint8Array([2]))
    const rejeicao = expect(primeiro.concluido).rejects.toThrow('falha-worker')
    workers[0]!.emit('error')
    await rejeicao
    await esperar()
    expect(workers).toHaveLength(2) // o 'exit' provocado pela própria reposição não cria um terceiro
    expect(workers[1]!.mensagens.filter((m) => m.tipo === 'executar')).toHaveLength(1)
    workers[1]!.emit('message', { tipo: 'resultado', jobId: segundo.jobId, resultado })
    await expect(segundo.concluido).resolves.toBe(resultado)
    await manager.encerrar()
  })

  it('worker morre ocioso (exit ≠ 0 sem job): é reposto, e o próximo documento não espera o tempo-limite', async () => {
    const { manager, workers } = criar()
    workers[0]!.emit('exit', 1)
    await esperar()
    expect(workers).toHaveLength(2)
    const job = manager.iniciar(new Uint8Array([3]))
    expect(workers[1]!.mensagens.filter((m) => m.tipo === 'executar')).toHaveLength(1)
    expect(workers[0]!.mensagens.filter((m) => m.tipo === 'executar')).toHaveLength(0)
    workers[1]!.emit('message', { tipo: 'resultado', jobId: job.jobId, resultado })
    await expect(job.concluido).resolves.toBe(resultado)
    await manager.encerrar()
  })

  it('documento enviado durante a reposição só é despachado ao worker novo', async () => {
    const { manager, workers } = criar()
    const primeiro = manager.iniciar(new Uint8Array([1]))
    const rejeicao = expect(primeiro.concluido).rejects.toThrow('falha-worker')
    workers[0]!.emit('error')
    const durante = manager.iniciar(new Uint8Array([9]))
    expect(workers[0]!.mensagens.filter((m) => m.tipo === 'executar')).toHaveLength(1) // só o primeiro, nunca o do meio da reposição
    await rejeicao
    await esperar()
    expect(workers[1]!.mensagens.filter((m) => m.tipo === 'executar')).toHaveLength(1)
    workers[1]!.emit('message', { tipo: 'resultado', jobId: durante.jobId, resultado })
    await expect(durante.concluido).resolves.toBe(resultado)
    await manager.encerrar()
  })

  it('eventos de um worker já substituído não afetam o job do worker novo', async () => {
    const { manager, workers } = criar()
    const primeiro = manager.iniciar(new Uint8Array([1]))
    const rejeicao = expect(primeiro.concluido).rejects.toThrow('falha-worker')
    workers[0]!.emit('error')
    await rejeicao
    await esperar()
    const novo = manager.iniciar(new Uint8Array([2]))
    workers[0]!.emit('error')
    workers[0]!.emit('exit', 1)
    await esperar()
    expect(workers).toHaveLength(2)
    workers[1]!.emit('message', { tipo: 'resultado', jobId: novo.jobId, resultado })
    await expect(novo.concluido).resolves.toBe(resultado)
    await manager.encerrar()
  })

  it('encerrar não recria worker nem deixa job pendente', async () => {
    const { manager, workers } = criar()
    const job = manager.iniciar(new Uint8Array([1]))
    const rejeicao = expect(job.concluido).rejects.toThrow('cancelado')
    await manager.encerrar()
    await rejeicao
    await esperar()
    expect(workers).toHaveLength(1)
  })

  it('estouro do tempo-limite rejeita o job e recompõe o worker', async () => {
    vi.useFakeTimers()
    try {
      const workers: WorkerFalso[] = []
      const manager = new OcrJobManager(recursos, vi.fn(), 1_000, () => { const w = new WorkerFalso(); workers.push(w); return w as unknown as WorkerOcrLike })
      const job = manager.iniciar(new Uint8Array([1]))
      const rejeicao = expect(job.concluido).rejects.toThrow('tempo-excedido')
      await vi.advanceTimersByTimeAsync(1_100)
      await rejeicao
      expect(workers).toHaveLength(2)
      await manager.encerrar()
    } finally {
      vi.useRealTimers()
    }
  })

  it('worker de verdade (worker_threads): morte no meio do job e morte ociosa são repostas e o job seguinte roda no worker novo', async () => {
    // Worker real: responde "resultado" a 'executar' e, se o payload for [1], encerra o processo do worker com código 1 (morte súbita).
    const codigo = `
      const { parentPort } = require('node:worker_threads')
      parentPort.on('message', (m) => {
        if (m.tipo !== 'executar') return
        if (m.bytes[0] === 1) process.exit(1)
        parentPort.postMessage({ tipo: 'resultado', jobId: m.jobId, resultado: ${JSON.stringify(resultado)} })
      })`
    let criados = 0
    const manager = new OcrJobManager(recursos, vi.fn(), 10_000, () => { criados++; return new Worker(codigo, { eval: true }) as unknown as WorkerOcrLike })
    const morto = manager.iniciar(new Uint8Array([1]))
    const seguinte = manager.iniciar(new Uint8Array([2]))
    await expect(morto.concluido).rejects.toThrow('falha-worker')
    await expect(seguinte.concluido).resolves.toMatchObject({ paginas: 1 })
    expect(criados).toBe(2)
    await manager.encerrar()
  }, 20_000)
})
