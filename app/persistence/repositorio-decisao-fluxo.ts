import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { chaveEscopo, contasCanonicas, NATUREZAS_DECISAO_FLUXO, type NaturezaDecisaoFluxo } from '../domain/decisao-fluxo.js'

/**
 * Persistência das decisões HUMANAS sobre fluxos. Uma linha por (fluxo, escopo): a decisão
 * vale SÓ para o escopo (conjunto de contas técnicas) em que foi tomada; o mesmo fluxo pode ter decisões
 * diferentes em escopos diferentes. A evidência documental (`registro_extraido`) nunca é tocada. Reversível:
 * desfazer marca a decisão como `revogada` (o fluxo volta a "sem decisão") e todo passo fica no histórico
 * append-only. Idempotente por `chave_solicitacao` e por estado (repetir o mesmo pedido não cria nada).
 */

export interface DecisaoFluxoPersistida {
  fluxoReferencia: string
  escopoChave: string
  escopoContas: string[]
  natureza: NaturezaDecisaoFluxo
  estado: 'ativa' | 'revogada'
  versao: number
  criadoEm: string
  atualizadoEm: string
}

export type ResultadoRegistroDecisao =
  | { resultado: 'criada' | 'alterada' | 'reativada'; decisao: DecisaoFluxoPersistida }
  | { resultado: 'sem-alteracao'; decisao: DecisaoFluxoPersistida }

export class DecisaoFluxoInexistenteError extends Error {}
export class NaturezaDecisaoInvalidaError extends Error {}
/** A mesma chave de solicitação já foi usada para OUTRO pedido: nunca é tratada como repetição. */
export class ChaveSolicitacaoReutilizadaError extends Error {}

const paraDecisao = (l: Database['fluxo_decisao']): DecisaoFluxoPersistida => ({
  fluxoReferencia: l.fluxo_referencia,
  escopoChave: l.escopo_chave,
  escopoContas: JSON.parse(l.escopo_contas_json) as string[],
  natureza: l.natureza as NaturezaDecisaoFluxo,
  estado: l.estado as 'ativa' | 'revogada',
  versao: l.versao,
  criadoEm: l.criado_em,
  atualizadoEm: l.atualizado_em
})

export async function registrarDecisaoFluxo(
  db: Kysely<Database>,
  entrada: { fluxoReferencia: string; escopoContas: readonly string[]; natureza: NaturezaDecisaoFluxo; chaveSolicitacao: string },
  agora: string = new Date().toISOString()
): Promise<ResultadoRegistroDecisao> {
  if (!NATUREZAS_DECISAO_FLUXO.includes(entrada.natureza)) throw new NaturezaDecisaoInvalidaError('natureza desconhecida')
  const contas = contasCanonicas(entrada.escopoContas)
  const escopoChave = chaveEscopo(contas)

  return db.transaction().execute(async (trx) => {
    const atual = await trx
      .selectFrom('fluxo_decisao')
      .selectAll()
      .where('fluxo_referencia', '=', entrada.fluxoReferencia)
      .where('escopo_chave', '=', escopoChave)
      .executeTakeFirst()

    // Mesmo pedido repetido (retry/duplo clique): nada muda, nem o histórico.
    const jaAplicado = await trx
      .selectFrom('fluxo_decisao_historico')
      .select(['fluxo_referencia', 'escopo_chave', 'natureza_nova', 'estado_novo'])
      .where('chave_solicitacao', '=', entrada.chaveSolicitacao)
      .executeTakeFirst()
    if (jaAplicado) {
      const mesmoPedido =
        jaAplicado.fluxo_referencia === entrada.fluxoReferencia &&
        jaAplicado.escopo_chave === escopoChave &&
        jaAplicado.natureza_nova === entrada.natureza &&
        jaAplicado.estado_novo === 'ativa'
      if (!mesmoPedido || !atual) throw new ChaveSolicitacaoReutilizadaError('chave de solicitação já usada para outro pedido')
      return { resultado: 'sem-alteracao' as const, decisao: paraDecisao(atual) }
    }

    if (atual && atual.estado === 'ativa' && atual.natureza === entrada.natureza) {
      return { resultado: 'sem-alteracao' as const, decisao: paraDecisao(atual) }
    }

    if (!atual) {
      await trx
        .insertInto('fluxo_decisao')
        .values({
          fluxo_referencia: entrada.fluxoReferencia,
          escopo_chave: escopoChave,
          escopo_contas_json: JSON.stringify(contas),
          natureza: entrada.natureza,
          estado: 'ativa',
          versao: 1,
          criado_em: agora,
          atualizado_em: agora
        })
        .execute()
      await trx
        .insertInto('fluxo_decisao_historico')
        .values({
          fluxo_referencia: entrada.fluxoReferencia,
          escopo_chave: escopoChave,
          natureza_anterior: null,
          estado_anterior: null,
          natureza_nova: entrada.natureza,
          estado_novo: 'ativa',
          chave_solicitacao: entrada.chaveSolicitacao,
          alterado_em: agora
        })
        .execute()
      const criada = await trx.selectFrom('fluxo_decisao').selectAll().where('fluxo_referencia', '=', entrada.fluxoReferencia).where('escopo_chave', '=', escopoChave).executeTakeFirstOrThrow()
      return { resultado: 'criada' as const, decisao: paraDecisao(criada) }
    }

    await trx
      .updateTable('fluxo_decisao')
      .set({ natureza: entrada.natureza, estado: 'ativa', versao: atual.versao + 1, atualizado_em: agora })
      .where('fluxo_referencia', '=', entrada.fluxoReferencia)
      .where('escopo_chave', '=', escopoChave)
      .execute()
    await trx
      .insertInto('fluxo_decisao_historico')
      .values({
        fluxo_referencia: entrada.fluxoReferencia,
        escopo_chave: escopoChave,
        natureza_anterior: atual.natureza,
        estado_anterior: atual.estado,
        natureza_nova: entrada.natureza,
        estado_novo: 'ativa',
        chave_solicitacao: entrada.chaveSolicitacao,
        alterado_em: agora
      })
      .execute()
    const nova = await trx.selectFrom('fluxo_decisao').selectAll().where('fluxo_referencia', '=', entrada.fluxoReferencia).where('escopo_chave', '=', escopoChave).executeTakeFirstOrThrow()
    return { resultado: atual.estado === 'revogada' ? ('reativada' as const) : ('alterada' as const), decisao: paraDecisao(nova) }
  })
}

