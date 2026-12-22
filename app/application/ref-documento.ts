import { createHash } from 'node:crypto'

/**
 * Referência OPACA de um documento para as listas de movimentações: derivada do id do documento (hash do arquivo), mas nunca o próprio hash. A tela casa
 * movimentação e documento por esta referência; as ações (revisar/excluir) continuam recebendo o identificador que a lista de documentos já expõe.
 */
export const refDocumento = (documentoFisicoId: string): string => 'd' + createHash('sha256').update('aureon-ref-documento|' + documentoFisicoId).digest('hex').slice(0, 24)
