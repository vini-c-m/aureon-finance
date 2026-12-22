import { createHash } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { persistirCapacidade } from './repositorio-processamento.js'
import { FORMATO_MANUAL, TIPO_ITEM_MANUAL, TIPO_REGISTRO_MANUAL, ORIGEM_MANUAL, type DadosMovimentacaoManual } from '../domain/movimentacao-manual.js'

/**
 * Persistência da movimentação manual. O lançamento definitivo vive na cadeia normal (registro → item → `entidade_definitiva`), para entrar nos
 * totais e na classificação como qualquer transação; esta tabela guarda o que é próprio da manual: chave de idempotência, vínculo opcional ao documento
 * de onde veio o aviso de divergência, cancelamento lógico com motivo, coincidência com extrato (T1) e histórico. Nada é apagado.
 */

export class ConflitoVersaoMovimentacaoManualError extends Error {}

export type MovimentacaoManualLinha = {
  id: number
  chave: string
  data: string
  descricao: string
  valorCentavos: number
  instituicao: string | null
  documentoOrigemId: string | null
  entidadeId: number | null
  estado: 'ativa' | 'cancelada'
  cancelamentoMotivo: string | null
  substituiId: number | null
  coincidenciaEntidadeId: number | null
  coincidenciaDecisao: 'sao-diferentes' | null
  versao: number
  criadoEm: string
}

const COLUNAS = ['id', 'chave_solicitacao', 'data', 'descricao', 'valor_centavos', 'instituicao', 'documento_origem_id', 'entidade_definitiva_id', 'estado', 'cancelamento_motivo', 'substitui_id', 'coincidencia_entidade_id', 'coincidencia_decisao', 'versao', 'criado_em'] as const

type LinhaBanco = {
  id: number
  chave_solicitacao: string
  data: string
  descricao: string
  valor_centavos: number
  instituicao: string | null
  documento_origem_id: string | null
  entidade_definitiva_id: number | null
  estado: 'ativa' | 'cancelada'
  cancelamento_motivo: string | null
  substitui_id: number | null
  coincidencia_entidade_id: number | null
  coincidencia_decisao: 'sao-diferentes' | null
  versao: number
  criado_em: string
}

function paraLinha(r: LinhaBanco): MovimentacaoManualLinha {
  return {
    id: r.id,
    chave: r.chave_solicitacao,
    data: r.data,
    descricao: r.descricao,
    valorCentavos: r.valor_centavos,
    instituicao: r.instituicao,
    documentoOrigemId: r.documento_origem_id,
    entidadeId: r.entidade_definitiva_id,
    estado: r.estado,
    cancelamentoMotivo: r.cancelamento_motivo,
    substituiId: r.substitui_id,
    coincidenciaEntidadeId: r.coincidencia_entidade_id,
    coincidenciaDecisao: r.coincidencia_decisao,
    versao: r.versao,
    criadoEm: r.criado_em
  }
}

export async function obterPorChave(db: Kysely<Database>, chave: string): Promise<MovimentacaoManualLinha | undefined> {
  const r = await db.selectFrom('movimentacao_manual').select([...COLUNAS]).where('chave_solicitacao', '=', chave).executeTakeFirst()
  return r ? paraLinha(r as LinhaBanco) : undefined
}

export async function obterPorId(db: Kysely<Database>, id: number): Promise<MovimentacaoManualLinha | undefined> {
  const r = await db.selectFrom('movimentacao_manual').select([...COLUNAS]).where('id', '=', id).executeTakeFirst()
  return r ? paraLinha(r as LinhaBanco) : undefined
}

export async function listarMovimentacoes(db: Kysely<Database>, incluirCanceladas: boolean): Promise<MovimentacaoManualLinha[]> {
  let q = db.selectFrom('movimentacao_manual').select([...COLUNAS])
  if (!incluirCanceladas) q = q.where('estado', '=', 'ativa')
  const linhas = await q.orderBy('data', 'desc').orderBy('id', 'desc').execute()
  return linhas.map((l) => paraLinha(l as LinhaBanco))
}

export async function registrarHistorico(db: Kysely<Database>, movimentacaoId: number, evento: string, detalhe: string | null, agora: string): Promise<void> {
  await db.insertInto('movimentacao_manual_historico').values({ movimentacao_id: movimentacaoId, evento, detalhe, registrado_em: agora }).execute()
}

export async function listarHistorico(db: Kysely<Database>, movimentacaoId: number): Promise<Array<{ evento: string; detalhe: string | null; registradoEm: string }>> {
  const linhas = await db.selectFrom('movimentacao_manual_historico').selectAll().where('movimentacao_id', '=', movimentacaoId).orderBy('id').execute()
  return linhas.map((l) => ({ evento: l.evento, detalhe: l.detalhe, registradoEm: l.registrado_em }))
}

/** Identidade documental da cadeia da manual: derivada da chave de idempotência, nunca de conteúdo financeiro. */
export function documentoFisicoIdDaManual(chave: string): string {
  return createHash('sha256').update(`aureon-movimentacao-manual|${chave}`).digest('hex')
}

