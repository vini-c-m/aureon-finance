import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

/**
 * Formato da cópia privada dos bytes originais. Puro: só `node:crypto`, sem Electron, sem
 * disco, sem log. AES-256-GCM com nonce aleatório de 96 bits por documento; o hash (identidade documental) entra como dado
 * autenticado adicional, então um arquivo trocado de nome ou de documento falha na autenticação.
 *
 *   [ "AURR" (4) | versão (1) | nonce (12) | texto cifrado (n) | tag GCM (16) ]
 *
 * Erros carregam só um CÓDIGO — nunca bytes, chave, nonce ou conteúdo.
 */
export const VERSAO_CIFRA = 1
const MAGIA = Buffer.from('AURR', 'ascii')
const TAMANHO_NONCE = 12
const TAMANHO_TAG = 16
const TAMANHO_CHAVE = 32
export const SOBRECARGA_CIFRA = MAGIA.length + 1 + TAMANHO_NONCE + TAMANHO_TAG

export type CodigoErroCifra = 'chave-invalida' | 'formato' | 'versao' | 'autenticacao' | 'integridade'

export class ErroCifraRetencao extends Error {
  constructor(readonly codigo: CodigoErroCifra) {
    super(codigo)
    this.name = 'ErroCifraRetencao'
  }
}

export const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

const aad = (documentoId: string) => Buffer.from(`aureon-retencao-v${VERSAO_CIFRA}:${documentoId}`, 'utf8')

function exigirChave(chave: Uint8Array): Buffer {
  if (!(chave instanceof Uint8Array) || chave.length !== TAMANHO_CHAVE) throw new ErroCifraRetencao('chave-invalida')
  return Buffer.from(chave)
}

/** Cifra os bytes ORIGINAIS (nunca decifrados antes) de um documento cujo id é o sha256 deles. */
export function cifrarDocumento(chave: Uint8Array, bytes: Uint8Array, documentoId: string): Buffer {
  const k = exigirChave(chave)
  if (sha256Hex(bytes) !== documentoId) throw new ErroCifraRetencao('integridade')
  const nonce = randomBytes(TAMANHO_NONCE)
  const cifra = createCipheriv('aes-256-gcm', k, nonce)
  cifra.setAAD(aad(documentoId))
  const cifrado = Buffer.concat([cifra.update(bytes), cifra.final()])
  return Buffer.concat([MAGIA, Buffer.from([VERSAO_CIFRA]), nonce, cifrado, cifra.getAuthTag()])
}

/** Decifra e VERIFICA: tag GCM autêntica e sha256 do conteúdo igual ao id. Qualquer divergência lança. */
export function decifrarDocumento(chave: Uint8Array, arquivo: Uint8Array, documentoId: string): Buffer {
  const k = exigirChave(chave)
  const buf = Buffer.from(arquivo)
  if (buf.length <= SOBRECARGA_CIFRA || !buf.subarray(0, MAGIA.length).equals(MAGIA)) throw new ErroCifraRetencao('formato')
  if (buf[MAGIA.length] !== VERSAO_CIFRA) throw new ErroCifraRetencao('versao')
  const inicio = MAGIA.length + 1
  const nonce = buf.subarray(inicio, inicio + TAMANHO_NONCE)
  const tag = buf.subarray(buf.length - TAMANHO_TAG)
  const cifrado = buf.subarray(inicio + TAMANHO_NONCE, buf.length - TAMANHO_TAG)
  let claro: Buffer
  try {
    const decifra = createDecipheriv('aes-256-gcm', k, nonce)
    decifra.setAAD(aad(documentoId))
    decifra.setAuthTag(tag)
    claro = Buffer.concat([decifra.update(cifrado), decifra.final()])
  } catch {
    throw new ErroCifraRetencao('autenticacao')
  }
  if (sha256Hex(claro) !== documentoId) throw new ErroCifraRetencao('integridade')
  return claro
}
