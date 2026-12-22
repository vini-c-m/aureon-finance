import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { TAMANHO_CHAVE_CIFRA, type ChaveCifraBase } from './pacote-base-conhecimento.js'
import type { ArmazemChaveBase } from './chave-base-local.js'

/**
 * Chave de CONTEÚDO da base de conhecimento embarcada no instalador. Substitui a ativação manual (código AUR1, senha + envelope, chave
 * guardada por DPAPI): o instalador traz o pacote assinado, as chaves PÚBLICAS confiáveis e esta chave, e a base é instalada sozinha na abertura, offline, em
 * qualquer computador. Decisão de produto registrada: as regras embarcadas podem ser extraídas por quem tem o instalador; a prioridade é funcionar sozinho.
 * A AUTENTICIDADE continua garantida pela assinatura Ed25519 do publicador, conferida ANTES de decifrar — a chave privada de assinatura nunca vai no instalador.
 *
 * O arquivo só é lido dos recursos do aplicativo (nunca da pasta do usuário). Nunca é registrado, devolvido por IPC nem copiado; só estados: presente/ausente/ilegível.
 */
export const NOME_ARQUIVO_CHAVE_EMBARCADA = 'chave-conteudo.aureonchave'

export interface ChaveEmbarcadaArquivo {
  formato: 1
  id: string
  chave: string
}

export type LeituraChaveEmbarcada = { estado: 'presente'; chave: ChaveCifraBase } | { estado: 'ausente' } | { estado: 'ilegivel' }

/** Serializa a chave (só o publicador, no preparo do staging). */
export function serializarChaveEmbarcada(chave: ChaveCifraBase): string {
  const arquivo: ChaveEmbarcadaArquivo = { formato: 1, id: chave.id, chave: Buffer.from(chave.chave).toString('base64') }
  return `${JSON.stringify(arquivo)}\n`
}

export function interpretarChaveEmbarcada(texto: string): ChaveCifraBase | null {
  try {
    const j = JSON.parse(texto) as Partial<ChaveEmbarcadaArquivo>
    if (j.formato !== 1 || typeof j.id !== 'string' || !/^[0-9a-f]{32}$/.test(j.id) || typeof j.chave !== 'string') return null
    const chave = new Uint8Array(Buffer.from(j.chave, 'base64'))
    if (chave.length !== TAMANHO_CHAVE_CIFRA) return null
    return { id: j.id, chave }
  } catch {
    return null
  }
}

export function lerChaveEmbarcada(diretorioRecursos: string): LeituraChaveEmbarcada {
  const arquivo = path.join(diretorioRecursos, NOME_ARQUIVO_CHAVE_EMBARCADA)
  if (!existsSync(arquivo)) return { estado: 'ausente' }
  try {
    const chave = interpretarChaveEmbarcada(readFileSync(arquivo, 'utf8'))
    return chave === null ? { estado: 'ilegivel' } : { estado: 'presente', chave }
  } catch {
    return { estado: 'ilegivel' }
  }
}

/**
 * A chave embarcada no formato que o serviço da base consome (`DependenciasBase.armazemChave`). Somente leitura: `gravar`/`apagar` não fazem nada — a
 * chave vive nos recursos do instalador, não no computador (nenhum DPAPI, nenhum arquivo do usuário).
 */
export function armazemChaveEmbarcada(diretorioRecursos: string): ArmazemChaveBase {
  return {
    ler() {
      const l = lerChaveEmbarcada(diretorioRecursos)
      return l.estado === 'presente' ? l : l.estado === 'ausente' ? { estado: 'ausente' } : { estado: 'decrypt_failed' }
    },
    gravar() { /* a chave é do instalador */ },
    apagar() { /* a chave é do instalador */ }
  }
}
