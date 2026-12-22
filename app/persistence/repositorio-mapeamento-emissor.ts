import type { Kysely, Transaction } from 'kysely'
import type { Database } from './schema.js'
import { reconciliarRegras, type EntradaRegra, type EntradaTaxonomia } from '../domain/taxonomia.js'
import type { MapeamentoEmissorAtivo } from '../domain/mapeamento-emissor-c6.js'

/**
 * Persistência do mapeamento `categoriaEmissor` → Categoria/Subcategoria
 * (pós-cobertura). Reaproveita `reconciliarRegras` — a
 * mesma reconciliação de TabRegras/histórico — contra a taxonomia
 * informada pelo chamador (nunca lida do banco aqui: quem importa decide
 * qual taxonomia usar, mesmo padrão de `repositorio-regras.ts`
 * `importarRegras`, só que a taxonomia chega já carregada porque o
 * chamador — `carregar-referencias-aprovadas.ts` — já a leu para importar TabRegras
 * na mesma chamada). Idempotente: reimportar as mesmas entradas nunca
 * incrementa `versao` nem duplica linha.
 */

export interface ResultadoImportacaoMapeamentoEmissor {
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

export async function importarMapeamentoEmissor(
  db: Kysely<Database>,
  entradas: readonly EntradaRegra[],
  taxonomia: readonly EntradaTaxonomia[]
): Promise<ResultadoImportacaoMapeamentoEmissor> {
  return db.transaction().execute((trx) => importarMapeamentoEmissorEmTransacao(trx, entradas, taxonomia))
}

/** Variante para compor o mapeamento com as demais referências na mesma transação. */
export async function importarMapeamentoEmissorEmTransacao(
  db: Transaction<Database>,
  entradas: readonly EntradaRegra[],
  taxonomia: readonly EntradaTaxonomia[]
): Promise<ResultadoImportacaoMapeamentoEmissor> {
  const reconciliadas = reconciliarRegras(entradas, taxonomia)
  const agora = new Date().toISOString()

  let inseridas = 0
  let atualizadas = 0
  let semMudanca = 0

  for (const mapeamento of reconciliadas) {
    const existente = (await db
      .selectFrom('mapeamento_categoria_emissor')
      .select(['id', 'estado', 'motivo_revisao', 'versao'])
      .where('chave_normalizada', '=', mapeamento.chaveNormalizada)
      .where('categoria', '=', mapeamento.categoria)
      .where('subcategoria', '=', mapeamento.subcategoria)
      .executeTakeFirst()) as LinhaMapeamentoExistente | undefined

    if (!existente) {
      await db
        .insertInto('mapeamento_categoria_emissor')
        .values({
          categoria_emissor: mapeamento.palavraChave,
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
      .updateTable('mapeamento_categoria_emissor')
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

export async function listarMapeamentosEmissorAtivos(db: Kysely<Database>): Promise<MapeamentoEmissorAtivo[]> {
  const linhas = await db
    .selectFrom('mapeamento_categoria_emissor')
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

export interface MapeamentoEmissorNecessitaRevisao {
  id: number
  categoriaEmissor: string
  categoria: string
  subcategoria: string
  motivoRevisao: string | null
}

export async function listarMapeamentosEmissorNecessitamRevisao(db: Kysely<Database>): Promise<MapeamentoEmissorNecessitaRevisao[]> {
  const linhas = await db
    .selectFrom('mapeamento_categoria_emissor')
    .select(['id', 'categoria_emissor', 'categoria', 'subcategoria', 'motivo_revisao'])
    .where('estado', '=', 'necessita_revisao')
    .execute()
  return linhas.map((l) => ({
    id: l.id,
    categoriaEmissor: l.categoria_emissor,
    categoria: l.categoria,
    subcategoria: l.subcategoria,
    motivoRevisao: l.motivo_revisao
  }))
}
