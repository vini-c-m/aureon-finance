import type { Kysely, Transaction } from 'kysely'
import type { Database } from './schema.js'
import {
  ATRIBUICOES_ECONOMICAS,
  TRATAMENTOS_CARTAO,
  type AtribuicaoEconomica,
  type DecisaoDeCartao,
  type RegraCartao,
  type TratamentoCartao
} from '../domain/regra-cartao.js'

/**
 * Persistência das regras de cartão (migration 55): uma linha por cartão, versionada (concorrência otimista) e com histórico append-only. A decisão do
 * usuário entra uma única vez (`registrarSeAusente`) e nunca sobrescreve uma alteração posterior; alterar é ação explícita, com motivo, que sempre deixa rastro.
 */
type Db = Kysely<Database> | Transaction<Database>

export class RegraCartaoError extends Error {
  constructor(readonly codigo: 'nao-existe' | 'conflito-de-versao' | 'invalida') {
    super(`regra de cartão: ${codigo}`)
  }
}

const t = (db: Db) => db as unknown as Kysely<Record<string, Record<string, unknown>>>

function paraRegra(l: Record<string, unknown>): RegraCartao {
  return {
    cartao: l['cartao'] as string,
    tratamento: l['tratamento'] as TratamentoCartao,
    atribuicaoEconomica: l['atribuicao_economica'] as AtribuicaoEconomica,
    portadorDistinto: l['portador_distinto'] === 1,
    ativa: l['ativa'] === 1,
    versao: l['versao'] as number
  }
}

export async function listarRegrasCartao(db: Db): Promise<RegraCartao[]> {
  return (await t(db).selectFrom('regra_cartao').selectAll().orderBy('cartao').execute()).map(paraRegra)
}

export async function obterRegraCartao(db: Db, cartao: string): Promise<RegraCartao | null> {
  const l = await t(db).selectFrom('regra_cartao').selectAll().where('cartao', '=', cartao).executeTakeFirst()
  return l ? paraRegra(l) : null
}

/** Registra a decisão do usuário quando o cartão ainda não tem regra. Devolve `true` se criou. Nunca altera uma regra existente (alteração posterior do usuário prevalece). */
export async function registrarSeAusente(db: Db, decisao: DecisaoDeCartao, agora = new Date()): Promise<boolean> {
  if (await obterRegraCartao(db, decisao.cartao)) return false
  const instante = agora.toISOString()
  await t(db)
    .insertInto('regra_cartao')
    .values({
      cartao: decisao.cartao,
      tratamento: decisao.tratamento,
      atribuicao_economica: decisao.atribuicaoEconomica,
      portador_distinto: decisao.portadorDistinto ? 1 : 0,
      ativa: 1,
      versao: 1,
      observacao: decisao.observacao,
      criada_em: instante,
      atualizada_em: instante
    })
    .execute()
  await t(db)
    .insertInto('regra_cartao_historico')
    .values({ cartao: decisao.cartao, versao: 1, evento: 'registrada', tratamento_anterior: null, tratamento_novo: decisao.tratamento, atribuicao_anterior: null, atribuicao_nova: decisao.atribuicaoEconomica, ativa_anterior: null, ativa_nova: 1, motivo: decisao.observacao, alterado_em: instante })
    .execute()
  return true
}

export interface AlteracaoRegraCartao {
  cartao: string
  versaoEsperada: number
  tratamento?: TratamentoCartao
  atribuicaoEconomica?: AtribuicaoEconomica
  ativa?: boolean
  motivo: string
}

/** Altera a regra (nova versão + histórico). Sem mudança efetiva não grava nada. Concorrência otimista pela versão. */
export async function alterarRegraCartao(db: Kysely<Database>, a: AlteracaoRegraCartao, agora = new Date()): Promise<RegraCartao> {
  if (a.motivo.trim().length < 3) throw new RegraCartaoError('invalida')
  if (a.tratamento !== undefined && !(TRATAMENTOS_CARTAO as readonly string[]).includes(a.tratamento)) throw new RegraCartaoError('invalida')
  if (a.atribuicaoEconomica !== undefined && !(ATRIBUICOES_ECONOMICAS as readonly string[]).includes(a.atribuicaoEconomica)) throw new RegraCartaoError('invalida')
  return db.transaction().execute(async (trx) => {
    const atual = await obterRegraCartao(trx, a.cartao)
    if (!atual) throw new RegraCartaoError('nao-existe')
    if (atual.versao !== a.versaoEsperada) throw new RegraCartaoError('conflito-de-versao')
    const novo = {
      tratamento: a.tratamento ?? atual.tratamento,
      atribuicaoEconomica: a.atribuicaoEconomica ?? atual.atribuicaoEconomica,
      ativa: a.ativa ?? atual.ativa
    }
    if (novo.tratamento === atual.tratamento && novo.atribuicaoEconomica === atual.atribuicaoEconomica && novo.ativa === atual.ativa) return atual
    const instante = agora.toISOString()
    const versao = atual.versao + 1
    await t(trx)
      .updateTable('regra_cartao')
      .set({ tratamento: novo.tratamento, atribuicao_economica: novo.atribuicaoEconomica, ativa: novo.ativa ? 1 : 0, versao, atualizada_em: instante })
      .where('cartao', '=', a.cartao)
      .where('versao', '=', atual.versao)
      .execute()
    await t(trx)
      .insertInto('regra_cartao_historico')
      .values({ cartao: a.cartao, versao, evento: 'alterada', tratamento_anterior: atual.tratamento, tratamento_novo: novo.tratamento, atribuicao_anterior: atual.atribuicaoEconomica, atribuicao_nova: novo.atribuicaoEconomica, ativa_anterior: atual.ativa ? 1 : 0, ativa_nova: novo.ativa ? 1 : 0, motivo: a.motivo.trim(), alterado_em: instante })
      .execute()
    return { ...atual, ...novo, versao }
  })
}

export interface HistoricoRegraCartao {
  cartao: string
  versao: number
  evento: 'registrada' | 'alterada'
  tratamentoAnterior: string | null
  tratamentoNovo: string
  motivo: string
  alteradoEm: string
}

export async function historicoRegraCartao(db: Db, cartao: string): Promise<HistoricoRegraCartao[]> {
  const linhas = await t(db).selectFrom('regra_cartao_historico').selectAll().where('cartao', '=', cartao).orderBy('id').execute()
  return linhas.map((l) => ({
    cartao: l['cartao'] as string,
    versao: l['versao'] as number,
    evento: l['evento'] as 'registrada' | 'alterada',
    tratamentoAnterior: (l['tratamento_anterior'] as string | null) ?? null,
    tratamentoNovo: l['tratamento_novo'] as string,
    motivo: l['motivo'] as string,
    alteradoEm: l['alterado_em'] as string
  }))
}
