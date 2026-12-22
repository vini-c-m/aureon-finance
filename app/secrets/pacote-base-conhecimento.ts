import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from 'node:crypto'
import { ESQUEMA_CONTEUDO_BASE, hashConteudoBase, serializarCanonico, validarConteudoBase, type ConteudoBaseConhecimento } from '../domain/base-conhecimento.js'

/**
 * Pacote privado da base de conhecimento (`.aureonpack`, E1). Puro: só `node:crypto`, sem disco, sem Electron, sem log.
 *
 *   [ "AUREONPK" (8) | versão do formato (1) | tamanho do cabeçalho (u32 BE) | cabeçalho JSON canônico |
 *     nonce (12) | tamanho do cifrado (u32 BE) | cifrado | tag GCM (16) | assinatura Ed25519 (64) ]
 *
 * - Cabeçalho PÚBLICO, mas autenticado (é o AAD do GCM e é coberto pela assinatura): formato, versões e os IDENTIFICADORES das chaves.
 *   Os identificadores são aleatórios, gerados junto com cada chave — nunca derivados dela (nada derivado de segredo é exposto).
 *   Nenhuma contagem, nome, data ou hash do conteúdo fica fora da cifra.
 * - Conteúdo: JSON canônico `{ hashConteudo, conteudo }` cifrado com AES-256-GCM (chave de 256 bits entregue SEPARADAMENTE — opção B).
 * - Assinatura Ed25519 sobre tudo o que vem antes dela (cifrar-e-assinar). Ao abrir, a assinatura é verificada ANTES de decifrar: um
 *   pacote de origem desconhecida nunca chega a ser decifrado.
 *
 * Erros carregam só um CÓDIGO — nunca chave, nonce, bytes ou conteúdo.
 */

export const EXTENSAO_PACOTE_BASE = '.aureonpack'
export const VERSAO_FORMATO_PACOTE = 1
export const FORMATO_PACOTE = 'aureon-base-conhecimento'
const MAGIA = Buffer.from('AUREONPK', 'ascii')
const TAMANHO_NONCE = 12
const TAMANHO_TAG = 16
const TAMANHO_ASSINATURA = 64
export const TAMANHO_CHAVE_CIFRA = 32
const TAMANHO_ID_CHAVE = 16
const LIMITE_CABECALHO = 4096

export type CodigoErroPacote =
  | 'chave-invalida'
  | 'formato'
  | 'versao'
  | 'cabecalho'
  | 'assinatura'
  | 'chave-assinatura-desconhecida'
  | 'chave-cifra-incorreta'
  | 'autenticacao'
  | 'integridade'
  | 'esquema'

export class ErroPacoteBase extends Error {
  constructor(readonly codigo: CodigoErroPacote) {
    super(codigo)
    this.name = 'ErroPacoteBase'
  }
}

/** Chave simétrica do conteúdo + identificador aleatório (o identificador vai no cabeçalho; a chave, nunca). */
export interface ChaveCifraBase {
  id: string
  chave: Uint8Array
}

export interface ChavePrivadaAssinaturaBase {
  id: string
  /** PKCS#8 DER. */
  privada: Uint8Array
}

export interface ChavePublicaAssinaturaBase {
  id: string
  /** SPKI DER. Pública: pode ser embutida no aplicativo (etapa de instalação). */
  publica: Uint8Array
}

export interface CabecalhoPacoteBase {
  formato: typeof FORMATO_PACOTE
  versaoFormato: typeof VERSAO_FORMATO_PACOTE
  /** Versão da base (inteiro crescente; a instalação idempotente e o rollback se apoiam nela). */
  versaoBase: number
  esquemaConteudo: typeof ESQUEMA_CONTEUDO_BASE
  cifra: 'AES-256-GCM'
  assinatura: 'Ed25519'
  idChaveCifra: string
  idChaveAssinatura: string
}

export interface PacoteBaseAberto {
  cabecalho: CabecalhoPacoteBase
  conteudo: ConteudoBaseConhecimento
  hashConteudo: string
}

const novoId = () => randomBytes(TAMANHO_ID_CHAVE).toString('hex')
const ID_VALIDO = /^[0-9a-f]{32}$/

export function gerarChaveCifraBase(): ChaveCifraBase {
  return { id: novoId(), chave: new Uint8Array(randomBytes(TAMANHO_CHAVE_CIFRA)) }
}

export function gerarParAssinaturaBase(): { privada: ChavePrivadaAssinaturaBase; publica: ChavePublicaAssinaturaBase } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const id = novoId()
  return {
    privada: { id, privada: new Uint8Array(privateKey.export({ type: 'pkcs8', format: 'der' })) },
    publica: { id, publica: new Uint8Array(publicKey.export({ type: 'spki', format: 'der' })) }
  }
}

function exigirChaveCifra(c: ChaveCifraBase): Buffer {
  if (!c || !ID_VALIDO.test(c.id) || !(c.chave instanceof Uint8Array) || c.chave.length !== TAMANHO_CHAVE_CIFRA) throw new ErroPacoteBase('chave-invalida')
  return Buffer.from(c.chave)
}

