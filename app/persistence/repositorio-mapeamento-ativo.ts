import type { Kysely, Transaction } from 'kysely'
import type { Database } from './schema.js'
import { reconciliarRegras, type EntradaRegra, type EntradaTaxonomia } from '../domain/taxonomia.js'
import type { MapeamentoAtivoAtivo } from '../domain/mapeamento-categoria-ativo.js'

/**
 * Persistência do mapeamento Código Ativo/nome → Categoria/Subcategoria
 * patrimonial (Fase 4). Reaproveita `reconciliarRegras` — mesma
 * reconciliação de TabRegras/categoriaEmissor — contra a taxonomia
 * patrimonial informada pelo chamador. Idempotente: reimportar as mesmas
 * entradas nunca incrementa `versao` nem duplica linha.
 */

export interface ResultadoImportacaoMapeamentoAtivo {
  processadas: number
  inseridas: number
  atualizadas: number
  semMudanca: number
  ativas: number
  necessitamRevisao: number
}

interface LinhaMapeamentoExistente {
  id: number
  estado: string
  motivo_revisao: string | null
  versao: number
}

export async function importarMapeamentoAtivos(
  db: Kysely<Database>,
  entradas: readonly EntradaRegra[],
  taxonomia: readonly EntradaTaxonomia[]
): Promise<ResultadoImportacaoMapeamentoAtivo> {
  return db.transaction().execute((trx) => importarMapeamentoAtivosEmTransacao(trx, entradas, taxonomia))
}

/** Variante para compor mapeamentos e taxonomia patrimonial na mesma transação. */
export async function importarMapeamentoAtivosEmTransacao(
  db: Transaction<Database>,
  entradas: readonly EntradaRegra[],
  taxonomia: readonly EntradaTaxonomia[]
): Promise<ResultadoImportacaoMapeamentoAtivo> {
  const reconciliadas = reconciliarRegras(entradas, taxonomia)
  const agora = new Date().toISOString()

  let inseridas = 0
  let atualizadas = 0
  let semMudanca = 0

  for (const mapeamento of reconciliadas) {
    const existente = (await db
      .selectFrom('mapeamento_categoria_ativo')
      .select(['id', 'estado', 'motivo_revisao', 'versao'])
      .where('chave_normalizada', '=', mapeamento.chaveNormalizada)
      .where('categoria', '=', mapeamento.categoria)
      .where('subcategoria', '=', mapeamento.subcategoria)
      .executeTakeFirst()) as LinhaMapeamentoExistente | undefined

    if (!existente) {
      await db
        .insertInto('mapeamento_categoria_ativo')
        .values({
          chave_observada: mapeamento.palavraChave,
          chave_normalizada: mapeamento.chaveNormalizada,
          categoria: mapeamento.categoria,
          subcategoria: mapeamento.subcategoria,
          estado: mapeamento.estado,
          motivo_revisao: mapeamento.motivoRevisao,
          versao: 1,
          criado_em: agora,
          atualizado_em: agora
        })
        .execute()
      inseridas++
      continue
    }

    const mudou = existente.estado !== mapeamento.estado || existente.motivo_revisao !== mapeamento.motivoRevisao
    if (!mudou) {
      semMudanca++
      continue
    }

    await db
      .updateTable('mapeamento_categoria_ativo')
      .set({
        estado: mapeamento.estado,
        motivo_revisao: mapeamento.motivoRevisao,
        versao: existente.versao + 1,
        atualizado_em: agora
      })
      .where('id', '=', existente.id)
      .execute()
    atualizadas++
  }

  const ativas = reconciliadas.filter((r) => r.estado === 'ativa').length
  const necessitamRevisao = reconciliadas.length - ativas

  return { processadas: reconciliadas.length, inseridas, atualizadas, semMudanca, ativas, necessitamRevisao }
}

export async function listarMapeamentosAtivosAtivos(db: Kysely<Database>): Promise<MapeamentoAtivoAtivo[]> {
  const linhas = await db
    .selectFrom('mapeamento_categoria_ativo')
    .select(['id', 'chave_normalizada', 'categoria', 'subcategoria', 'versao'])
    .where('estado', '=', 'ativa')
    .execute()
  return linhas.map((l) => ({
    id: l.id,
    chaveNormalizada: l.chave_normalizada,
    categoria: l.categoria,
    subcategoria: l.subcategoria,
    versao: l.versao
  }))
}

export interface MapeamentoAtivoNecessitaRevisao {
  id: number
  chaveObservada: string
  categoria: string
  subcategoria: string
  motivoRevisao: string | null
}

export async function listarMapeamentosAtivosNecessitamRevisao(db: Kysely<Database>): Promise<MapeamentoAtivoNecessitaRevisao[]> {
  const linhas = await db
    .selectFrom('mapeamento_categoria_ativo')
    .select(['id', 'chave_observada', 'categoria', 'subcategoria', 'motivo_revisao'])
    .where('estado', '=', 'necessita_revisao')
    .execute()
  return linhas.map((l) => ({
    id: l.id,
    chaveObservada: l.chave_observada,
    categoria: l.categoria,
    subcategoria: l.subcategoria,
    motivoRevisao: l.motivo_revisao
  }))
}
