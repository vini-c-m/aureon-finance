import type { Kysely, Transaction } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { lerPayloadEntidadeValidado } from '../persistence/validadores-entidade.js'
import {
  atualizarRegraTerceiros,
  criarRegraTerceiros,
  listarRegrasTerceiros,
  obterRegraTerceirosPorChave,
  obterRegraTerceirosPorId,
  regraAtivaPorChave,
  registrarEvidenciaTerceiros,
  type RegraTerceiros
} from '../persistence/repositorio-regra-terceiros.js'
import { dadosIdentidadeDoPayload, descricaoSemParcela, identidadeTerceiros, normalizarNomeTerceiro, origemAceitaTerceiros, type ResultadoIdentidadeTerceiros } from '../domain/terceiros.js'

/**
 * Aprendizado de compras de terceiros — orquestra a identidade segura (`domain/terceiros.ts`) e a persistência própria. Três momentos
 * ENSINAR (na decisão da pessoa, na mesma transação da correção), APLICAR (na classificação de uma compra nova: só regra ATIVA, identidade igual) e
 * CONTRADIZER (a pessoa corrige uma compra que a regra classificou → a regra é suspensa). Nada é retroativo.
 */
type Db = Kysely<Database> | Transaction<Database>

export interface EntidadeDeFatura {
  entidadeDefinitivaId: number
  origemTipo: string
  descricao: string
  identidade: ResultadoIdentidadeTerceiros
}

async function lerEntidade(db: Db, entidadeDefinitivaId: number): Promise<EntidadeDeFatura | null> {
  const l = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .select(['ed.tipo as tipo', 'ed.payload_json as payload', 'ed.valor_principal_centavos as centavos', 'ip.tipo as origemTipo'])
    .where('ed.id', '=', entidadeDefinitivaId)
    .where('ed.excluida_em', 'is', null)
    .executeTakeFirst()
  if (!l || l.tipo !== 'transacao' || !origemAceitaTerceiros(l.origemTipo)) return null
  const payload = lerPayloadEntidadeValidado<Record<string, unknown>>(l.payload, l.origemTipo)
  const dados = dadosIdentidadeDoPayload(l.origemTipo, payload, l.centavos)
  return { entidadeDefinitivaId, origemTipo: l.origemTipo, descricao: descricaoSemParcela(dados.descricao), identidade: identidadeTerceiros(dados) }
}

export type ResultadoEnsino =
  | { resultado: 'ensinou'; regraId: number }
  | { resultado: 'atualizou'; regraId: number }
  | { resultado: 'candidata'; regraId: number }
  | { resultado: 'sem-identidade-segura'; motivo: 'origem' | 'texto-vazio' | 'sem-cartao-nem-parcelas' }

/** Outras compras com a MESMA identidade que a pessoa já decidiu como NÃO sendo de terceiros: evidência contrária ao padrão. */
async function decisoesContrarias(db: Db, origemTipo: string, chave: string, ignorarId: number): Promise<number> {
  const linhas = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('classificacao_financeira as cf', 'cf.entidade_definitiva_id', 'ed.id')
    .select(['ed.id as id', 'ed.payload_json as payload', 'ed.valor_principal_centavos as centavos'])
    .where('ed.tipo', '=', 'transacao')
    .where('ed.excluida_em', 'is', null)
    .where('ip.tipo', '=', origemTipo)
    .where('cf.origem', '=', 'manual')
    .where((eb) => eb.or([eb('cf.tratamento', 'is', null), eb('cf.tratamento', '!=', 'terceiros')]))
    .where('ed.id', '!=', ignorarId)
    .execute()
  let n = 0
  for (const l of linhas) {
    const id = identidadeTerceiros(dadosIdentidadeDoPayload(origemTipo, lerPayloadEntidadeValidado<Record<string, unknown>>(l.payload, origemTipo), l.centavos))
    if (id.segura && id.chave === chave) n++
  }
  return n
}

/**
 * Ensina o padrão desta compra. Mesma loja e mesmo cartão, ISOLADAMENTE, não bastam para classificar compras futuras sozinho (podem ser compras próprias):
 * - compra PARCELADA (plano idêntico: total e valor da parcela) é a mesma compra → a regra nasce ativa;
 * - compra não parcelada nasce CANDIDATA e só vira ativa com uma SEGUNDA decisão sua, em outra ocorrência, para o mesmo terceiro (padrão recorrente confirmado);
 * - qualquer decisão sua contrária no mesmo padrão mantém a regra candidata (nunca aplica sozinha);
 * - identidade insegura → não ensina; outro terceiro numa regra existente → o terceiro é corrigido e a confirmação recomeça.
 */
