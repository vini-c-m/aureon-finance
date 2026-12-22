import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import type { CofreSegredos } from '../../app/secrets/chave-identidade-conta.js'

/** Simula dois contextos de SO distintos, com autenticação real no teste.
 * Produção usa exclusivamente safeStorage. Chave de teste só em memória. */
export function cofreAutenticado(): CofreSegredos {
  const segredo = randomBytes(32)
  return {
    disponivel: () => true,
    selar(texto) {
      const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', segredo, iv)
      const bytes = Buffer.concat([c.update(texto, 'utf8'), c.final()])
      return Buffer.concat([iv, c.getAuthTag(), bytes])
    },
    abrir(bytes) {
      const c = createDecipheriv('aes-256-gcm', segredo, bytes.subarray(0, 12))
      c.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([c.update(bytes.subarray(28)), c.final()]).toString('utf8')
    }
  }
}
