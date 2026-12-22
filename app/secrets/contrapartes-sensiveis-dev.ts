import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { caminhoSegredo } from './caminhos-segredos.js'
import { Dpapi, isPlatformSupported } from '@primno/dpapi'
import { lerCredencialDpapi } from './credencial-dpapi-dev.js'
import { normalizarPalavraChave } from '../domain/taxonomia.js'

/**
 * Contrapartes sensíveis (conhecimento do usuário): nomes
 * isolados que, tratados como keyword de merchant comum, gerariam falso
 * positivo de categorização (`contraparte_divergente`, ver
 * `reconciliarRegras` em `app/domain/taxonomia.ts`). Mesmo mecanismo de
 * desenvolvimento das demais credenciais/identidades DPAPI
 * (`credencial-dpapi-dev.ts`, `identidade-propria-dev.ts`): arquivo local
 * cifrado por DPAPI (escopo CurrentUser), cadastrado uma única vez fora do
 * app, NUNCA commitado, nunca hardcoded em código/comentário/teste. Conteúdo
 * esperado: uma contraparte por linha (nome como aparece no histórico real
 * do usuário).
 *
 * Ausência do arquivo é o caso normal (a maioria dos ambientes de
 * desenvolvimento/teste não tem esse dado do usuário) — devolve lista
 * vazia, nunca erro: sem contraparte configurada, a 3ª passada de
 * `reconciliarRegras` simplesmente nunca protege nenhuma chave isolada
 * (mesmo comportamento de antes desta proteção existir).
 */

export function caminhoContrapartesSensiveisDev(): string | null {
  return caminhoSegredo('contrapartes-sensiveis.dpapi', process.env)
}

export function lerContrapartesSensiveisDev(caminhoArquivo: string): readonly string[] {
  const resultado = lerCredencialDpapi(caminhoArquivo)
  if (!resultado.presente) return []
  return resultado.senha
    .split(/\r?\n/)
    .map((linha) => normalizarPalavraChave(linha))
    .filter((linha) => linha.length > 0)
}

/**
 * Escrita real — substitui a lista inteira, cifrada pelo MESMO binding DPAPI
 * (`CurrentUser`, sem entropia adicional) e no MESMO caminho que
 * `lerContrapartesSensiveisDev` lê — nunca um armazenamento paralelo. Lista
 * vazia é uma escrita válida (remover a última contraparte cadastrada):
 * `CryptProtectData` rejeita buffer de tamanho zero (erro nativo 87,
 * comprovado empiricamente em `identidade-propria-dev.ts`) — em vez de
 * cifrar uma string vazia, o arquivo é simplesmente apagado, com o mesmo
 * significado que "nunca configurado" já tem para `lerCredencialDpapi`
 * (`arquivo_ausente` → lista vazia).
 */
export function escreverContrapartesSensiveisDev(caminhoArquivo: string, contrapartes: readonly string[]): void {
  if (!isPlatformSupported) {
    throw new Error('Armazenamento seguro do sistema operacional indisponível.')
  }
  const linhas = contrapartes.map((linha) => linha.trim()).filter((linha) => linha.length > 0)
  if (linhas.length === 0) {
    if (existsSync(caminhoArquivo)) unlinkSync(caminhoArquivo)
    return
  }
  const buffer = Buffer.from(linhas.join('\n'), 'utf16le')
  const protegido = Dpapi.protectData(buffer, null, 'CurrentUser')
  buffer.fill(0)
  mkdirSync(path.dirname(caminhoArquivo), { recursive: true })
  writeFileSync(caminhoArquivo, Buffer.from(protegido).toString('hex'), 'utf-8')
}
