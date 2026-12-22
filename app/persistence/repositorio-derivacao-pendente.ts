import type { Kysely } from 'kysely'
import type { Database } from './schema.js'

/**
 * Marcador de derivação em andamento (migration 73). Só origem técnica, etapa e tentativas — nunca valor, nome nem documento.
 * Gravado ANTES da primeira escrita de uma operação que muda o que os totais enxergam; apagado quando o recálculo derivado termina.
 */
export interface MarcadorDerivacao {
  id: number
  origem: string
  iniciadaEm: string
  etapa: string
  tentativas: number
}

export async function abrirMarcadorDerivacao(db: Kysely<Database>, origem: string, agora: string = new Date().toISOString()): Promise<number> {
  const r = await db.insertInto('derivacao_pendente').values({ origem, iniciada_em: agora, etapa: 'iniciada', tentativas: 0 }).executeTakeFirstOrThrow()
  return Number(r.insertId)
}

export async function atualizarMarcadorDerivacao(db: Kysely<Database>, id: number, etapa: string, tentativas: number): Promise<void> {
  await db.updateTable('derivacao_pendente').set({ etapa, tentativas }).where('id', '=', id).execute()
}

export async function fecharMarcadorDerivacao(db: Kysely<Database>, id: number): Promise<void> {
  await db.deleteFrom('derivacao_pendente').where('id', '=', id).execute()
}

export async function listarMarcadoresDerivacao(db: Kysely<Database>): Promise<MarcadorDerivacao[]> {
  const linhas = await db.selectFrom('derivacao_pendente').selectAll().orderBy('id').execute()
  return linhas.map((l) => ({ id: l.id, origem: l.origem, iniciadaEm: l.iniciada_em, etapa: l.etapa, tentativas: l.tentativas }))
}
