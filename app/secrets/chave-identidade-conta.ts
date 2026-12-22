import { randomBytes } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Resolução da chave da instalação usada para o identificador técnico opaco de
 * conta (HMAC) dos extratos da Conta Corrente BTG (de rendas). A chave vive CIFRADA pelo cofre do SO em
 * arquivo ao lado do banco — nunca no banco de domínio, nunca em claro, nunca
 * logada. O cofre é injetado (o binding real usa safeStorage/DPAPI em
 * `app/main`), o que mantém esta lógica testável sem Electron.
 *
 * Fail-safe do ciclo de vida (nenhuma substituição silenciosa):
 * - arquivo existe e decifra → devolve a chave (reabertura normal);
 * - arquivo existe mas NÃO decifra (outro usuário do SO, corrupção) → `undefined`;
 *   o arquivo nunca é sobrescrito;
 * - arquivo ausente → só gera uma chave nova quando `permitirGerar` (banco SEM
 *   identidade de conta: instalação/banco novo). Com identidade já registrada, a
 *   chave ausente é perda: devolve `undefined` e a ingestão fica bloqueada.
 * Nenhum diagnóstico expõe o conteúdo da chave.
 */
export const NOME_ARQUIVO_CHAVE_INSTALACAO = 'identidade-conta.chave'
export const NOME_ARQUIVO_CHAVE_ROTACIONADA = 'identidade-conta.rotacao.chave'
const NOME_ARQUIVO = NOME_ARQUIVO_CHAVE_INSTALACAO

export interface CofreSegredos {
  disponivel(): boolean
  selar(textoPlano: string): Buffer
  abrir(cifrado: Buffer): string
}

export function resolverChaveIdentidadeConta(opcoes: {
  diretorioDoBanco: string
  permitirGerar: boolean
  cofre: CofreSegredos
  rotacaoAuditada?: boolean
}): Uint8Array | undefined {
  try {
    if (!opcoes.cofre.disponivel()) return undefined
    const caminho = path.join(opcoes.diretorioDoBanco, opcoes.rotacaoAuditada ? NOME_ARQUIVO_CHAVE_ROTACIONADA : NOME_ARQUIVO)
    if (existsSync(caminho)) {
      const chave = new Uint8Array(Buffer.from(opcoes.cofre.abrir(readFileSync(caminho)), 'base64'))
      return chave.length >= 16 ? chave : undefined
    }
    if (opcoes.rotacaoAuditada || !opcoes.permitirGerar) return undefined
    const chave = randomBytes(32)
    mkdirSync(opcoes.diretorioDoBanco, { recursive: true })
    writeFileSync(caminho, opcoes.cofre.selar(chave.toString('base64')))
    return new Uint8Array(chave)
  } catch {
    return undefined
  }
}

/** Preparação explícita: arquivo SEPARADO, cifrado pelo SO, nunca sobrescreve
 * segredo existente. Sem commit da auditoria, o boot ignora este arquivo.
 * Se houver falha parcial, o arquivo é preservado e a operação falha fechada. */
export function prepararChaveRotacionada(opcoes: { diretorioDoBanco: string; cofre: CofreSegredos }): Uint8Array {
  if (!opcoes.cofre.disponivel()) throw new Error('cofre-indisponivel')
  mkdirSync(opcoes.diretorioDoBanco, { recursive: true })
  const arquivo = path.join(opcoes.diretorioDoBanco, NOME_ARQUIVO_CHAVE_ROTACIONADA)
  if (!existsSync(arquivo)) {
    const chave = randomBytes(32)
    try {
      const fd = openSync(arquivo, 'wx')
      try { writeFileSync(fd, opcoes.cofre.selar(chave.toString('base64'))); fsyncSync(fd) } finally { closeSync(fd) }
    } finally { chave.fill(0) }
  }
  const lida = resolverChaveIdentidadeConta({ ...opcoes, permitirGerar: false, rotacaoAuditada: true })
  if (!lida || lida.length !== 32) { lida?.fill(0); throw new Error('chave-preparada-ilegivel') }
  return lida
}
