import { sql, type Kysely } from 'kysely'
import type { Database } from './schema.js'
import { chaveParCategoria } from '../domain/categoria-usuario.js'
import type { EntradaTaxonomia } from '../domain/taxonomia.js'

/**
 * Categorias e subcategorias criadas pelo usuário (migration 31). As linhas `origem = 'referencia'` (planilha do usuário) e a taxonomia
 * padrão do código são SOMENTE LEITURA: o app reimporta a referência a cada abertura, então renomear/excluir uma delas seria desfeito
 * e deixaria regras apontando para nada. Renomear e excluir só valem para linhas `usuario` SEM USO (nenhuma classificação, regra aprendida
 * ou mapeamento aponta para o par) — alterar nome de categoria já usada reescreveria a história das classificações.
 */
export type DominioCategoria = 'despesas' | 'patrimonial'
export type OrigemCategoria = 'padrao' | 'referencia' | 'usuario'

export interface CategoriaListada {
  categoria: string
  subcategoria: string
  origem: OrigemCategoria
  usos: number
}

export class CategoriaError extends Error {
  constructor(readonly codigo: 'ja-existe' | 'nao-existe' | 'somente-leitura' | 'em-uso') {
    super(codigo)
    this.name = 'CategoriaError'
  }
}

async function persistidas(db: Kysely<Database>, dominio: DominioCategoria): Promise<Array<{ categoria: string; subcategoria: string; origem: 'referencia' | 'usuario' }>> {
  if (dominio === 'despesas') return db.selectFrom('categoria_taxonomia').select(['categoria', 'subcategoria', 'origem']).orderBy('categoria').orderBy('subcategoria').execute()
  return db.selectFrom('categoria_taxonomia_patrimonial').select(['categoria', 'subcategoria', 'origem']).orderBy('categoria').orderBy('subcategoria').execute()
}