function objetoPrivado(c: ChavePrivadaAssinaturaBase): KeyObject {
  if (!c || !ID_VALIDO.test(c.id)) throw new ErroPacoteBase('chave-invalida')
  try {
    const k = createPrivateKey({ key: Buffer.from(c.privada), format: 'der', type: 'pkcs8' })
    if (k.asymmetricKeyType !== 'ed25519') throw new Error('tipo')
    return k
  } catch {
    throw new ErroPacoteBase('chave-invalida')
  }
}

function objetoPublico(c: ChavePublicaAssinaturaBase): KeyObject {
  try {
    const k = createPublicKey({ key: Buffer.from(c.publica), format: 'der', type: 'spki' })
    if (k.asymmetricKeyType !== 'ed25519') throw new Error('tipo')
    return k
  } catch {
    throw new ErroPacoteBase('chave-invalida')
  }
}

const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}

/** Sela (cifra e assina) o conteúdo lógico. Recusa conteúdo inválido (esquema, campo proibido, dado histórico) antes de cifrar. */
export function selarPacoteBase(args: { conteudo: ConteudoBaseConhecimento; versaoBase: number; chaveCifra: ChaveCifraBase; chaveAssinatura: ChavePrivadaAssinaturaBase }): Buffer {
  const { conteudo, versaoBase } = args
  if (!Number.isInteger(versaoBase) || versaoBase < 1) throw new ErroPacoteBase('cabecalho')
  validarConteudoBase(conteudo)
  const chave = exigirChaveCifra(args.chaveCifra)
  const privada = objetoPrivado(args.chaveAssinatura)

  const cabecalho: CabecalhoPacoteBase = {
    formato: FORMATO_PACOTE,
    versaoFormato: VERSAO_FORMATO_PACOTE,
    versaoBase,
    esquemaConteudo: ESQUEMA_CONTEUDO_BASE,
    cifra: 'AES-256-GCM',
    assinatura: 'Ed25519',
    idChaveCifra: args.chaveCifra.id,
    idChaveAssinatura: args.chaveAssinatura.id
  }
  const bytesCabecalho = Buffer.from(serializarCanonico(cabecalho), 'utf8')
  const prefixo = Buffer.concat([MAGIA, Buffer.from([VERSAO_FORMATO_PACOTE]), u32(bytesCabecalho.length), bytesCabecalho])

  const claro = Buffer.from(serializarCanonico({ hashConteudo: hashConteudoBase(conteudo), conteudo }), 'utf8')
  const nonce = randomBytes(TAMANHO_NONCE)
  const cifra = createCipheriv('aes-256-gcm', chave, nonce)
  cifra.setAAD(prefixo)
  const cifrado = Buffer.concat([cifra.update(claro), cifra.final()])
  claro.fill(0)
  const assinado = Buffer.concat([prefixo, nonce, u32(cifrado.length), cifrado, cifra.getAuthTag()])
  return Buffer.concat([assinado, sign(null, assinado, privada)])
}

interface Partes {
  prefixo: Buffer
  cabecalho: CabecalhoPacoteBase
  nonce: Buffer
  cifrado: Buffer
  tag: Buffer
  assinado: Buffer
  assinatura: Buffer
}

function lerCabecalho(bytes: Buffer): CabecalhoPacoteBase {
  let c: unknown
  try {
    c = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new ErroPacoteBase('cabecalho')
  }
  const h = c as Partial<CabecalhoPacoteBase>
  if (
    h === null || typeof h !== 'object' || h.formato !== FORMATO_PACOTE || h.versaoFormato !== VERSAO_FORMATO_PACOTE || h.cifra !== 'AES-256-GCM' ||
    h.assinatura !== 'Ed25519' || !Number.isInteger(h.versaoBase) || (h.versaoBase as number) < 1 || typeof h.idChaveCifra !== 'string' ||
    !ID_VALIDO.test(h.idChaveCifra) || typeof h.idChaveAssinatura !== 'string' || !ID_VALIDO.test(h.idChaveAssinatura)
  ) {
    throw new ErroPacoteBase('cabecalho')
  }
  if (h.esquemaConteudo !== ESQUEMA_CONTEUDO_BASE) throw new ErroPacoteBase('esquema')
  // Só os campos conhecidos: um campo extra no cabeçalho é adulteração ou formato futuro, nunca ignorado em silêncio.
  if (serializarCanonico(h) !== bytes.toString('utf8')) throw new ErroPacoteBase('cabecalho')
  return h as CabecalhoPacoteBase
}

