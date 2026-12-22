import { sql, type Kysely, type Transaction } from 'kysely'
import type { Database } from './schema.js'

/**
 * Regra aprendida de COMPRAS DE TERCEIROS: "este padrão de compra é do <terceiro>". Persistência própria, rastreável (histórico append-only)
 * editável (trocar o terceiro), reversível (esquecer/reativar) e SEM tocar na máquina de estados das regras de categoria. A identidade é a chave segura de
 * `domain/terceiros.ts` (origem + descrição sem parcela + cartão/portador + plano de parcelas); descrição sozinha nunca é identidade.
 *
 * Estados: `ativa` (aplica sozinha), `candidata` (há decisão sua contrária no mesmo padrão: NÃO aplica, aguarda a sua confirmação), `suspensa` (uma compra
 * classificada por ela foi corrigida por você: bloqueada por segurança), `desativada` (você esqueceu, ou a única evidência era de uma fatura excluída).
 * Nada aqui reclassifica o passado.
 */
export type StatusRegraTerceiros = 'ativa' | 'candidata' | 'suspensa' | 'desativada'

export interface RegraTerceiros {
  id: number
  chave: string
  origemTipo: string
  descricao: string
  terceiro: string
  categoria: string | null
  subcategoria: string | null
  parcelada: boolean
  status: StatusRegraTerceiros
  versao: number
}

type Db = Kysely<Database> | Transaction<Database>

// As tabelas desta fatia entram pela migration 48; o tipo estrito do schema é declarado em `schema.ts`.
const t = (db: Db) => db as unknown as Kysely<Record<string, Record<string, unknown>>>

function paraRegra(l: Record<string, unknown>): RegraTerceiros {
  return {
    id: l['id'] as number,
    chave: l['chave'] as string,
    origemTipo: l['origem_tipo'] as string,
    descricao: l['descricao_exibicao'] as string,
    terceiro: l['terceiro'] as string,
    categoria: (l['categoria'] as string | null) ?? null,
    subcategoria: (l['subcategoria'] as string | null) ?? null,
    parcelada: l['parcelada'] === 1,
    status: l['status'] as StatusRegraTerceiros,
    versao: l['versao'] as number
  }
}

export async function obterRegraTerceirosPorChave(db: Db, chave: string): Promise<RegraTerceiros | null> {
  const l = await t(db).selectFrom('regra_terceiros').selectAll().where('chave', '=', chave).executeTakeFirst()
  return l ? paraRegra(l) : null
}
export async function obterRegraTerceirosPorId(db: Db, id: number): Promise<RegraTerceiros | null> {
  const l = await t(db).selectFrom('regra_terceiros').selectAll().where('id', '=', id).executeTakeFirst()
  return l ? paraRegra(l) : null
}
export async function listarRegrasTerceiros(db: Db): Promise<RegraTerceiros[]> {
  return (await t(db).selectFrom('regra_terceiros').selectAll().orderBy('id').execute()).map(paraRegra)
}

export async function registrarHistoricoTerceiros(db: Db, args: { regraId: number; efeito: string; statusAnterior: string | null; statusNovo: string; terceiroAnterior: string | null; terceiroNovo: string; origemEntidadeId: number | null }): Promise<void> {
  await t(db)
    .insertInto('regra_terceiros_historico')
    .values({ regra_id: args.regraId, efeito: args.efeito, status_anterior: args.statusAnterior, status_novo: args.statusNovo, terceiro_anterior: args.terceiroAnterior, terceiro_novo: args.terceiroNovo, origem_entidade_definitiva_id: args.origemEntidadeId, alterado_em: new Date().toISOString() })
    .execute()
}

