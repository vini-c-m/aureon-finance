import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { OcrJobManager, type WorkerOcrLike } from '../../../app/main/ocr-job-manager.js'
import type { ResultadoOcrItau } from '../../../app/ingestion/itau-ocr/contrato.js'

class WorkerFalso extends EventEmitter {
  readonly mensagens: Array<Record<string, unknown>> = []
  postMessage(mensagem: unknown) { this.mensagens.push(mensagem as Record<string, unknown>) }
  async terminate() { return 0 }
}

const resultado: ResultadoOcrItau = {
  documentoFisicoId: 'a'.repeat(64),
  paginas: 1,
  paginasVazias: [],
  linhasDocumentais: 0,
  lancamentosAtuais: 0,
  classificacoes: { A: 0, B: 0, C: 0 },
  vencimento: null,
  totalImpressoCentavos: null,
  linhas: []
}

describe('OcrJobManager', () => {
  it('mantém concorrência unitária, reutiliza o worker e cancela item ainda na fila', async () => {
    const worker = new WorkerFalso()
    const manager = new OcrJobManager({ workerPath: '', corePath: '', langPath: '' }, vi.fn(), 10_000, () => worker as unknown as WorkerOcrLike)
    const primeiro = manager.iniciar(new Uint8Array([1]))
    const segundo = manager.iniciar(new Uint8Array([2]))
    const rejeicaoSegundo = expect(segundo.concluido).rejects.toThrow('cancelado')
    expect(worker.mensagens.filter((m) => m.tipo === 'executar')).toHaveLength(1)
    expect(manager.cancelar(segundo.jobId)).toBe(true)
    await rejeicaoSegundo

    worker.emit('message', { tipo: 'resultado', jobId: primeiro.jobId, resultado })
    await expect(primeiro.concluido).resolves.toBe(resultado)
    expect(worker.mensagens.filter((m) => m.tipo === 'executar')).toHaveLength(1)
    await manager.encerrar()
  })

  it('encaminha cancelamento seguro do job ativo ao worker', async () => {
    const worker = new WorkerFalso()
    const manager = new OcrJobManager({ workerPath: '', corePath: '', langPath: '' }, vi.fn(), 10_000, () => worker as unknown as WorkerOcrLike)
    const job = manager.iniciar(new Uint8Array([1]))
    const rejeicao = expect(job.concluido).rejects.toThrow('cancelado')
    expect(manager.cancelar(job.jobId)).toBe(true)
    expect(worker.mensagens).toContainEqual({ tipo: 'cancelar', jobId: job.jobId })
    worker.emit('message', { tipo: 'erro', jobId: job.jobId, codigo: 'cancelado' })
    await rejeicao
    await manager.encerrar()
  })
})
