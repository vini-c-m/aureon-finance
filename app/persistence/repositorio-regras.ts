import type { Kysely, Transaction } from 'kysely'
import type { Database } from './schema.js'
import { reconciliarRegras, type EntradaRegra } from '../domain/taxonomia.js'
import type { RegraAtiva } from '../domain/regra-categorizacao.js'
import { motivosDeRevisaoPersistida, type RegraCandidata, type RegraEmRevisaoCandidata } from '../domain/correspondencia-seletiva.js'
import { REVISOES_COMPROVADAS } from '../domain/base-conhecimento.js'
import { listarRegrasBaseParaCorrespondencia } from './repositorio-base-conhecimento.js'
import { listarTaxonomiaReferencia } from './repositorio-taxonomia.js'

/**
 * Persistência da seed histórica de regras (F3-E, TabRegras do usuário).
 * Reconciliação (`reconciliarRegras`) roda sempre contra a taxonomia
 * PERSISTIDA no momento do import — nunca contra a taxonomia embutida na
 * própria chamada, para que uma reimportação reflita o Plano de Contas
 * atual do banco. Import idempotente: reimportar exatamente as mesmas
 * entradas nunca incrementa `versao` nem gera linha nova.
 */

export interface ResultadoImportacaoRegras {
  processadas: number
  inseridas: number
  atualizadas: number
  semMudanca: number
  ativas: number
  necessitamRevisao: number
}

interface LinhaRegraExistente {
  id: number
  estado: string
  motivo_revisao: string | null
  versao: number
}

export async function importarRegras(
  db: Kysely<Database>,
  entradas: readonly EntradaRegra[],
  /** Ver `app/secrets/contrapartes-sensiveis-dev.ts` — configuração local segura (DPAPI), decisão humana explícita, nunca inferida, nunca hardcoded. */
  contrapartesSensiveis: readonly string[] = []
): Promise<ResultadoImportacaoRegras> {
  return db.transaction().execute((trx) => importarRegrasEmTransacao(trx, entradas, contrapartesSensiveis))
}

/** Variante para compor regras e taxonomia na mesma transação. */
export async function importarRegrasEmTransacao(
  db: Transaction<Database>,
  entradas: readonly EntradaRegra[],
  contrapartesSensiveis: readonly string[] = []
): Promise<ResultadoImportacaoRegras> {
  const taxonomia = await listarTaxonomiaReferencia(db)
  const reconciliadas = reconciliarRegras(entradas, taxonomia, contrapartesSensiveis)
  const agora = new Date().toISOString()

  let inseridas = 0
  let atualizadas = 0
  let semMudanca = 0

  for (const regra of reconciliadas) {
    const existente = (await db
      .selectFrom('regra_categorizacao')
      .select(['id', 'estado', 'motivo_revisao', 'versao'])
      .where('chave_normalizada', '=', regra.chaveNormalizada)
      .where('categoria', '=', regra.categoria)
      .where('subcategoria', '=', regra.subcategoria)
      .executeTakeFirst()) as LinhaRegraExistente | undefined

    if (!existente) {
      await db
        .insertInto('regra_categorizacao')
        .values({
          palavra_chave: regra.palavraChave,
          chave_normalizada: regra.chaveNormalizada,
          categoria: regra.categoria,
          subcategoria: regra.subcategoria,
          estado: regra.estado,
          motivo_revisao: regra.motivoRevisao,
          versao: 1,
          criado_em: agora,
          atualizado_em: agora
        })
        .execute()
      inseridas++
      continue
    }

    const mudou = existente.estado !== regra.estado || existente.motivo_revisao !== regra.motivoRevisao
    if (!mudou) {
      semMudanca++
      continue
    }

    await db
      .updateTable('regra_categorizacao')
      .set({
        estado: regra.estado,
        motivo_revisao: regra.motivoRevisao,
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

export async function listarRegrasAtivas(db: Kysely<Database>): Promise<RegraAtiva[]> {
  const linhas = await db
    .selectFrom('regra_categorizacao')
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

export interface RegraNecessitaRevisao {
  id: number
  palavraChave: string
  categoria: string
  subcategoria: string
  motivoRevisao: string | null
}

export async function listarRegrasNecessitamRevisao(db: Kysely<Database>): Promise<RegraNecessitaRevisao[]> {
  const linhas = await db
    .selectFrom('regra_categorizacao')
    .select(['id', 'palavra_chave', 'categoria', 'subcategoria', 'motivo_revisao'])
    .where('estado', '=', 'necessita_revisao')
    .execute()
  return linhas.map((l) => ({
    id: l.id,
    palavraChave: l.palavra_chave,
    categoria: l.categoria,
    subcategoria: l.subcategoria,
    motivoRevisao: l.motivo_revisao
  }))
}

/**
 * Regras para a correspondência SELETIVA, numa leitura só: as ATIVAS que podem decidir sozinhas e as EM REVISÃO com os motivos no vocabulário
 * da base de conhecimento. Uma regra ativa que é palavra genérica ou revisão comprovada é rebaixada aqui (nunca decide sozinha); as demais ativas
 * seguem como estão. Nada é gravado — a rebaixa vale só para esta leitura.
 */
export async function listarRegrasParaCorrespondencia(db: Kysely<Database>): Promise<{ ativas: RegraCandidata[]; emRevisao: RegraEmRevisaoCandidata[] }> {
  const linhas = await db.selectFrom('regra_categorizacao').select(['id', 'chave_normalizada', 'categoria', 'subcategoria', 'versao', 'estado', 'motivo_revisao']).execute()
  const comprovadas = new Set(REVISOES_COMPROVADAS.map((x) => x.chave.trim().toLowerCase()))
  const ativas: RegraCandidata[] = []
  const emRevisao: RegraEmRevisaoCandidata[] = []
  for (const l of linhas) {
    if (l.chave_normalizada.length === 0) continue
    const motivos = motivosDeRevisaoPersistida(l.estado === 'ativa' ? null : l.motivo_revisao, l.chave_normalizada, comprovadas)
    const decideSozinha = l.estado === 'ativa' && !motivos.includes('palavra_generica') && !motivos.includes('revisao_comprovada')
    if (decideSozinha) ativas.push({ id: l.id, chaveNormalizada: l.chave_normalizada, categoria: l.categoria, subcategoria: l.subcategoria, versao: l.versao })
    else emRevisao.push({ id: l.id, chaveNormalizada: l.chave_normalizada, categoria: l.categoria, subcategoria: l.subcategoria, motivos })
  }
  // Regras da versão ATIVA da base de conhecimento: mesmas regras do casador, com sentido, motivos e proveniência própria.
  const base = await listarRegrasBaseParaCorrespondencia(db)
  return { ativas: [...ativas, ...base.ativas], emRevisao: [...emRevisao, ...base.emRevisao] }
}
