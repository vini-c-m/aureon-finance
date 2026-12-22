import { createHmac } from 'node:crypto'
import type BetterSqlite3 from 'better-sqlite3'
import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { chaveDoFato } from '../domain/equivalencia-fatos.js'
import type { EscopoSantanderPersistivel } from '../ingestion/santander/escopo.js'
import type { EscopoFaturaPersistivel } from '../domain/escopo-fatura.js'

export type DominioContinuidade = 'santander' | 'fatura'
export type ProvaDocumental = Database['continuidade_documental_chave']
export interface DocumentoInventariado { documento: string; dominio: DominioContinuidade; identidade: string | null; instituicao?: string; ano?: number; mes?: number }
export const assinarProva = (p: Omit<ProvaDocumental, 'assinatura'>, chave: Uint8Array) => createHmac('sha256', chave).update(chaveDoFato(p)).digest('hex')
export const assinarInventario = (documentos: string, chave: Uint8Array) => createHmac('sha256', chave).update(`inventario-documental-rotacao|${documentos}`).digest('hex')
export function conferirProva(p: ProvaDocumental, chave: Uint8Array) {
  const { assinatura, ...corpo } = p
  if (p.hmac_antigo_reautenticado !== 0 || assinatura !== assinarProva(corpo, chave)) throw new Error('prova-documental-invalida')
}
export function conferirProvasNoBoot(sqlite: BetterSqlite3.Database, chave?: Uint8Array) {
  const lista = sqlite.prepare('SELECT documentos_json,assinatura FROM rotacao_inventario_documental WHERE id=1').get() as { documentos_json: string; assinatura: string } | undefined
  if (lista && (!chave || assinarInventario(lista.documentos_json, chave) !== lista.assinatura)) throw new Error('inventario-rotacao-invalido')
  const provas = sqlite.prepare('SELECT * FROM continuidade_documental_chave').all() as ProvaDocumental[]
  if (provas.length && !chave) throw new Error('prova-documental-chave-ausente')
  for (const p of provas) conferirProva(p, chave!)
}
export async function inventario(db: Kysely<Database>): Promise<DocumentoInventariado[] | null> {
  const r = await db.selectFrom('rotacao_inventario_documental').select('documentos_json').where('id', '=', 1).executeTakeFirst()
  return r ? JSON.parse(r.documentos_json) as DocumentoInventariado[] : null
}
export async function grupoDocumental(db: Kysely<Database>, dominio: DominioContinuidade, identidade: string): Promise<string[]> {
  const provas = await db.selectFrom('continuidade_documental_chave').selectAll().where('dominio', '=', dominio).execute()
  const grupo = new Set([identidade])
  let mudou = true
  while (mudou) {
    const antes = grupo.size
    for (const p of provas) if (grupo.has(p.identidade_historica) || grupo.has(p.identidade_nova)) { grupo.add(p.identidade_historica); grupo.add(p.identidade_nova) }
    mudou = grupo.size !== antes
  }
  return [...grupo]
}
/** Só substituir o material de COMPARAÇÃO por nova evidência atestada do
 * original. O escopo histórico e os HMACs persistidos não são modificados. */
export function escoposConferidos(db: Kysely<Database>, dominio: 'santander'): Promise<Map<string, EscopoSantanderPersistivel>>
export function escoposConferidos(db: Kysely<Database>, dominio: 'fatura'): Promise<Map<string, EscopoFaturaPersistivel>>
export async function escoposConferidos(db: Kysely<Database>, dominio: DominioContinuidade): Promise<Map<string, EscopoSantanderPersistivel | EscopoFaturaPersistivel>> {
  const provas = await db.selectFrom('continuidade_documental_chave').selectAll().where('dominio', '=', dominio).execute()
  return new Map(provas.map(p => [p.documento_prova_id, JSON.parse(p.escopo_atual_json) as EscopoSantanderPersistivel | EscopoFaturaPersistivel]))
}
export async function exigirContinuidadeDocumental(db: Kysely<Database>, dominio: DominioContinuidade, identidade: string | null, instituicao?: string, periodo?: { ano: number; mes: number }) {
  if (!await db.selectFrom('identidade_conta_referencia_historico').select('id').executeTakeFirst()) return
  const lista = await inventario(db)
  if (!lista) throw new Error(`continuidade-${dominio}-nao-comprovada`)
  // C6 não tem identidade suficiente. Novos documentos permanecem no fluxo
  // humano de competência/equivalência, sem transportar decisão histórica.
  if (dominio === 'fatura' && instituicao === 'c6') return
  const anteriores = lista.filter(d => d.dominio === dominio && (dominio !== 'fatura' || d.instituicao === instituicao) && (!periodo || (d.ano === periodo.ano && d.mes === periodo.mes)))
  const provas = await db.selectFrom('continuidade_documental_chave').selectAll().where('dominio', '=', dominio).execute()
  if (anteriores.some(a => a.identidade !== identidade && !provas.some(p => p.documento_prova_id === a.documento))) throw new Error(`continuidade-${dominio}-nao-comprovada`)
}
