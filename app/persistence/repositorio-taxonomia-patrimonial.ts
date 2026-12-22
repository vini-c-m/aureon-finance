import type { Kysely, Transaction } from 'kysely'
import type { Database } from './schema.js'
import type { EntradaTaxonomia } from '../domain/taxonomia.js'

/**
 * Persistência da taxonomia patrimonial Categoria/Subcategoria (Fase 4).
 * Mesmo mecanismo de `repositorio-taxonomia.ts` (Despesas), tabela
 * separada (`categoria_taxonomia_patrimonial`) — nunca o mesmo espaço de
 * nomes. `UNIQUE(categoria, subcategoria)` garante idempotência.
 */

export interface ResultadoImportacaoTaxonomiaPatrimonial {
  processadas: number
  inseridas: number
  totalNaTabela: number
}

function deduplicarEntradas(entradas: readonly EntradaTaxonomia[]): EntradaTaxonomia[] {
  const porChave = new Map<string, EntradaTaxonomia>()
  for (const entrada of entradas) {
    const categoria = entrada.categoria.trim()
    const subcategoria = entrada.subcategoria.trim()
    const chave = `${categoria} ${subcategoria}`
    if (!porChave.has(chave)) porChave.set(chave, { categoria, subcategoria })
  }
  return [...porChave.values()]
}

export async function importarTaxonomiaPatrimonial(
  db: Kysely<Database>,
  entradas: readonly EntradaTaxonomia[]
): Promise<ResultadoImportacaoTaxonomiaPatrimonial> {
  return db.transaction().execute((trx) => importarTaxonomiaPatrimonialEmTransacao(trx, entradas))
}

/** Variante para compor taxonomia e mapeamentos patrimoniais atomicamente. */
export async function importarTaxonomiaPatrimonialEmTransacao(
  db: Transaction<Database>,
  entradas: readonly EntradaTaxonomia[]
): Promise<ResultadoImportacaoTaxonomiaPatrimonial> {
  const deduplicadas = deduplicarEntradas(entradas)
  const agora = new Date().toISOString()

  let inseridas = 0
  // Mesmo motivo de `repositorio-taxonomia.ts`: filtra o que já existe ANTES de inserir, para não
  // consumir `sqlite_sequence` (autoincremento) a cada reimportação idempotente sem linha nova.
  const existentes = new Set(
    (await db.selectFrom('categoria_taxonomia_patrimonial').select(['categoria', 'subcategoria']).execute()).map((r) => `${r.categoria}\u0000${r.subcategoria}`)
  )
  const novas = deduplicadas.filter((entrada) => !existentes.has(`${entrada.categoria}\u0000${entrada.subcategoria}`))
  for (const entrada of novas) {
    const resultado = await db
      .insertInto('categoria_taxonomia_patrimonial')
      .values({ categoria: entrada.categoria, subcategoria: entrada.subcategoria, criado_em: agora })
      .onConflict((oc) => oc.columns(['categoria', 'subcategoria']).doNothing())
      .executeTakeFirst()
    if (resultado.numInsertedOrUpdatedRows && resultado.numInsertedOrUpdatedRows > 0n) inseridas++
  }

  const totalNaTabela = await db
    .selectFrom('categoria_taxonomia_patrimonial')
    .select((eb) => eb.fn.countAll().as('n'))
    .executeTakeFirstOrThrow()

  return { processadas: deduplicadas.length, inseridas, totalNaTabela: Number(totalNaTabela.n) }
}

export async function listarTaxonomiaPatrimonial(db: Kysely<Database>): Promise<EntradaTaxonomia[]> {
  return db.selectFrom('categoria_taxonomia_patrimonial').select(['categoria', 'subcategoria']).execute()
}