/** Quantas referências (classificações, regras aprendidas, mapeamentos, receitas manuais ativas) apontam para o par. */
export async function contarUsos(db: Kysely<Database>, categoria: string, subcategoria: string): Promise<number> {
  const tabelas = ['classificacao_financeira', 'regra_aprendida_classificacao_transacao', 'regra_aprendida_classificacao_patrimonial', 'mapeamento_categoria_ativo', 'mapeamento_categoria_emissor', 'regra_categorizacao']
  let total = 0
  for (const tabela of tabelas) {
    const r = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM ${sql.table(tabela)} WHERE categoria = ${categoria} AND subcategoria = ${subcategoria}`.execute(db)
    total += Number(r.rows[0]?.n ?? 0)
  }
  // Receita manual ATIVA também aponta para o par (categoria/subcategoria digitadas): renomear ou excluir reescreveria o que o usuário
  // registrou. Cancelada não conta (já não compõe nenhuma soma) e nunca é alterada — a categoria dela segue como foi registrada.
  const receitas = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM receita_manual WHERE estado = 'ativa' AND categoria = ${categoria} AND subcategoria = ${subcategoria}`.execute(db)
  total += Number(receitas.rows[0]?.n ?? 0)
  return total
}

/** Lista a taxonomia EFETIVA do domínio (padrão do código + persistida), cada par com sua origem e número de usos. */
export async function listarCategorias(db: Kysely<Database>, dominio: DominioCategoria, padrao: readonly EntradaTaxonomia[]): Promise<CategoriaListada[]> {
  const mapa = new Map<string, CategoriaListada>()
  for (const e of padrao) mapa.set(chaveParCategoria(e.categoria, e.subcategoria), { categoria: e.categoria, subcategoria: e.subcategoria, origem: 'padrao', usos: 0 })
  for (const e of await persistidas(db, dominio)) {
    const chave = chaveParCategoria(e.categoria, e.subcategoria)
    if (!mapa.has(chave)) mapa.set(chave, { categoria: e.categoria, subcategoria: e.subcategoria, origem: e.origem, usos: 0 })
  }
  for (const c of mapa.values()) c.usos = await contarUsos(db, c.categoria, c.subcategoria)
  return [...mapa.values()].sort((a, b) => a.categoria.localeCompare(b.categoria, 'pt-BR') || a.subcategoria.localeCompare(b.subcategoria, 'pt-BR'))
}

async function existeNoDominio(db: Kysely<Database>, dominio: DominioCategoria, padrao: readonly EntradaTaxonomia[], categoria: string, subcategoria: string, ignorar?: { categoria: string; subcategoria: string }): Promise<boolean> {
  const alvo = chaveParCategoria(categoria, subcategoria)
  const ignorada = ignorar ? chaveParCategoria(ignorar.categoria, ignorar.subcategoria) : null
  const todas = [...padrao, ...(await persistidas(db, dominio))]
  return todas.some((e) => {
    const chave = chaveParCategoria(e.categoria, e.subcategoria)
    return chave === alvo && chave !== ignorada
  })
}

export async function criarCategoria(db: Kysely<Database>, dominio: DominioCategoria, padrao: readonly EntradaTaxonomia[], categoria: string, subcategoria: string, agora = new Date()): Promise<void> {
  await db.transaction().execute(async (trx) => {
    if (await existeNoDominio(trx, dominio, padrao, categoria, subcategoria)) throw new CategoriaError('ja-existe')
    const valores = { categoria, subcategoria, criado_em: agora.toISOString(), origem: 'usuario' as const }
    if (dominio === 'despesas') await trx.insertInto('categoria_taxonomia').values(valores).execute()
    else await trx.insertInto('categoria_taxonomia_patrimonial').values(valores).execute()
  })
}

async function linhaDoUsuario(db: Kysely<Database>, dominio: DominioCategoria, padrao: readonly EntradaTaxonomia[], categoria: string, subcategoria: string): Promise<{ categoria: string; subcategoria: string }> {
  const alvo = chaveParCategoria(categoria, subcategoria)
  const achada = (await persistidas(db, dominio)).find((e) => chaveParCategoria(e.categoria, e.subcategoria) === alvo)
  if (achada) {
    if (achada.origem !== 'usuario') throw new CategoriaError('somente-leitura')
    return achada
  }
  if (padrao.some((e) => chaveParCategoria(e.categoria, e.subcategoria) === alvo)) throw new CategoriaError('somente-leitura')
  throw new CategoriaError('nao-existe')
}

export async function renomearCategoria(
  db: Kysely<Database>,
  dominio: DominioCategoria,
  padrao: readonly EntradaTaxonomia[],
  de: { categoria: string; subcategoria: string },
  para: { categoria: string; subcategoria: string }
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const atual = await linhaDoUsuario(trx, dominio, padrao, de.categoria, de.subcategoria)
    if ((await contarUsos(trx, atual.categoria, atual.subcategoria)) > 0) throw new CategoriaError('em-uso')
    if (await existeNoDominio(trx, dominio, padrao, para.categoria, para.subcategoria, atual)) throw new CategoriaError('ja-existe')
    const valores = { categoria: para.categoria, subcategoria: para.subcategoria }
    if (dominio === 'despesas') {
      await trx.updateTable('categoria_taxonomia').set(valores).where('categoria', '=', atual.categoria).where('subcategoria', '=', atual.subcategoria).where('origem', '=', 'usuario').execute()
    } else {
      await trx.updateTable('categoria_taxonomia_patrimonial').set(valores).where('categoria', '=', atual.categoria).where('subcategoria', '=', atual.subcategoria).where('origem', '=', 'usuario').execute()
    }
  })
}

export async function excluirCategoria(db: Kysely<Database>, dominio: DominioCategoria, padrao: readonly EntradaTaxonomia[], categoria: string, subcategoria: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const atual = await linhaDoUsuario(trx, dominio, padrao, categoria, subcategoria)
    if ((await contarUsos(trx, atual.categoria, atual.subcategoria)) > 0) throw new CategoriaError('em-uso')
    if (dominio === 'despesas') {
      await trx.deleteFrom('categoria_taxonomia').where('categoria', '=', atual.categoria).where('subcategoria', '=', atual.subcategoria).where('origem', '=', 'usuario').execute()
    } else {
      await trx.deleteFrom('categoria_taxonomia_patrimonial').where('categoria', '=', atual.categoria).where('subcategoria', '=', atual.subcategoria).where('origem', '=', 'usuario').execute()
    }
  })
}