function separar(arquivo: Uint8Array): Partes {
  const buf = Buffer.from(arquivo)
  const minimo = MAGIA.length + 1 + 4 + 2 + TAMANHO_NONCE + 4 + TAMANHO_TAG + TAMANHO_ASSINATURA
  if (buf.length < minimo || !buf.subarray(0, MAGIA.length).equals(MAGIA)) throw new ErroPacoteBase('formato')
  if (buf[MAGIA.length] !== VERSAO_FORMATO_PACOTE) throw new ErroPacoteBase('versao')
  let p = MAGIA.length + 1
  const tamCab = buf.readUInt32BE(p)
  p += 4
  if (tamCab < 2 || tamCab > LIMITE_CABECALHO || p + tamCab > buf.length) throw new ErroPacoteBase('formato')
  const bytesCab = buf.subarray(p, p + tamCab)
  p += tamCab
  const prefixo = buf.subarray(0, p)
  if (p + TAMANHO_NONCE + 4 > buf.length) throw new ErroPacoteBase('formato')
  const nonce = buf.subarray(p, p + TAMANHO_NONCE)
  p += TAMANHO_NONCE
  const tamCifrado = buf.readUInt32BE(p)
  p += 4
  if (p + tamCifrado + TAMANHO_TAG + TAMANHO_ASSINATURA !== buf.length) throw new ErroPacoteBase('formato')
  const cifrado = buf.subarray(p, p + tamCifrado)
  p += tamCifrado
  const tag = buf.subarray(p, p + TAMANHO_TAG)
  p += TAMANHO_TAG
  return { prefixo, cabecalho: lerCabecalho(bytesCab), nonce, cifrado, tag, assinado: buf.subarray(0, p), assinatura: buf.subarray(p) }
}

/**
 * Lê só o cabeçalho público (sem verificar nada): serve para saber QUAL chave pedir (fornecimento separado da chave). Nunca use o
 * resultado como prova de origem — só `abrirPacoteBase` verifica.
 */
export function lerCabecalhoPacoteBase(arquivo: Uint8Array): CabecalhoPacoteBase {
  return separar(arquivo).cabecalho
}

/**
 * Verifica SÓ estrutura e assinatura (sem a chave de cifra, sem decifrar): serve ao publicador para conferir, antes de empacotar o instalador, que o pacote
 * foi assinado por uma das chaves públicas que viajarão com o aplicativo. Devolve o cabeçalho público; qualquer divergência lança.
 */
export function verificarAssinaturaPacoteBase(arquivo: Uint8Array, chavesPublicasConfiaveis: readonly ChavePublicaAssinaturaBase[]): CabecalhoPacoteBase {
  const partes = separar(arquivo)
  const publica = chavesPublicasConfiaveis.find((c) => c.id === partes.cabecalho.idChaveAssinatura)
  if (!publica) throw new ErroPacoteBase('chave-assinatura-desconhecida')
  if (!verify(null, partes.assinado, objetoPublico(publica), partes.assinatura)) throw new ErroPacoteBase('assinatura')
  return partes.cabecalho
}

/**
 * Verifica e abre: estrutura → assinatura (com uma das chaves públicas confiáveis, pelo id) → chave de cifra certa (pelo id) → GCM →
 * esquema e hash do conteúdo recalculado. Qualquer divergência lança, sem conteúdo parcial.
 */
export function abrirPacoteBase(arquivo: Uint8Array, opcoes: { chavesPublicasConfiaveis: readonly ChavePublicaAssinaturaBase[]; chaveCifra: ChaveCifraBase }): PacoteBaseAberto {
  const partes = separar(arquivo)
  const publica = opcoes.chavesPublicasConfiaveis.find((c) => c.id === partes.cabecalho.idChaveAssinatura)
  if (!publica) throw new ErroPacoteBase('chave-assinatura-desconhecida')
  if (!verify(null, partes.assinado, objetoPublico(publica), partes.assinatura)) throw new ErroPacoteBase('assinatura')

  const chave = exigirChaveCifra(opcoes.chaveCifra)
  if (opcoes.chaveCifra.id !== partes.cabecalho.idChaveCifra) throw new ErroPacoteBase('chave-cifra-incorreta')
  let claro: Buffer
  try {
    const decifra = createDecipheriv('aes-256-gcm', chave, partes.nonce)
    decifra.setAAD(partes.prefixo)
    decifra.setAuthTag(partes.tag)
    claro = Buffer.concat([decifra.update(partes.cifrado), decifra.final()])
  } catch {
    throw new ErroPacoteBase('autenticacao')
  }

  let dados: { hashConteudo?: unknown; conteudo?: unknown }
  try {
    dados = JSON.parse(claro.toString('utf8')) as typeof dados
  } catch {
    throw new ErroPacoteBase('integridade')
  } finally {
    claro.fill(0)
  }
  const conteudo = dados.conteudo as ConteudoBaseConhecimento
  if (conteudo === null || typeof conteudo !== 'object' || conteudo.esquema !== ESQUEMA_CONTEUDO_BASE) throw new ErroPacoteBase('esquema')
  try {
    validarConteudoBase(conteudo)
  } catch {
    throw new ErroPacoteBase('integridade')
  }
  const hash = hashConteudoBase(conteudo)
  if (typeof dados.hashConteudo !== 'string' || dados.hashConteudo !== hash) throw new ErroPacoteBase('integridade')
  return { cabecalho: partes.cabecalho, conteudo, hashConteudo: hash }
}
