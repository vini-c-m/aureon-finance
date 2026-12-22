import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { lerPayloadValidado, VALIDADORES_PROPOSTA } from './validadores-payload.js'
import { buscarDecisoesResolvidasPorItem } from './repositorio-decisao.js'
import { listarContasDosDocumentosBtg } from './repositorio-conta-documento-btg.js'
import { resolverTitularesDeclarados } from './repositorio-titularidade.js'

/**
 * Proventos "A receber" ("Valores em Trânsito"): linhas provisionadas SEM data de pagamento (`N/D`) que nunca viraram receita.
 * Não são decisão humana nem recebimento — a data do crédito virá da Conta Corrente. A mesma provisão reaparece em cada extrato da mesma
 * conta, então só vale o extrato mais recente (maior fim de período) de cada conta; contas distintas somam (são provisões distintas).
 * Extrato sem conta provada pelo próprio documento não é agrupado (cada documento é sua própria "conta"): nunca presume identidade.
 * Leitura pura: não promove, não altera item algum.
 */
export interface ProventoAReceberLinha {
  descricao: string
  tipoProvento: string
  /** Valor da fonte, em reais (decimal exato do payload) — formatado só na camada de aplicação. */
  valor: number
  /** Conta (HMAC opaco) do extrato, ou `null` quando o documento não a prova. Nunca sai da aplicação. */
  contaId: string | null
  documentoFisicoId: string
  /** Titular declarado (humano ou automático) da conta/documento, ou `null`. */
  titular: string | null
}

export async function listarProventosAReceber(db: Kysely<Database>): Promise<ProventoAReceberLinha[]> {
  const linhas = await db
    .selectFrom('item_proposto as ip')
    .leftJoin('entidade_definitiva as ed', 'ed.item_proposto_id', 'ip.id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .where('ip.tipo', '=', 'receita-btg')
    .where('ed.id', 'is', null)
    .select(['ip.id as id', 'ip.payload_json as payload', 'dp.documento_fisico_id as documentoFisicoId'])
    .orderBy('ip.id')
    .execute()
  if (linhas.length === 0) return []

  const resolvidas = await buscarDecisoesResolvidasPorItem(db, linhas.map((l) => l.id))
  const itens = linhas
    .map((l) => ({ ...l, p: lerPayloadValidado<{ descricao: string; tipoProvento: string; dataLiquidacao: string | null; valor: number }>(l.payload, 'receita-btg', VALIDADORES_PROPOSTA) }))
    .filter((i) => i.p.dataLiquidacao === null && !(resolvidas.get(i.id) ?? []).includes('btg-receita-data-liquidacao-ausente'))
  if (itens.length === 0) return []

  const documentos = [...new Set(itens.map((i) => i.documentoFisicoId))]
  const contas = await listarContasDosDocumentosBtg(db, documentos)
  const escopos = await db
    .selectFrom('extrato_conta_escopo')
    .select(['documento_fisico_id', 'periodo_fim', 'estado'])
    .where('documento_fisico_id', 'in', documentos)
    .execute()
  const fimDoPeriodo = new Map(escopos.filter((e) => e.estado === 'vigente').map((e) => [e.documento_fisico_id, e.periodo_fim]))

  // Extrato vigente mais recente por conta.
  const maisRecentePorConta = new Map<string, { documento: string; fim: string }>()
  for (const doc of documentos) {
    const conta = contas.get(doc)
    if (conta === undefined) continue
    const fim = fimDoPeriodo.get(doc)
    if (fim === undefined) continue // extrato não vigente (substituído/rejeitado/conflito): não vale
    const atual = maisRecentePorConta.get(conta)
    if (!atual || fim > atual.fim) maisRecentePorConta.set(conta, { documento: doc, fim })
  }
  const valem = (doc: string): boolean => {
    const conta = contas.get(doc)
    return conta === undefined ? true : maisRecentePorConta.get(conta)?.documento === doc
  }

  const selecionados = itens.filter((i) => valem(i.documentoFisicoId))
  const titulares = await resolverTitularesDeclarados(db, [...new Set(selecionados.map((i) => i.documentoFisicoId))])
  return selecionados.map((i) => ({
    descricao: i.p.descricao,
    tipoProvento: i.p.tipoProvento,
    valor: i.p.valor,
    contaId: contas.get(i.documentoFisicoId) ?? null,
    documentoFisicoId: i.documentoFisicoId,
    titular: titulares.get(i.documentoFisicoId) ?? null
  }))
}
