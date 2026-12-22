import { Worker } from 'node:worker_threads'
import type { LeituraC6 } from '../ingestion/c6/ler-desbloqueado.js'

/**
 * Um worker por pedido, que termina ao responder. REJEITA só por falha do próprio worker — quem chama repete no processo principal, como antes: falha de infraestrutura nunca vira
 * "senha incorreta" nem "documento não reconhecido". O erro original não sai daqui (poderia citar conteúdo do documento).
 */
function pedirAoWorker<T>(caminhoWorker: string, dados: object): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(caminhoWorker, { workerData: dados })
    worker.once('message', (m: T) => { resolve(m); void worker.terminate() })
    worker.once('error', () => reject(new Error('worker-c6-falhou')))
    worker.once('exit', () => reject(new Error('worker-c6-encerrou-sem-resposta'))) // depois de 'message' não tem efeito
  })
}

/** Decifragem (300 mil SHA-512 síncronos) fora do processo principal, para a janela continuar respondendo. Resolve com os bytes ou `null` (senha não abre). */
export function decifrarEmWorker(caminhoWorker: string): (bytes: Uint8Array, senha: string) => Promise<Uint8Array | null> {
  return async (bytes, senha) => (await pedirAoWorker<{ decifrado: Uint8Array | null }>(caminhoWorker, { bytes, senha })).decifrado
}

/** Leitura do documento já aberto fora do processo principal: é lá que o `exceljs` é carregado. */
export function lerC6EmWorker(caminhoWorker: string): (bytesProtegidos: Uint8Array, bytesDecifrados: Uint8Array) => Promise<LeituraC6> {
  return async (bytesProtegidos, bytesDecifrados) => (await pedirAoWorker<{ leitura: LeituraC6 }>(caminhoWorker, { bytesProtegidos, bytesDecifrados })).leitura
}