/** Desfaz a decisão do escopo: o fluxo volta a "sem decisão" (não classificado). Idempotente. */
export async function desfazerDecisaoFluxo(
  db: Kysely<Database>,
  entrada: { fluxoReferencia: string; escopoContas: readonly string[]; chaveSolicitacao: string },
  agora: string = new Date().toISOString()
): Promise<{ resultado: 'revogada' | 'sem-alteracao'; decisao: DecisaoFluxoPersistida }> {
  const escopoChave = chaveEscopo(entrada.escopoContas)
  return db.transaction().execute(async (trx) => {
    const atual = await trx
      .selectFrom('fluxo_decisao')
      .selectAll()
      .where('fluxo_referencia', '=', entrada.fluxoReferencia)
      .where('escopo_chave', '=', escopoChave)
      .executeTakeFirst()
    if (!atual) throw new DecisaoFluxoInexistenteError('não há decisão para este fluxo neste escopo')
    if (atual.estado === 'revogada') return { resultado: 'sem-alteracao' as const, decisao: paraDecisao(atual) }
    await trx
      .updateTable('fluxo_decisao')
      .set({ estado: 'revogada', versao: atual.versao + 1, atualizado_em: agora })
      .where('fluxo_referencia', '=', entrada.fluxoReferencia)
      .where('escopo_chave', '=', escopoChave)
      .execute()
    await trx
      .insertInto('fluxo_decisao_historico')
      .values({
        fluxo_referencia: entrada.fluxoReferencia,
        escopo_chave: escopoChave,
        natureza_anterior: atual.natureza,
        estado_anterior: 'ativa',
        natureza_nova: atual.natureza,
        estado_novo: 'revogada',
        chave_solicitacao: entrada.chaveSolicitacao,
        alterado_em: agora
      })
      .execute()
    const nova = await trx.selectFrom('fluxo_decisao').selectAll().where('fluxo_referencia', '=', entrada.fluxoReferencia).where('escopo_chave', '=', escopoChave).executeTakeFirstOrThrow()
    return { resultado: 'revogada' as const, decisao: paraDecisao(nova) }
  })
}

export async function listarDecisoesDoEscopo(db: Kysely<Database>, escopoContas: readonly string[], filtro?: { apenasAtivas?: boolean }): Promise<DecisaoFluxoPersistida[]> {
  let q = db.selectFrom('fluxo_decisao').selectAll().where('escopo_chave', '=', chaveEscopo(escopoContas)).orderBy('fluxo_referencia')
  if (filtro?.apenasAtivas) q = q.where('estado', '=', 'ativa')
  return (await q.execute()).map(paraDecisao)
}

export interface PassoHistoricoDecisao {
  naturezaAnterior: string | null
  estadoAnterior: string | null
  naturezaNova: string
  estadoNovo: string
  alteradoEm: string
}

export async function listarHistoricoDecisao(db: Kysely<Database>, fluxoReferencia: string, escopoContas: readonly string[]): Promise<PassoHistoricoDecisao[]> {
  const linhas = await db
    .selectFrom('fluxo_decisao_historico')
    .selectAll()
    .where('fluxo_referencia', '=', fluxoReferencia)
    .where('escopo_chave', '=', chaveEscopo(escopoContas))
    .orderBy('id')
    .execute()
  return linhas.map((l) => ({
    naturezaAnterior: l.natureza_anterior,
    estadoAnterior: l.estado_anterior,
    naturezaNova: l.natureza_nova,
    estadoNovo: l.estado_novo,
    alteradoEm: l.alterado_em
  }))
}
