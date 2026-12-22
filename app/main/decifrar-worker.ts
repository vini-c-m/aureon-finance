import { parentPort, workerData } from 'node:worker_threads'
import { officeCrypto } from '../ingestion/shared/bibliotecas.js'

/**
 * Uma decifragem por worker, que termina em seguida: a senha existe aqui só durante a tentativa. Devolve os bytes ou `null` (senha que não abre ou arquivo corrompido — a biblioteca
 * não distingue). Nunca registra nem devolve a senha ou o erro.
 */
const { bytes, senha } = workerData as { bytes: Uint8Array; senha: string }
void officeCrypto()
  .decrypt(Buffer.from(bytes), { password: senha })
  .then((b) => new Uint8Array(b), () => null)
  .then((decifrado) => parentPort!.postMessage({ decifrado }))
