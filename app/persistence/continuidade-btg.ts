import type { Kysely } from 'kysely'
import type { Database } from './schema.js'

/** Só a prova explícita une grupos. HMAC persistido nunca é substituído. */
export async function grupoContasBtg(db: Kysely<Database>, conta: string): Promise<string[]> {
  const prova = await db.selectFrom('btg_continuidade_chave').selectAll().where(eb => eb.or([eb('conta_historica_id', '=', conta), eb('conta_nova_id', '=', conta)])).executeTakeFirst()
  return prova ? [prova.conta_historica_id, prova.conta_nova_id] : [conta]
}
export async function continuidadeBtgIndeterminada(db: Kysely<Database>, conta: string): Promise<boolean> {
  const rotacao = await db.selectFrom('identidade_conta_referencia_historico').select('contas_btg_anteriores_json').where('id', '=', 1).executeTakeFirst()
  if (!rotacao) return false
  const antigas = JSON.parse(rotacao.contas_btg_anteriores_json) as string[]
  if (antigas.includes(conta)) return false
  const provas = await db.selectFrom('btg_continuidade_chave').select(['conta_historica_id', 'conta_nova_id']).execute()
  if (provas.some(p => p.conta_nova_id === conta)) return false
  return antigas.some(a => !provas.some(p => p.conta_historica_id === a))
}
