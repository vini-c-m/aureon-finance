import { parentPort, workerData } from 'node:worker_threads'
import { lerC6NoProprioProcesso } from '../ingestion/c6/ler-desbloqueado.js'

/** Uma leitura por worker, que termina em seguida. Nunca recebe senha. Erro inesperado encerra o worker: quem chama repete no processo principal. */
const { bytesProtegidos, bytesDecifrados } = workerData as { bytesProtegidos: Uint8Array; bytesDecifrados: Uint8Array }
void lerC6NoProprioProcesso(bytesProtegidos, bytesDecifrados).then((leitura) => parentPort!.postMessage({ leitura }))
