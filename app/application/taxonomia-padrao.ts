import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { mesclarTaxonomia, TAXONOMIA_PADRAO_DESPESAS, TAXONOMIA_PADRAO_PATRIMONIAL } from '../domain/taxonomia-padrao.js'
import type { EntradaTaxonomia } from '../domain/taxonomia.js'
import { importarTaxonomiaPatrimonial } from '../persistence/repositorio-taxonomia-patrimonial.js'
import { listarTaxonomiaBase } from '../persistence/repositorio-base-conhecimento.js'

/**
 * Taxonomia PADRÃO de Despesas/Receitas efetiva: a genérica do produto somada à da versão ATIVA da base de conhecimento (pacote privado).
 * É "padrão" no sentido de somente leitura (vem do produto, não do usuário); a taxonomia importada de planilha e a criada pelo usuário continuam
 * somando por cima. Sem base instalada, é exatamente a genérica de antes.
 */
export async function listarPadraoDespesasEfetivo(db: Kysely<Database>): Promise<EntradaTaxonomia[]> {
  return mesclarTaxonomia(TAXONOMIA_PADRAO_DESPESAS, await listarTaxonomiaBase(db, 'despesas'))
}

/**
 * Garante a taxonomia patrimonial PADRÃO no banco (S0a). Idempotente: só insere o par que ainda não existe, nunca remove nem altera
 * o que já foi importado de uma referência particular (a importação de referência continua somando à mesma tabela). Chamada na
 * abertura do app, ANTES de `carregarReferenciasAprovadas`; nunca depende de arquivo do usuário. Sem isso o editor patrimonial fica
 * sem categorias e a regra aprendida patrimonial (FK para esta tabela) fica inalcançável.
 */
export async function garantirTaxonomiaPadrao(db: Kysely<Database>): Promise<{ inseridas: number }> {
  const r = await importarTaxonomiaPatrimonial(db, TAXONOMIA_PADRAO_PATRIMONIAL)
  return { inseridas: r.inseridas }
}
