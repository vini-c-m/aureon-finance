import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { chaveDoFato, type MotivoRetencaoExtrato } from '../domain/equivalencia-fatos.js'

/**
 * Sobreposição de extrato que não pôde ser reconciliada sozinha. As linhas retidas ficam aqui, fora dos totais: o registro extraído continua sendo a
 * evidência e nenhum item proposto existe até a pessoa decidir. Decidir nunca apaga nada; a linha fica no histórico com a resolução.
 */
export interface SobreposicaoParaRegistrar {
  tipoProposta: string
  motivo: MotivoRetencaoExtrato
  dataInicio: string
  dataFim: string
  diasDivergentes: readonly string[]
  itens: ReadonlyArray<{ registroExtraidoId: number; payload: unknown }>
}

export interface SobreposicaoAberta {
  id: number
  nomeArquivo: string | null
  motivo: MotivoRetencaoExtrato
  dataInicio: string
  dataFim: string
  diasDivergentes: string[]
  linhasRetidas: number
}

/**
 * Grava na MESMA transação da importação. Reprocessar o mesmo documento não abre uma segunda pendência: a aberta é substituída, e a decisão "manter" já tomada continua valendo.
 */
export async function registrarSobreposicao(trx: Kysely<Database>, documentoFisicoId: string, processamentoId: number, s: SobreposicaoParaRegistrar, agora: string): Promise<void> {
  const anterior = await trx
    .selectFrom('extrato_sobreposicao')
    .select(['id', 'resolucao'])
    .where('documento_fisico_id', '=', documentoFisicoId)
    .where('tipo_proposta', '=', s.tipoProposta)
    .where('resolucao', 'is not', 'substituida')
    .orderBy('id', 'desc')
    .executeTakeFirst()
  const manterDecidido = anterior?.resolucao === 'manter'
  if (anterior && anterior.resolucao === null) {
    await trx.updateTable('extrato_sobreposicao').set({ resolvido_em: agora, resolucao: 'substituida' }).where('id', '=', anterior.id).execute()
  }
  const criada = await trx
    .insertInto('extrato_sobreposicao')
    .values({
      documento_fisico_id: documentoFisicoId,
      processamento_id: processamentoId,
      tipo_proposta: s.tipoProposta,
      motivo: s.motivo,
      data_inicio: s.dataInicio,
      data_fim: s.dataFim,
      dias_divergentes_json: JSON.stringify(s.diasDivergentes),
      linhas_retidas: s.itens.length,
      criado_em: agora,
      resolvido_em: manterDecidido ? agora : null,
      resolucao: manterDecidido ? 'manter' : null
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  if (s.itens.length === 0) return
  await trx
    .insertInto('extrato_sobreposicao_item')
    .values(s.itens.map((i) => ({ sobreposicao_id: criada.id, registro_extraido_id: i.registroExtraidoId, tipo_proposta: s.tipoProposta, payload_json: JSON.stringify(i.payload) })))
    .execute()
}

export async function listarSobreposicoesAbertas(db: Kysely<Database>): Promise<SobreposicaoAberta[]> {
  const linhas = await db
    .selectFrom('extrato_sobreposicao as s')
    .innerJoin('documento_processamento as dp', 'dp.id', 's.processamento_id')
    .innerJoin('documento_fisico as df', 'df.id', 's.documento_fisico_id')
    .where('s.resolvido_em', 'is', null)
    .where('dp.excluido_em', 'is', null)
    .select(['s.id as id', 'df.nome_arquivo_original as nomeArquivo', 's.motivo as motivo', 's.data_inicio as dataInicio', 's.data_fim as dataFim', 's.dias_divergentes_json as dias', 's.linhas_retidas as linhasRetidas'])
    .orderBy('s.id')
    .execute()
  return linhas.map(({ dias, ...l }) => ({ ...l, diasDivergentes: JSON.parse(dias) as string[] }))
}

/** Linhas retidas com a pendência ainda aberta, por documento (lista "Documentos organizados"). Decidida (incluir ou manter) deixa de contar. */
export async function linhasAguardandoDecisaoPorDocumento(db: Kysely<Database>): Promise<Map<string, number>> {
  const abertas = await db
    .selectFrom('extrato_sobreposicao as s')
    .innerJoin('documento_processamento as dp', 'dp.id', 's.processamento_id')
    .where('s.resolvido_em', 'is', null)
    .where('dp.excluido_em', 'is', null)
    .select(['s.documento_fisico_id as documentoFisicoId', 's.linhas_retidas as linhas'])
    .execute()
  const total = new Map<string, number>()
  for (const a of abertas) if (a.linhas > 0) total.set(a.documentoFisicoId, (total.get(a.documentoFisicoId) ?? 0) + a.linhas)
  return total
}

/** Decisão humana. `incluir` cria os itens propostos das linhas retidas; `manter` só encerra. Devolve `false` se já estava decidida ou não existe (nada muda). */
export async function resolverSobreposicao(db: Kysely<Database>, id: number, resolucao: 'incluir' | 'manter', agora: string): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const r = await trx.updateTable('extrato_sobreposicao').set({ resolvido_em: agora, resolucao }).where('id', '=', id).where('resolvido_em', 'is', null).executeTakeFirst()
    if (Number(r.numUpdatedRows) === 0) return false
    if (resolucao === 'manter') return true
    const itens = await trx.selectFrom('extrato_sobreposicao_item').select(['registro_extraido_id', 'tipo_proposta', 'payload_json']).where('sobreposicao_id', '=', id).orderBy('id').execute()
    if (itens.length === 0) return true
    // Duas pendências podem reter a MESMA linha (o extrato foi baixado mais de uma vez). A linha que outra pendência já incluiu não entra de novo.
    const jaIncluidas = await trx
      .selectFrom('extrato_sobreposicao_item as i')
      .innerJoin('extrato_sobreposicao as s', 's.id', 'i.sobreposicao_id')
      .innerJoin('documento_processamento as dp', 'dp.id', 's.processamento_id')
      .select('i.payload_json as payload')
      .where('s.resolucao', '=', 'incluir')
      .where('s.id', '!=', id)
      .where('dp.excluido_em', 'is', null)
      .where('i.tipo_proposta', '=', itens[0]!.tipo_proposta)
      .execute()
    const reserva = new Map<string, number>()
    for (const j of jaIncluidas) {
      const chave = chaveDoFato(JSON.parse(j.payload))
      reserva.set(chave, (reserva.get(chave) ?? 0) + 1)
    }
    const novas = itens.filter((i) => {
      const chave = chaveDoFato(JSON.parse(i.payload_json))
      const n = reserva.get(chave) ?? 0
      if (n === 0) return true
      reserva.set(chave, n - 1)
      return false
    })
    if (novas.length > 0) {
      await trx.insertInto('item_proposto').values(novas.map((i) => ({ registro_extraido_id: i.registro_extraido_id, tipo: i.tipo_proposta, payload_json: i.payload_json, criado_em: agora }))).execute()
    }
    return true
  })
}