async function itemDaCadeia(db: Kysely<Database>, docId: string): Promise<number> {
  const r = await db
    .selectFrom('item_proposto as ip')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .select('ip.id as id')
    .where('dp.documento_fisico_id', '=', docId)
    .executeTakeFirstOrThrow()
  return r.id
}

/**
 * Grava a cadeia (registro → item) e a linha da manual na MESMA transação. Devolve o id do item proposto, para a confirmação (promoção) seguir o caminho
 * normal. A chave repetida nunca cria uma segunda cadeia (o chamador resolve antes por `obterPorChave`).
 */
export async function gravarCadeiaDaManual(
  db: Kysely<Database>,
  dados: DadosMovimentacaoManual,
  chave: string,
  opcoes: { documentoOrigemId: string | null; substituiId: number | null },
  agora: string
): Promise<{ movimentacaoId: number; itemPropostoId: number }> {
  const docId = documentoFisicoIdDaManual(chave)
  let movimentacaoId = 0
  await persistirCapacidade(
    db,
    docId,
    FORMATO_MANUAL,
    'unica',
    [
      {
        tipo: TIPO_REGISTRO_MANUAL,
        provenancia: { origem: ORIGEM_MANUAL },
        payload: { data: dados.data, descricao: dados.descricao, valorNormalizado: dados.valorCentavos / 100, instituicao: dados.instituicao },
        proposta: {
          tipo: TIPO_ITEM_MANUAL,
          payload: { data: dados.data, descricaoLancamento: dados.descricao, complemento: null, valor: dados.valorCentavos / 100, instituicao: dados.instituicao }
        }
      }
    ],
    null,
    async (trx) => {
      const inserida = await trx
        .insertInto('movimentacao_manual')
        .values({
          chave_solicitacao: chave,
          data: dados.data,
          descricao: dados.descricao,
          valor_centavos: dados.valorCentavos,
          instituicao: dados.instituicao,
          documento_origem_id: opcoes.documentoOrigemId,
          entidade_definitiva_id: null,
          estado: 'ativa',
          cancelamento_motivo: null,
          substitui_id: opcoes.substituiId,
          coincidencia_entidade_id: null,
          coincidencia_decisao: null,
          criado_em: agora,
          atualizado_em: agora
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      movimentacaoId = inserida.id
      await registrarHistorico(trx, inserida.id, opcoes.substituiId === null ? 'criada' : 'criada-substituindo', opcoes.substituiId === null ? null : String(opcoes.substituiId), agora)
    }
  )
  const itemPropostoId = await itemDaCadeia(db, docId)
  if (movimentacaoId === 0) {
    const existente = await obterPorChave(db, chave)
    if (!existente) throw new Error('movimentação manual não encontrada após a gravação')
    movimentacaoId = existente.id
  }
  return { movimentacaoId, itemPropostoId }
}

export async function vincularEntidade(db: Kysely<Database>, id: number, entidadeId: number, agora: string): Promise<void> {
  await db.updateTable('movimentacao_manual').set({ entidade_definitiva_id: entidadeId, atualizado_em: agora }).where('id', '=', id).execute()
}

export async function entidadeIdDoItem(db: Kysely<Database>, itemPropostoId: number): Promise<number | null> {
  const r = await db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemPropostoId).executeTakeFirst()
  return r?.id ?? null
}

/** Cancelamento lógico (nunca apaga): a manual sai dos totais com motivo e histórico. Versão otimista. */
export async function cancelarNoBanco(db: Kysely<Database>, atual: MovimentacaoManualLinha, versaoEsperada: number, motivo: string, agora: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const r = await trx
      .updateTable('movimentacao_manual')
      .set({ estado: 'cancelada', cancelamento_motivo: motivo, versao: atual.versao + 1, atualizado_em: agora })
      .where('id', '=', atual.id)
      .where('versao', '=', versaoEsperada)
      .where('estado', '=', 'ativa')
      .executeTakeFirst()
    if (Number(r.numUpdatedRows) === 0) throw new ConflitoVersaoMovimentacaoManualError()
    if (atual.entidadeId !== null) await trx.updateTable('entidade_definitiva').set({ excluida_em: agora }).where('id', '=', atual.entidadeId).execute()
    await registrarHistorico(trx, atual.id, 'cancelada', motivo, agora)
  })
}

/** T1: marca a manual como "possivelmente já veio no extrato": sai dos totais (a entidade fica oculta, nunca apagada) até a pessoa dizer "são diferentes". */
export async function marcarCoincidencia(db: Kysely<Database>, atual: MovimentacaoManualLinha, candidatoEntidadeId: number, agora: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx.updateTable('movimentacao_manual').set({ coincidencia_entidade_id: candidatoEntidadeId, versao: atual.versao + 1, atualizado_em: agora }).where('id', '=', atual.id).execute()
    if (atual.entidadeId !== null) await trx.updateTable('entidade_definitiva').set({ excluida_em: agora }).where('id', '=', atual.entidadeId).execute()
    await registrarHistorico(trx, atual.id, 'possivelmente-ja-veio-no-extrato', null, agora)
  })
}

