import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { Dpapi, isPlatformSupported } from '@primno/dpapi'
import type { ChaveCifraBase, ChavePrivadaAssinaturaBase, ChavePublicaAssinaturaBase } from './pacote-base-conhecimento.js'

/**
 * Chaves do PUBLICADOR da base de conhecimento (máquina de quem gera o pacote do usuário, E1) — nunca do aplicativo do usuário.
 * Guardadas FORA do repositório, em `%LOCALAPPDATA%\AureonFinancePortfolioDev\base-conhecimento\`:
 * - `cifra.dpapi`              — id + chave AES-256 do conteúdo (protegida por DPAPI, escopo CurrentUser);
 * - `assinatura-privada.dpapi` — id + chave privada Ed25519 (DPAPI);
 * - `assinatura-publica.json`  — id + chave pública Ed25519 (pública por natureza; a etapa de instalação a embute no app).
 *
 * Nunca loga, devolve ou expõe nada além de presente/ausente e sucesso/falha. `protetor` é injetável só para teste sintético.
 */

export interface ProtetorLocal {
  proteger(dados: Uint8Array): Uint8Array
  desproteger(dados: Uint8Array): Uint8Array
}

export const PROTETOR_DPAPI: ProtetorLocal = {
  proteger: (d) => {
    if (!isPlatformSupported) throw new ErroChavesBase('plataforma-nao-suportada')
    return new Uint8Array(Dpapi.protectData(Buffer.from(d), null, 'CurrentUser'))
  },
  desproteger: (d) => {
    if (!isPlatformSupported) throw new ErroChavesBase('plataforma-nao-suportada')
    return new Uint8Array(Dpapi.unprotectData(Buffer.from(d), null, 'CurrentUser'))
  }
}

export type CodigoErroChavesBase = 'sem-localappdata' | 'plataforma-nao-suportada' | 'ja-existem' | 'ausentes' | 'decrypt_failed' | 'formato'

export class ErroChavesBase extends Error {
  constructor(readonly codigo: CodigoErroChavesBase) {
    super(codigo)
    this.name = 'ErroChavesBase'
  }
}

export interface CaminhosChavesBase {
  pasta: string
  cifra: string
  assinaturaPrivada: string
  assinaturaPublica: string
}

export function caminhosChavesBase(env: NodeJS.ProcessEnv = process.env): CaminhosChavesBase {
  const base = env['LOCALAPPDATA']
  if (!base) throw new ErroChavesBase('sem-localappdata')
  const pasta = path.join(base, 'AureonFinancePortfolioDev', 'base-conhecimento')
  return {
    pasta,
    cifra: path.join(pasta, 'cifra.dpapi'),
    assinaturaPrivada: path.join(pasta, 'assinatura-privada.dpapi'),
    assinaturaPublica: path.join(pasta, 'assinatura-publica.json')
  }
}

export function chavesBasePresentes(caminhos: CaminhosChavesBase): { cifra: boolean; assinaturaPrivada: boolean; assinaturaPublica: boolean } {
  return { cifra: existsSync(caminhos.cifra), assinaturaPrivada: existsSync(caminhos.assinaturaPrivada), assinaturaPublica: existsSync(caminhos.assinaturaPublica) }
}

/** Grava as três chaves. Nunca sobrescreve: rotação de chave é decisão explícita futura, não um efeito colateral. */
export function salvarChavesBase(
  caminhos: CaminhosChavesBase,
  chaves: { cifra: ChaveCifraBase; privada: ChavePrivadaAssinaturaBase; publica: ChavePublicaAssinaturaBase },
  protetor: ProtetorLocal = PROTETOR_DPAPI
): void {
  const presentes = chavesBasePresentes(caminhos)
  if (presentes.cifra || presentes.assinaturaPrivada || presentes.assinaturaPublica) throw new ErroChavesBase('ja-existem')
  mkdirSync(caminhos.pasta, { recursive: true })
  const cifra = Buffer.from(JSON.stringify({ id: chaves.cifra.id, chave: Buffer.from(chaves.cifra.chave).toString('base64') }), 'utf8')
  const privada = Buffer.from(JSON.stringify({ id: chaves.privada.id, privada: Buffer.from(chaves.privada.privada).toString('base64') }), 'utf8')
  try {
    writeFileSync(caminhos.cifra, protetor.proteger(cifra), { flag: 'wx' })
    writeFileSync(caminhos.assinaturaPrivada, protetor.proteger(privada), { flag: 'wx' })
    writeFileSync(caminhos.assinaturaPublica, JSON.stringify({ id: chaves.publica.id, publica: Buffer.from(chaves.publica.publica).toString('base64') }), { flag: 'wx' })
  } finally {
    cifra.fill(0)
    privada.fill(0)
  }
}

function lerProtegido(arquivo: string, protetor: ProtetorLocal): Record<string, string> {
  if (!existsSync(arquivo)) throw new ErroChavesBase('ausentes')
  let claro: Uint8Array
  try {
    claro = protetor.desproteger(new Uint8Array(readFileSync(arquivo)))
  } catch {
    throw new ErroChavesBase('decrypt_failed')
  }
  try {
    return JSON.parse(Buffer.from(claro).toString('utf8')) as Record<string, string>
  } catch {
    throw new ErroChavesBase('formato')
  } finally {
    claro.fill(0)
  }
}

const exigirTexto = (v: unknown): string => {
  if (typeof v !== 'string' || v === '') throw new ErroChavesBase('formato')
  return v
}

export function lerChaveCifraBase(caminhos: CaminhosChavesBase, protetor: ProtetorLocal = PROTETOR_DPAPI): ChaveCifraBase {
  const j = lerProtegido(caminhos.cifra, protetor)
  return { id: exigirTexto(j['id']), chave: new Uint8Array(Buffer.from(exigirTexto(j['chave']), 'base64')) }
}

export function lerChavePrivadaAssinaturaBase(caminhos: CaminhosChavesBase, protetor: ProtetorLocal = PROTETOR_DPAPI): ChavePrivadaAssinaturaBase {
  const j = lerProtegido(caminhos.assinaturaPrivada, protetor)
  return { id: exigirTexto(j['id']), privada: new Uint8Array(Buffer.from(exigirTexto(j['privada']), 'base64')) }
}

export function lerChavePublicaAssinaturaBase(caminhos: CaminhosChavesBase): ChavePublicaAssinaturaBase {
  if (!existsSync(caminhos.assinaturaPublica)) throw new ErroChavesBase('ausentes')
  try {
    const j = JSON.parse(readFileSync(caminhos.assinaturaPublica, 'utf8')) as Record<string, string>
    return { id: exigirTexto(j['id']), publica: new Uint8Array(Buffer.from(exigirTexto(j['publica']), 'base64')) }
  } catch (e) {
    if (e instanceof ErroChavesBase) throw e
    throw new ErroChavesBase('formato')
  }
}
