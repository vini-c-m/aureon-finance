import type { Kysely, Transaction } from 'kysely'
import type { Database } from './schema.js'
import type { EntradaTaxonomia } from '../domain/taxonomia.js'

/**
 * Persistência da taxonomia Categoria/Subcategoria. Plano de Contas
 * do usuário é a referência inicial, importada explicitamente — nunca
 * hardcoded no código, nunca automática. `UNIQUE(categoria, subcategoria)`
 * garante idempotência: reimportar o mesmo Plano (ou um Plano com linhas
 * literalmente repetidas, como o exemplar real do usuário) nunca duplica
 * entrada.
 */

export interface ResultadoImportacaoTaxonomia {
  processadas: number
  inseridas: number
  totalNaTabela: number
}

/** Deduplica (categoria, subcategoria) trimados antes de gravar — mesma linha repetida na planilha vira uma só entrada. */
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

export async function importarTaxonomia(
  db: Kysely<Database>,
  entradas: readonly EntradaTaxonomia[]
): Promise<ResultadoImportacaoTaxonomia> {
  return db.transaction().execute((trx) => importarTaxonomiaEmTransacao(trx, entradas))
}

/** Variante para compor a taxonomia atomicamente com outras referências. */
export async function importarTaxonomiaEmTransacao(
  db: Transaction<Database>,
  entradas: readonly EntradaTaxonomia[]
): Promise<ResultadoImportacaoTaxonomia> {
  const deduplicadas = deduplicarEntradas(entradas)
  const agora = new Date().toISOString()

  let inseridas = 0
  // Filtra o que já existe ANTES de tentar inserir: `id INTEGER PRIMARY KEY AUTOINCREMENT` consome um
  // valor de `sqlite_sequence` a cada INSERT tentado, mesmo quando `ON CONFLICT DO NOTHING` descarta a
  // linha (o rowid é alocado antes da checagem de conflito) — sem este filtro, reabrir o app (que chama
  // isto incondicionalmente a cada lançamento, `carregar-referencias-aprovadas.ts`) reimporta a MESMA
  // planilha todo santo dia e avança o contador de autoincremento sem nunca mudar uma linha, tornando o
  // hash do arquivo do banco não-idempotente mesmo quando o conteúdo lógico não muda.
  const existentes = new Set(
    (await db.selectFrom('categoria_taxonomia').select(['categoria', 'subcategoria']).execute()).map((r) => `${r.categoria}\u0000${r.subcategoria}`)
  )
  const novas = deduplicadas.filter((entrada) => !existentes.has(`${entrada.categoria}\u0000${entrada.subcategoria}`))
  for (const entrada of novas) {
    const resultado = await db
      .insertInto('categoria_taxonomia')
      .values({ categoria: entrada.categoria, subcategoria: entrada.subcategoria, criado_em: agora })
      .onConflict((oc) => oc.columns(['categoria', 'subcategoria']).doNothing())
      .executeTakeFirst()
    if (resultado.numInsertedOrUpdatedRows && resultado.numInsertedOrUpdatedRows > 0n) inseridas++
  }

  const totalNaTabela = await db
    .selectFrom('categoria_taxonomia')
    .select((eb) => eb.fn.countAll().as('n'))
    .executeTakeFirstOrThrow()

  return { processadas: deduplicadas.length, inseridas, totalNaTabela: Number(totalNaTabela.n) }
}

export async function listarTaxonomia(db: Kysely<Database>): Promise<EntradaTaxonomia[]> {
  const linhas = await db.selectFrom('categoria_taxonomia').select(['categoria', 'subcategoria']).execute()
  return linhas
}

/** Só a taxonomia IMPORTADA da planilha de referência — base da reconciliação das regras (categorias criadas pelo usuário nunca ativam regra do usuário). */
export async function listarTaxonomiaReferencia(db: Kysely<Database> | Transaction<Database>): Promise<EntradaTaxonomia[]> {
  return db.selectFrom('categoria_taxonomia').select(['categoria', 'subcategoria']).where('origem', '=', 'referencia').execute()
}