/** O candidato deixou de existir (documento excluído): a manual volta aos totais. Só desfaz coincidência, nunca cancelamento. */
export async function liberarCoincidencia(db: Kysely<Database>, atual: MovimentacaoManualLinha, agora: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx.updateTable('movimentacao_manual').set({ coincidencia_entidade_id: null, versao: atual.versao + 1, atualizado_em: agora }).where('id', '=', atual.id).execute()
    if (atual.entidadeId !== null) await trx.updateTable('entidade_definitiva').set({ excluida_em: null }).where('id', '=', atual.entidadeId).execute()
    await registrarHistorico(trx, atual.id, 'coincidencia-desfeita', null, agora)
  })
}

/** Decisão humana "são diferentes": a manual volta aos totais e a coincidência não é reavaliada para ela. */
export async function decidirSaoDiferentes(db: Kysely<Database>, atual: MovimentacaoManualLinha, versaoEsperada: number, agora: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const r = await trx
      .updateTable('movimentacao_manual')
      .set({ coincidencia_decisao: 'sao-diferentes', versao: atual.versao + 1, atualizado_em: agora })
      .where('id', '=', atual.id)
      .where('versao', '=', versaoEsperada)
      .where('estado', '=', 'ativa')
      .executeTakeFirst()
    if (Number(r.numUpdatedRows) === 0) throw new ConflitoVersaoMovimentacaoManualError()
    if (atual.entidadeId !== null) await trx.updateTable('entidade_definitiva').set({ excluida_em: null }).where('id', '=', atual.entidadeId).execute()
    await registrarHistorico(trx, atual.id, 'sao-diferentes', null, agora)
  })
}

export interface LancamentoDeExtratoLido {
  entidadeId: number
  origemTipo: string
  payloadJson: string
  centavos: number
  /** Identificador opaco (HMAC) da conta do extrato Santander; `null` onde a conta não é identificada. */
  contaId: string | null
}

const ORIGENS_DE_EXTRATO_PARA_COINCIDENCIA = ['lancamento-santander', 'lancamento-c6', 'lancamento-banco-a']

function isoParaBr(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`
}

/** Lançamentos de extrato (conta) vigentes de uma data: o universo da coincidência (T1). Nunca inclui as próprias manuais. */
export async function lancamentosDeExtratoDaData(db: Kysely<Database>, dataIso: string): Promise<LancamentoDeExtratoLido[]> {
  const linhas = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .leftJoin('extrato_santander_escopo as es', 'es.documento_fisico_id', 'dp.documento_fisico_id')
    .select(['ed.id as entidadeId', 'ip.tipo as origemTipo', 'ed.payload_json as payloadJson', 'ed.valor_principal_centavos as centavos', 'es.conta_id as contaId'])
    .where('ed.tipo', '=', 'transacao')
    .where('ed.excluida_em', 'is', null)
    .where('ip.tipo', 'in', ORIGENS_DE_EXTRATO_PARA_COINCIDENCIA)
    .execute()
  return linhas.filter((l) => {
    const p = JSON.parse(l.payloadJson) as Record<string, unknown>
    const bruta = String(p['data'] ?? p['dataPrincipal'] ?? '')
    return bruta.startsWith(dataIso) || bruta.startsWith(isoParaBr(dataIso))
  })
}

export async function entidadeAindaVigente(db: Kysely<Database>, entidadeId: number): Promise<boolean> {
  const r = await db.selectFrom('entidade_definitiva').select('id').where('id', '=', entidadeId).where('excluida_em', 'is', null).executeTakeFirst()
  return r !== undefined
}

/** Conta (HMAC) do extrato de onde veio o aviso de divergência, quando a manual nasceu dele; `null` se não identificada. */
export async function contaDoDocumentoOrigem(db: Kysely<Database>, documentoOrigemId: string | null): Promise<string | null> {
  if (documentoOrigemId === null) return null
  const r = await db.selectFrom('extrato_santander_escopo').select('conta_id').where('documento_fisico_id', '=', documentoOrigemId).executeTakeFirst()
  return r?.conta_id ?? null
}

export async function itemsDaCadeiaDaManual(db: Kysely<Database>, chave: string): Promise<number | null> {
  try {
    return await itemDaCadeia(db, documentoFisicoIdDaManual(chave))
  } catch {
    return null
  }
}

export async function mesesComMovimentacaoManual(db: Kysely<Database>): Promise<{ ano: number; mes: number }[]> {
  const linhas = await db.selectFrom('movimentacao_manual').select('data').where('estado', '=', 'ativa').execute()
  const vistos = new Set<string>()
  const meses: { ano: number; mes: number }[] = []
  for (const l of linhas) {
    const chave = l.data.slice(0, 7)
    if (vistos.has(chave)) continue
    vistos.add(chave)
    meses.push({ ano: Number(chave.slice(0, 4)), mes: Number(chave.slice(5, 7)) })
  }
  return meses
}
