import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { aplicarClassificacaoPorRegra } from './classificar-por-regra.js'

/**
 * Devolve quantas entidades receberam classificação agora (sem regra aplicável, a entidade segue sem classificação, como qualquer outra).
 * Classificação automática das linhas de fatura Itaú lidas por OCR que já viraram lançamento (D5 e confirmação humana) e ainda não têm classificação.
 * A promoção OCR grava a entidade direto (não passa por `confirmarItemEReavaliar`); sem este passo as compras ficariam "sem categoria" até uma
 * reavaliação manual. Usa o MESMO motor de sempre, só nas entidades sem linha de classificação — nunca toca uma classificação existente (manual ou
 * automática). Falha numa entidade nunca impede as demais nem a promoção (que já foi gravada).
 */
export async function classificarEntidadesOcrPromovidas(db: Kysely<Database>): Promise<number> {
  const semClassificacao = await db
    .selectFrom('ocr_promocao as op')
    .innerJoin('entidade_definitiva as ed', 'ed.id', 'op.entidade_definitiva_id')
    .leftJoin('classificacao_financeira as cf', 'cf.entidade_definitiva_id', 'ed.id')
    .where('ed.excluida_em', 'is', null)
    .where('cf.id', 'is', null)
    .select('ed.id as id')
    .execute()
  let aplicadas = 0
  for (const { id } of semClassificacao) {
    try {
      const r = await aplicarClassificacaoPorRegra(db, id, { usarAprendidas: true })
      if (r.tipo === 'aplicado') aplicadas++
    } catch (erro) {
      console.error('[aureon] falha ao classificar automaticamente uma linha lida por OCR:', erro instanceof Error ? erro.name : 'erro')
    }
  }
  return aplicadas
}
