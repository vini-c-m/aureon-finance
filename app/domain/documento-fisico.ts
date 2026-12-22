import { createHash } from 'node:crypto'

/**
 * DocumentoFisico é identificado pelos bytes do documento, nunca pelo nome
 * do arquivo ou caminho.
 * Reapresentar os mesmos bytes produz sempre o mesmo id — a única garantia
 * desta F1-B; deduplicação/idempotência documental fica para incremento
 * próprio.
 */
export interface DocumentoFisico {
  id: string
}

export function identificarDocumentoFisico(bytes: Uint8Array): DocumentoFisico {
  return { id: createHash('sha256').update(bytes).digest('hex') }
}
