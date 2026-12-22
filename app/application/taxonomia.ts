import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarTaxonomia } from '../persistence/repositorio-taxonomia.js'
import { mesclarTaxonomia } from '../domain/taxonomia-padrao.js'
import { listarPadraoDespesasEfetivo } from './taxonomia-padrao.js'
import { listarRegrasNecessitamRevisao } from '../persistence/repositorio-regras.js'
import { mapaDeAliases } from '../persistence/repositorio-categoria-alias.js'
import { chaveParCategoria } from '../domain/categoria-usuario.js'
import type { RegraNecessitaRevisaoIpc, TaxonomiaEntradaIpc } from './ipc-contract.js'

/**
 * Leitura read-only da taxonomia + regras que necessitam revisão (F3-E,
 * IPC mínimo — tarefa F3-E §8). Nenhum canal de escrita/import é exposto
 * ao renderer nesta fatia: seed/import são operações explícitas de
 * desenvolvimento, testadas diretamente sobre a camada de persistência
 * (nunca acionadas pela UI).
 */
export async function taxonomiaListarIpc(db: Kysely<Database>): Promise<TaxonomiaEntradaIpc[]> {
  // Taxonomia EFETIVA: padrão genérica do Aureon (`taxonomia-padrao.ts`) + a persistida (referência importada). O padrão não é
  // gravado em `categoria_taxonomia` — a reconciliação das regras do usuário continua usando só a taxonomia persistida.
  // Par do padrão que o usuário renomeou/moveu (alias) sai da lista: o par novo já está persistido.
  const alias = await mapaDeAliases(db)
  return mesclarTaxonomia((await listarPadraoDespesasEfetivo(db)).filter((e) => !alias.has(chaveParCategoria(e.categoria, e.subcategoria))), await listarTaxonomia(db))
}

export async function regrasListarNecessitamRevisaoIpc(db: Kysely<Database>): Promise<RegraNecessitaRevisaoIpc[]> {
  return listarRegrasNecessitamRevisao(db)
}
