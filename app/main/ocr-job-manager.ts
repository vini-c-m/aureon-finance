import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import type { ResultadoOcrItau } from '../ingestion/itau-ocr/contrato.js'
import type { ProgressoOcr } from '../ingestion/itau-ocr/pipeline.js'
import type { CaminhosRecursosOcr } from './ocr-recursos.js'

export interface WorkerOcrLike {
  on(evento: 'message', listener: (mensagem: { tipo: string; jobId: string; evento?: ProgressoOcr; resultado?: ResultadoOcrItau; codigo?: string }) => void): this
  on(evento: 'error', listener: () => void): this
  on(evento: 'exit', listener: (codigo: number) => void): this
  postMessage(mensagem: unknown): void
  terminate(): Promise<number>
}

interface JobFila {
  id: string
  bytes: Uint8Array
  resolver: (resultado: ResultadoOcrItau) => void
  rejeitar: (erro: Error) => void
}

export class OcrJobManager {
  private worker: WorkerOcrLike
  private fila: JobFila[] = []
  private atual: JobFila | null = null
  private timeout: NodeJS.Timeout | null = null
  private reiniciando = false
  private encerrado = false

  constructor(
    private readonly recursos: CaminhosRecursosOcr,
    private readonly onProgresso: (jobId: string, evento: ProgressoOcr) => void,
    private readonly limiteMs = 15 * 60_000,
    private readonly workerFactory?: () => WorkerOcrLike
  ) {
    this.worker = this.criarWorker()
  }

  private criarWorker(): WorkerOcrLike {
    const worker: WorkerOcrLike = this.workerFactory?.() ?? new Worker(path.join(__dirname, 'ocr-worker.js'), { workerData: this.recursos })
    worker.on('message', (mensagem: { tipo: string; jobId: string; evento?: ProgressoOcr; resultado?: ResultadoOcrItau; codigo?: string }) => {
      if (mensagem.tipo === 'progresso' && mensagem.evento) {
        this.onProgresso(mensagem.jobId, mensagem.evento)
        return
      }
      if (!this.atual || this.atual.id !== mensagem.jobId) return
      if (mensagem.tipo === 'resultado' && mensagem.resultado) this.finalizarAtual(null, mensagem.resultado)
      else if (mensagem.tipo === 'erro') this.finalizarAtual(new Error(mensagem.codigo ?? 'falha-ocr'))
    })
    // Só o worker vigente conta: o encerramento deliberado de um worker descartado (ou já substituído) também emite 'exit' ≠ 0 e não pode
    // derrubar o job do worker novo nem criar um segundo worker. Morte inesperada com o worker ocioso também é reposta, para que o
    // próximo documento não fique esperando um worker morto até o tempo-limite.
    worker.on('error', () => { if (worker === this.worker) this.reiniciarAposFalha('falha-worker') })
    worker.on('exit', (codigo) => {
      if (codigo !== 0 && worker === this.worker && !this.encerrado) this.reiniciarAposFalha('falha-worker')
    })
    return worker
  }

  iniciar(bytes: Uint8Array): { jobId: string; concluido: Promise<ResultadoOcrItau> } {
    const id = randomUUID()
    let resolver!: (resultado: ResultadoOcrItau) => void
    let rejeitar!: (erro: Error) => void
    const concluido = new Promise<ResultadoOcrItau>((resolve, reject) => { resolver = resolve; rejeitar = reject })
    this.fila.push({ id, bytes: bytes.slice(), resolver, rejeitar })
    this.despachar()
    return { jobId: id, concluido }
  }

  cancelar(jobId: string): boolean {
    const indice = this.fila.findIndex((j) => j.id === jobId)
    if (indice >= 0) {
      const [job] = this.fila.splice(indice, 1)
      job!.rejeitar(new Error('cancelado'))
      return true
    }
    if (this.atual?.id === jobId) {
      this.worker.postMessage({ tipo: 'cancelar', jobId })
      return true
    }
    return false
  }

  private despachar(): void {
    if (this.atual || this.reiniciando || this.encerrado || this.fila.length === 0) return
    this.atual = this.fila.shift()!
    this.timeout = setTimeout(() => this.reiniciarAposFalha('tempo-excedido'), this.limiteMs)
    this.worker.postMessage({ tipo: 'executar', jobId: this.atual.id, bytes: this.atual.bytes })
  }

  private finalizarAtual(erro: Error | null, resultado?: ResultadoOcrItau): void {
    if (!this.atual) return
    if (this.timeout) clearTimeout(this.timeout)
    const job = this.atual
    this.atual = null
    this.timeout = null
    if (erro) job.rejeitar(erro)
    else job.resolver(resultado!)
    this.despachar()
  }

  private reiniciarAposFalha(codigo: string): void {
    if (this.reiniciando) return
    this.reiniciando = true
    const atual = this.atual
    this.atual = null
    if (this.timeout) clearTimeout(this.timeout)
    this.timeout = null
    if (atual) atual.rejeitar(new Error(codigo))
    void this.worker.terminate().finally(() => {
      this.reiniciando = false
      if (this.encerrado) return
      this.worker = this.criarWorker()
      this.despachar()
    })
  }

  async encerrar(): Promise<void> {
    this.encerrado = true
    if (this.timeout) clearTimeout(this.timeout)
    for (const job of this.fila.splice(0)) job.rejeitar(new Error('cancelado'))
    if (this.atual) this.atual.rejeitar(new Error('cancelado'))
    this.atual = null
    await this.worker.terminate()
  }
}
