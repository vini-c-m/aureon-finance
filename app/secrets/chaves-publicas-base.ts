import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { ChavePublicaAssinaturaBase } from './pacote-base-conhecimento.js'

/**
 * Chaves PÚBLICAS de assinatura em que o aplicativo confia para aceitar um pacote da base de conhecimento. São públicas por natureza
 * (nada secreto), mas a CONFIANÇA vem do aplicativo — nunca do próprio pacote: o arquivo `chaves-publicas.json` viaja com o instalador
 * privado, ao lado do pacote, e é gerado pelo publicador (`npm run base-conhecimento -- exportar-publica`). Instalador genérico: sem arquivo,
 * sem chave confiável, nenhum pacote é aceito.
 *
 *   { "chaves": [ { "id": "<32 hex>", "publica": "<SPKI DER em base64>" } ] }
 */
export const NOME_ARQUIVO_CHAVES_PUBLICAS = 'chaves-publicas.json'

export function serializarChavesPublicas(chaves: readonly ChavePublicaAssinaturaBase[]): string {
  return JSON.stringify({ chaves: chaves.map((c) => ({ id: c.id, publica: Buffer.from(c.publica).toString('base64') })) }, null, 2) + '\n'
}

/** Lê e junta as chaves dos diretórios indicados. Arquivo ausente ou inválido contribui com NADA (nunca lança, nunca confia por omissão). */
export function lerChavesPublicasConfiaveis(diretorios: readonly string[]): ChavePublicaAssinaturaBase[] {
  const chaves = new Map<string, ChavePublicaAssinaturaBase>()
  for (const dir of diretorios) {
    const arquivo = path.join(dir, NOME_ARQUIVO_CHAVES_PUBLICAS)
    if (!existsSync(arquivo)) continue
    try {
      const j = JSON.parse(readFileSync(arquivo, 'utf8')) as { chaves?: Array<{ id?: unknown; publica?: unknown }> }
      for (const c of j.chaves ?? []) {
        if (typeof c.id === 'string' && /^[0-9a-f]{32}$/.test(c.id) && typeof c.publica === 'string' && c.publica !== '') chaves.set(c.id, { id: c.id, publica: new Uint8Array(Buffer.from(c.publica, 'base64')) })
      }
    } catch {
      // arquivo inválido: ignora (nenhuma confiança concedida)
    }
  }
  return [...chaves.values()]
}
