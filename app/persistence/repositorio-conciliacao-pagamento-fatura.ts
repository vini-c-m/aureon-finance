import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import type { DecisaoConciliacao } from '../domain/conciliacao-pagamento-fatura.js'

/**
 * Persistência da conciliação HUMANA pagamento de cartão ↔ fatura (migration 37). Uma linha por pagamento (transação de extrato). Nunca
 * toca a evidência nem cria lançamento. Reversível (`revogada`), histórico append-only, idempotente por `chave_solicitacao`.
 */

export interface VinculoPersistido {
  pagamentoId: number
  decisao: DecisaoConciliacao
  faturaDocumentoId: string | null
  estado: 'ativa' | 'revogada'
  versao: number
  criadoEm: string
  atualizadoEm: string
}

export type ResultadoRegistroVinculo = { resultado: 'criada' | 'alterada' | 'reativada' | 'sem-alteracao'; vinculo: VinculoPersistido }

export class VinculoInexistenteError extends Error {}
/** A mesma chave de solicitação já foi usada para OUTRO pedido: nunca é tratada como repetição. */
export class ChaveSolicitacaoConciliacaoReutilizadaError extends Error {}

const paraVinculo = (l: Database['pagamento_fatura_vinculo']): VinculoPersistido => ({
  pagamentoId: l.entidade_definitiva_id,
  decisao: l.decisao as DecisaoConciliacao,
  faturaDocumentoId: l.fatura_documento_id,
  estado: l.estado as 'ativa' | 'revogada',
  versao: l.versao,
  criadoEm: l.criado_em,
  atualizadoEm: l.atualizado_em
})

export async function registrarVinculo(
  db: Kysely<Database>,
  entrada: { pagamentoId: number; decisao: DecisaoConciliacao; faturaDocumentoId: string | null; chaveSolicitacao: string },
  agora: string = new Date().toISOString()
): Promise<ResultadoRegistroVinculo> {
  return db.transaction().execute(async (trx) => {
    const atual = await trx.selectFrom('pagamento_fatura_vinculo').selectAll().where('entidade_definitiva_id', '=', entrada.pagamentoId).executeTakeFirst()

    const jaAplicado = await trx.selectFrom('pagamento_fatura_vinculo_historico').selectAll().where('chave_solicitacao', '=', entrada.chaveSolicitacao).executeTakeFirst()
    if (jaAplicado) {
      const mesmoPedido =
        jaAplicado.entidade_definitiva_id === entrada.pagamentoId &&
        jaAplicado.decisao_nova === entrada.decisao &&
        jaAplicado.fatura_nova === entrada.faturaDocumentoId &&
        jaAplicado.estado_novo === 'ativa'
      if (!mesmoPedido || !atual) throw new ChaveSolicitacaoConciliacaoReutilizadaError('chave de solicitação já usada para outro pedido')
      return { resultado: 'sem-alteracao' as const, vinculo: paraVinculo(atual) }
    }

    if (atual && atual.estado === 'ativa' && atual.decisao === entrada.decisao && atual.fatura_documento_id === entrada.faturaDocumentoId) {
      return { resultado: 'sem-alteracao' as const, vinculo: paraVinculo(atual) }
    }

    const historico = {
      entidade_definitiva_id: entrada.pagamentoId,
      decisao_anterior: atual?.decisao ?? null,
      fatura_anterior: atual?.fatura_documento_id ?? null,
      estado_anterior: atual?.estado ?? null,
      decisao_nova: entrada.decisao,
      fatura_nova: entrada.faturaDocumentoId,
      estado_novo: 'ativa',
      chave_solicitacao: entrada.chaveSolicitacao,
      alterado_em: agora
    }

    if (!atual) {
      await trx
        .insertInto('pagamento_fatura_vinculo')
        .values({ entidade_definitiva_id: entrada.pagamentoId, decisao: entrada.decisao, fatura_documento_id: entrada.faturaDocumentoId, estado: 'ativa', versao: 1, criado_em: agora, atualizado_em: agora })
        .execute()
    } else {
      await trx
        .updateTable('pagamento_fatura_vinculo')
        .set({ decisao: entrada.decisao, fatura_documento_id: entrada.faturaDocumentoId, estado: 'ativa', versao: atual.versao + 1, atualizado_em: agora })
        .where('entidade_definitiva_id', '=', entrada.pagamentoId)
        .execute()
    }
    await trx.insertInto('pagamento_fatura_vinculo_historico').values(historico).execute()
    const nova = await trx.selectFrom('pagamento_fatura_vinculo').selectAll().where('entidade_definitiva_id', '=', entrada.pagamentoId).executeTakeFirstOrThrow()
    return { resultado: !atual ? ('criada' as const) : atual.estado === 'revogada' ? ('reativada' as const) : ('alterada' as const), vinculo: paraVinculo(nova) }
  })
}

export async function desfazerVinculo(
  db: Kysely<Database>,
  entrada: { pagamentoId: number; chaveSolicitacao: string },
  agora: string = new Date().toISOString()
): Promise<{ resultado: 'revogada' | 'sem-alteracao'; vinculo: VinculoPersistido }> {
  return db.transaction().execute(async (trx) => {
    const atual = await trx.selectFrom('pagamento_fatura_vinculo').selectAll().where('entidade_definitiva_id', '=', entrada.pagamentoId).executeTakeFirst()
    if (!atual) throw new VinculoInexistenteError('não há vínculo para este pagamento')
    if (atual.estado === 'revogada') return { resultado: 'sem-alteracao' as const, vinculo: paraVinculo(atual) }
    await trx.updateTable('pagamento_fatura_vinculo').set({ estado: 'revogada', versao: atual.versao + 1, atualizado_em: agora }).where('entidade_definitiva_id', '=', entrada.pagamentoId).execute()
    await trx
      .insertInto('pagamento_fatura_vinculo_historico')
      .values({
        entidade_definitiva_id: entrada.pagamentoId,
        decisao_anterior: atual.decisao,
        fatura_anterior: atual.fatura_documento_id,
        estado_anterior: 'ativa',
        decisao_nova: atual.decisao,
        fatura_nova: atual.fatura_documento_id,
        estado_novo: 'revogada',
        chave_solicitacao: entrada.chaveSolicitacao,
        alterado_em: agora
      })
      .execute()
    const nova = await trx.selectFrom('pagamento_fatura_vinculo').selectAll().where('entidade_definitiva_id', '=', entrada.pagamentoId).executeTakeFirstOrThrow()
    return { resultado: 'revogada' as const, vinculo: paraVinculo(nova) }
  })
}

export async function listarVinculos(db: Kysely<Database>): Promise<VinculoPersistido[]> {
  return (await db.selectFrom('pagamento_fatura_vinculo').selectAll().orderBy('entidade_definitiva_id').execute()).map(paraVinculo)
}

export interface PassoHistoricoVinculo {
  decisao: DecisaoConciliacao
  estado: 'ativa' | 'revogada'
  alteradoEm: string
}

export async function listarHistoricoVinculo(db: Kysely<Database>, pagamentoId: number): Promise<PassoHistoricoVinculo[]> {
  const linhas = await db.selectFrom('pagamento_fatura_vinculo_historico').selectAll().where('entidade_definitiva_id', '=', pagamentoId).orderBy('id').execute()
  return linhas.map((l) => ({ decisao: l.decisao_nova as DecisaoConciliacao, estado: l.estado_novo as 'ativa' | 'revogada', alteradoEm: l.alterado_em }))
}