export async function ensinarTerceiros(db: Db, args: { entidadeDefinitivaId: number; terceiro: string; categoria: string | null; subcategoria: string | null }): Promise<ResultadoEnsino> {
  const terceiro = normalizarNomeTerceiro(args.terceiro)
  const e = await lerEntidade(db, args.entidadeDefinitivaId)
  if (e === null) return { resultado: 'sem-identidade-segura', motivo: 'origem' }
  if (!e.identidade.segura) return { resultado: 'sem-identidade-segura', motivo: e.identidade.motivo }
  const { chave, parcelada } = e.identidade
  const contrarias = await decisoesContrarias(db, e.origemTipo, chave, args.entidadeDefinitivaId)
  const existente = await obterRegraTerceirosPorChave(db, chave)
  if (existente === null) {
    const status = contrarias === 0 && parcelada ? 'ativa' : 'candidata'
    const id = await criarRegraTerceiros(db, { chave, origemTipo: e.origemTipo, descricao: e.descricao, terceiro, categoria: args.categoria, subcategoria: args.subcategoria, parcelada, status, entidadeOrigemId: args.entidadeDefinitivaId })
    return { resultado: status === 'ativa' ? 'ensinou' : 'candidata', regraId: id }
  }
  const mudouTerceiro = existente.terceiro !== terceiro
  if (mudouTerceiro) {
    // confirmações do terceiro anterior não valem para o novo
    await (db as unknown as Kysely<Record<string, Record<string, unknown>>>).updateTable('regra_terceiros_evidencia').set({ vigente: 0, superada_em: new Date().toISOString() }).where('regra_id', '=', existente.id).where('vigente', '=', 1).execute()
  }
  await registrarEvidenciaTerceiros(db, existente.id, args.entidadeDefinitivaId)
  const confirmacoes = (await (db as unknown as Kysely<Record<string, Record<string, unknown>>>).selectFrom('regra_terceiros_evidencia').select('id').where('regra_id', '=', existente.id).where('vigente', '=', 1).execute()).length
  const alvo = contrarias === 0 && (parcelada || confirmacoes >= 2) ? 'ativa' : existente.status === 'ativa' && !mudouTerceiro ? 'ativa' : 'candidata'
  const muda = mudouTerceiro || existente.status !== alvo || existente.categoria !== args.categoria || existente.subcategoria !== args.subcategoria
  if (muda) {
    await atualizarRegraTerceiros(db, existente.id, { terceiro, categoria: args.categoria, subcategoria: args.subcategoria, status: alvo }, { efeito: mudouTerceiro ? 'terceiro-corrigido' : alvo === 'ativa' && existente.status !== 'ativa' ? 'confirmada-ativa' : 'atualizada', origemEntidadeId: args.entidadeDefinitivaId })
  }
  if (alvo === 'ativa' && existente.status !== 'ativa') return { resultado: 'ensinou', regraId: existente.id }
  return { resultado: alvo === 'ativa' ? 'atualizou' : 'candidata', regraId: existente.id }
}

export interface RegraTerceirosAplicavel {
  regraId: number
  versao: number
  terceiro: string
  categoria: string | null
  subcategoria: string | null
}

/** Regra ATIVA com a MESMA identidade segura da compra (ou `null`: nunca por semelhança de nome). */
export async function resolverRegraTerceirosParaTransacao(db: Db, entidadeDefinitivaId: number): Promise<RegraTerceirosAplicavel | null> {
  const e = await lerEntidade(db, entidadeDefinitivaId)
  if (e === null || !e.identidade.segura) return null
  const r = await regraAtivaPorChave(db, e.identidade.chave)
  // Decisão sua contrária no mesmo padrão (compra própria no mesmo estabelecimento e cartão) = conflito: nunca aplica sozinho.
  if (r !== null && (await decisoesContrarias(db, e.origemTipo, e.identidade.chave, entidadeDefinitivaId)) > 0) return null
  return r === null ? null : { regraId: r.id, versao: r.versao, terceiro: r.terceiro, categoria: r.categoria, subcategoria: r.subcategoria }
}

/**
 * A pessoa corrigiu uma compra que a regra tinha classificado: se o resultado final deixou de ser "terceiro X", a regra é SUSPENSA (prova que o padrão
 * errou). Mesmo terceiro → nada. Chamado dentro da transação da correção, com o id lido ANTES da escrita.
 */
export async function registrarContradicaoTerceiros(db: Db, args: { regraId: number; entidadeDefinitivaId: number; final: { tipoEconomico: string | null; terceiro: string | null } }): Promise<boolean> {
  const regra = await obterRegraTerceirosPorId(db, args.regraId)
  if (regra === null || regra.status !== 'ativa') return false
  if (args.final.tipoEconomico === 'CompraTerceiros' && args.final.terceiro === regra.terceiro) return false
  await atualizarRegraTerceiros(db, regra.id, { status: 'suspensa', motivoSuspensao: 'divergencia' }, { efeito: 'suspensa-divergencia', origemEntidadeId: args.entidadeDefinitivaId })
  return true
}

export async function listarRegrasTerceirosIpc(db: Db): Promise<RegraTerceiros[]> {
  return listarRegrasTerceiros(db)
}