export async function criarRegraTerceiros(db: Db, r: Omit<RegraTerceiros, 'id' | 'versao'> & { entidadeOrigemId: number }): Promise<number> {
  const agora = new Date().toISOString()
  const ins = await t(db)
    .insertInto('regra_terceiros')
    .values({ chave: r.chave, origem_tipo: r.origemTipo, descricao_exibicao: r.descricao, terceiro: r.terceiro, categoria: r.categoria, subcategoria: r.subcategoria, parcelada: r.parcelada ? 1 : 0, status: r.status, versao: 1, criado_em: agora, atualizado_em: agora })
    .returning('id')
    .executeTakeFirstOrThrow()
  const id = ins['id'] as number
  await registrarEvidenciaTerceiros(db, id, r.entidadeOrigemId)
  await registrarHistoricoTerceiros(db, { regraId: id, efeito: r.status === 'ativa' ? 'criada-ativa' : 'criada-candidata', statusAnterior: null, statusNovo: r.status, terceiroAnterior: null, terceiroNovo: r.terceiro, origemEntidadeId: r.entidadeOrigemId })
  return id
}

export async function registrarEvidenciaTerceiros(db: Db, regraId: number, entidadeId: number): Promise<void> {
  const existe = await t(db).selectFrom('regra_terceiros_evidencia').select('id').where('regra_id', '=', regraId).where('entidade_definitiva_id', '=', entidadeId).where('vigente', '=', 1).executeTakeFirst()
  if (existe) return
  await t(db).insertInto('regra_terceiros_evidencia').values({ regra_id: regraId, entidade_definitiva_id: entidadeId, vigente: 1, registrada_em: new Date().toISOString() }).execute()
}

export async function atualizarRegraTerceiros(db: Db, id: number, mudanca: { terceiro?: string; categoria?: string | null; subcategoria?: string | null; status?: StatusRegraTerceiros; motivoSuspensao?: string | null }, historico: { efeito: string; origemEntidadeId: number | null }): Promise<void> {
  const atual = await obterRegraTerceirosPorId(db, id)
  if (!atual) return
  const novoStatus = mudanca.status ?? atual.status
  const novoTerceiro = mudanca.terceiro ?? atual.terceiro
  await t(db)
    .updateTable('regra_terceiros')
    .set({
      terceiro: novoTerceiro,
      ...(mudanca.categoria !== undefined ? { categoria: mudanca.categoria } : {}),
      ...(mudanca.subcategoria !== undefined ? { subcategoria: mudanca.subcategoria } : {}),
      status: novoStatus,
      motivo_suspensao: novoStatus === 'suspensa' ? (mudanca.motivoSuspensao ?? 'divergencia') : null,
      versao: atual.versao + 1,
      atualizado_em: new Date().toISOString()
    })
    .where('id', '=', id)
    .execute()
  await registrarHistoricoTerceiros(db, { regraId: id, efeito: historico.efeito, statusAnterior: atual.status, statusNovo: novoStatus, terceiroAnterior: atual.terceiro, terceiroNovo: novoTerceiro, origemEntidadeId: historico.origemEntidadeId })
}

/** Regra ATIVA aplicável à identidade — nunca candidata, suspensa nem desativada. */
export async function regraAtivaPorChave(db: Db, chave: string): Promise<RegraTerceiros | null> {
  const r = await obterRegraTerceirosPorChave(db, chave)
  return r !== null && r.status === 'ativa' ? r : null
}

/** Nomes de terceiros já usados (para sugerir ao digitar): das classificações atuais e das regras, sem repetir. */
export async function listarNomesTerceiros(db: Db): Promise<string[]> {
  const a = await sql<{ n: string }>`SELECT DISTINCT terceiro n FROM classificacao_financeira WHERE tratamento = 'terceiros' AND terceiro IS NOT NULL`.execute(db)
  const b = await sql<{ n: string }>`SELECT DISTINCT terceiro n FROM regra_terceiros WHERE status <> 'desativada'`.execute(db)
  return [...new Set([...a.rows.map((r) => r.n), ...b.rows.map((r) => r.n)])].sort((x, y) => x.localeCompare(y, 'pt-BR'))
}
