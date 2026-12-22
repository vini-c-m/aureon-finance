import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { validarRespostaDecisao } from './validadores-decisao.js'

/**
 * Persistência de decisão humana. Só lê/grava linhas — nunca decide
 * sozinha reaproveitamento nem avalia propostas (isso é
 * `app/domain/avaliacao-proposta.ts` + orquestração em
 * `app/application/avaliar-pendencias.ts`).
 */

export interface ItemPropostoPersistido {
  itemPropostoId: number
  tipo: string
  payloadJson: string
}

/** Todos os `item_proposto` persistidos — sem escopo por mês/documento nesta fatia (F2-B não implementa recorte de UX2). */
export async function buscarItensPropostos(db: Kysely<Database>): Promise<ItemPropostoPersistido[]> {
  const linhas = await db
    .selectFrom('item_proposto as ip')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['ip.id as id', 'ip.tipo as tipo', 'ip.payload_json as payload_json'])
    .execute()
  return linhas.map((l) => ({ itemPropostoId: l.id, tipo: l.tipo, payloadJson: l.payload_json }))
}

/**
 * Itens ainda não promovidos, resolvidos pelo próprio banco em uma única
 * consulta. Preserva o escopo GLOBAL da retomada automática, mas evita ler
 * todos os itens e todas as entidades definitivas a cada arquivo do lote.
 */
export async function buscarItensPropostosNaoConfirmados(db: Kysely<Database>): Promise<ItemPropostoPersistido[]> {
  const linhas = await db
    .selectFrom('item_proposto as ip')
    .leftJoin('entidade_definitiva as ed', 'ed.item_proposto_id', 'ip.id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['ip.id as id', 'ip.tipo as tipo', 'ip.payload_json as payload_json'])
    .where('ed.id', 'is', null)
    .execute()
  return linhas.map((l) => ({ itemPropostoId: l.id, tipo: l.tipo, payloadJson: l.payload_json }))
}

/** Tipos de decisão já resolvidos, por item — usado para reavaliação (F2-B ponto 14). */
export async function buscarDecisoesResolvidasPorItem(
  db: Kysely<Database>,
  itemPropostoIds: readonly number[]
): Promise<Map<number, string[]>> {
  const mapa = new Map<number, string[]>()
  if (itemPropostoIds.length === 0) return mapa

  const linhas = await db
    .selectFrom('decisao_item')
    .innerJoin('decisao_humana', 'decisao_humana.id', 'decisao_item.decisao_id')
    .select(['decisao_item.item_proposto_id', 'decisao_humana.tipo'])
    .where('decisao_item.item_proposto_id', 'in', itemPropostoIds as number[])
    .execute()

  for (const linha of linhas) {
    const atual = mapa.get(linha.item_proposto_id) ?? []
    atual.push(linha.tipo)
    mapa.set(linha.item_proposto_id, atual)
  }
  return mapa
}

export interface AplicarDecisaoInput {
  tipo: string
  chaveSemantica: string | null
  itensPropostoIds: readonly number[]
  resposta: unknown
}

export interface ResultadoAplicarDecisao {
  decisaoId: number
  reaproveitado: boolean
}

export class AplicacaoDecisaoInvalidaError extends Error {}

/**
 * Aplica uma decisão humana atomicamente: valida a forma da resposta,
 * verifica idempotência (F2-B ponto 17) e associa todos os itens
 * informados numa única transação — nunca aplicação parcial. Nunca muta
 * `registro_extraido`/`item_proposto` originais; a decisão é sempre uma
 * camada adicional (F2-B ponto 14).
 *
 * Idempotência: se TODOS os itens informados já têm uma decisão do mesmo
 * `tipo` associada (mesma `decisao_humana`), devolve essa decisão sem
 * escrever nada (reaproveitado=true). Se só ALGUNS já têm — estado
 * ambíguo — rejeita explicitamente em vez de aplicar parcialmente. Se
 * `chaveSemantica` já existir para este `tipo` (reuso comprovado), a
 * decisão existente é reaproveitada e só as associações que faltam são
 * criadas.
 */
export async function aplicarDecisao(
  db: Kysely<Database>,
  input: AplicarDecisaoInput
): Promise<ResultadoAplicarDecisao> {
  if (input.itensPropostoIds.length === 0) {
    throw new AplicacaoDecisaoInvalidaError('aplicarDecisao exige ao menos um item afetado')
  }
  validarRespostaDecisao(input.tipo, input.resposta)

  const agora = new Date().toISOString()

  return db.transaction().execute(async (trx) => {
    const existentes = await trx
      .selectFrom('decisao_item')
      .innerJoin('decisao_humana', 'decisao_humana.id', 'decisao_item.decisao_id')
      .select(['decisao_item.item_proposto_id', 'decisao_humana.id as decisaoId'])
      .where('decisao_humana.tipo', '=', input.tipo)
      .where('decisao_item.item_proposto_id', 'in', input.itensPropostoIds as number[])
      .execute()

    if (existentes.length > 0) {
      const idsJaResolvidos = new Set(existentes.map((e) => e.item_proposto_id))
      const todosJaResolvidos = input.itensPropostoIds.every((id) => idsJaResolvidos.has(id))
      const decisoesEnvolvidas = new Set(existentes.map((e) => e.decisaoId))

      if (todosJaResolvidos && decisoesEnvolvidas.size === 1) {
        return { decisaoId: existentes[0]!.decisaoId, reaproveitado: true }
      }
      throw new AplicacaoDecisaoInvalidaError(
        'itens informados já têm decisão deste tipo aplicada de forma parcial ou inconsistente — reconsulte antes de aplicar'
      )
    }

    let decisaoId: number
    let reaproveitado = false

    if (input.chaveSemantica !== null) {
      const existenteChave = await trx
        .selectFrom('decisao_humana')
        .select('id')
        .where('tipo', '=', input.tipo)
        .where('chave_semantica', '=', input.chaveSemantica)
        .executeTakeFirst()

      if (existenteChave) {
        decisaoId = existenteChave.id
        reaproveitado = true
      } else {
        const inserido = await trx
          .insertInto('decisao_humana')
          .values({
            tipo: input.tipo,
            chave_semantica: input.chaveSemantica,
            resposta_json: JSON.stringify(input.resposta),
            criado_em: agora
          })
          .returning('id')
          .executeTakeFirstOrThrow()
        decisaoId = inserido.id
      }
    } else {
      const inserido = await trx
        .insertInto('decisao_humana')
        .values({ tipo: input.tipo, chave_semantica: null, resposta_json: JSON.stringify(input.resposta), criado_em: agora })
        .returning('id')
        .executeTakeFirstOrThrow()
      decisaoId = inserido.id
    }

    for (const itemPropostoId of input.itensPropostoIds) {
      await trx
        .insertInto('decisao_item')
        .values({ decisao_id: decisaoId, item_proposto_id: itemPropostoId, criado_em: agora })
        .onConflict((oc) => oc.columns(['decisao_id', 'item_proposto_id']).doNothing())
        .execute()
    }

    return { decisaoId, reaproveitado }
  })
}