/**
 * O mesmo conjunto de linhas já está aguardando decisão (ou a pessoa já decidiu mantê-lo de fora) em outro documento? Baixar de novo o mesmo extrato divergente não abre outra
 * pendência nem desfaz o "manter".
 */
export async function linhasJaRepresentadas(trx: Kysely<Database>, documentoFisicoId: string, tipoProposta: string, chaves: readonly string[]): Promise<boolean> {
  if (chaves.length === 0) return false
  const linhas = await trx
    .selectFrom('extrato_sobreposicao_item as i')
    .innerJoin('extrato_sobreposicao as s', 's.id', 'i.sobreposicao_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 's.processamento_id')
    .select(['s.id as id', 'i.payload_json as payload'])
    .where('i.tipo_proposta', '=', tipoProposta)
    .where('s.documento_fisico_id', '!=', documentoFisicoId)
    .where('dp.excluido_em', 'is', null)
    .where((eb) => eb.or([eb('s.resolucao', 'is', null), eb('s.resolucao', '=', 'manter')]))
    .execute()
  const alvo = [...chaves].sort().join('|')
  const porPendencia = new Map<number, string[]>()
  for (const l of linhas) porPendencia.set(l.id, [...(porPendencia.get(l.id) ?? []), chaveDoFato(JSON.parse(l.payload))])
  return [...porPendencia.values()].some((c) => c.sort().join('|') === alvo)
}
