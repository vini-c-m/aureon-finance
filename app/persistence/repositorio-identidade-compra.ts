import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { lerPayloadEntidadeValidado } from './validadores-entidade.js'
import { lerPayloadValidado, VALIDADORES_PROPOSTA } from './validadores-payload.js'
import { extrairDataTransacao, extrairDescricaoTransacao } from './repositorio-consulta.js'
import { mapaPeriodoPorVencimentoSantander } from './repositorio-competencia.js'
import { converterParaEntidade } from './repositorio-promocao.js'
import { BANCO_POR_ORIGEM, comercianteCanonico, diaMesDaCompra, mesAbsoluto, mesTexto, type BancoCompra, type IdentidadeCompra, type Parcela } from '../domain/impressao-compra.js'

/**
 * Identidade de COMPRA de uma linha de fatura de cartão já importada — o insumo das impressões `linha`/`mes`/`plano` (`impressao-compra.ts`). Só leitura.
 * Linha que não é de fatura de cartão (extrato, PIX, posição) não tem identidade de compra: `null`.
 */
export interface IdentidadeCompraLinha extends IdentidadeCompra {
  entidadeId: number
  /** Processamento do documento de onde a linha veio: as linhas "gêmeas" (mesma compra repetida na fatura) são contadas dentro dele. */
  processamentoId: number
  /** Descrição como a fatura a traz (para exportar a decisão — M4); nunca sai por IPC. */
  descricao: string
}

/** O que identifica a linha dentro da fatura, sem o mês: banco + comerciante + parcela + valor (+ data da compra, quando a decisão é da linha exata). */
export interface ChaveGemea {
  banco: BancoCompra
  compacto: string
  parcela: Parcela | null
  centavos: number
  dataCompra: string | null
}

function parcelaDoPayload(payload: Record<string, unknown>): Parcela | null {
  const p = payload['parcela']
  if (p === null || typeof p !== 'object') return null
  const { parcelaAtual, totalParcelas } = p as Record<string, unknown>
  return Number.isInteger(parcelaAtual) && Number.isInteger(totalParcelas) && (totalParcelas as number) >= 2 ? { atual: parcelaAtual as number, total: totalParcelas as number } : null
}

/** Mesma leitura para a linha definitiva e para o item ainda em preparação: o payload é o mesmo contrato. */
function chaveDaLinha(origemTipo: string, payload: Record<string, unknown>, centavos: number): (ChaveGemea & { descricao: string }) | null {
  const banco = BANCO_POR_ORIGEM[origemTipo]
  if (banco === undefined) return null
  const descricao = extrairDescricaoTransacao(origemTipo, payload)
  const canonico = comercianteCanonico(banco, descricao)
  if (canonico.compacto === '') return null
  const parcela = parcelaDoPayload(payload) ?? canonico.parcela
  return { banco, compacto: canonico.compacto, parcela, centavos, dataCompra: diaMesDaCompra(extrairDataTransacao(origemTipo, payload)) ?? canonico.dataCompra, descricao }
}

/**
 * Meses em que a planilha do usuário pode ter registrado a linha (o mês da FATURA)
 * - Santander: o período da linha (competência declarada ou vencimento — nunca a data da compra, que só prova dd/mm); sem ele, o vencimento do documento.
 * - C6: a data da compra é completa e a fatura fecha no fim do mês — um ou dois meses depois da compra (mais a parcela, se houver).
 * - Itaú: nenhuma regra de mês comprovada — só as impressões `linha` e `plano`.
 */
function mesesDaFatura(origemTipo: string, payload: Record<string, unknown>, parcela: Parcela | null, periodo: { ano: number | null; mes: number | null }, vencimento: { ano: number; mes: number } | undefined): string[] {
  if (origemTipo === 'lancamento-fatura-santander') {
    if (periodo.ano !== null && periodo.mes !== null) return [mesTexto(mesAbsoluto(periodo.ano, periodo.mes))]
    return vencimento ? [mesTexto(mesAbsoluto(vencimento.ano, vencimento.mes))] : []
  }
  if (origemTipo === 'lancamento-fatura-c6') {
    const m = /^(\d{4})-(\d{2})-\d{2}/.exec(String(payload['data'] ?? ''))
    if (!m) return []
    const base = mesAbsoluto(Number(m[1]), Number(m[2])) + (parcela === null ? 0 : parcela.atual - 1)
    return [mesTexto(base + 1), mesTexto(base + 2)]
  }
  return []
}

export async function obterIdentidadeCompra(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<IdentidadeCompraLinha | null> {
  const l = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('ed.id', '=', entidadeDefinitivaId)
    .where('ed.tipo', '=', 'transacao')
    .where('ed.excluida_em', 'is', null)
    .select(['ed.payload_json', 'ed.valor_principal_centavos', 'ed.periodo_ano', 'ed.periodo_mes', 'ip.tipo as origemTipo', 're.processamento_id as processamentoId', 'dp.documento_fisico_id as documentoFisicoId'])
    .executeTakeFirst()
  if (!l || BANCO_POR_ORIGEM[l.origemTipo] === undefined) return null
  const payload = lerPayloadEntidadeValidado<Record<string, unknown>>(l.payload_json, l.origemTipo)
  const chave = chaveDaLinha(l.origemTipo, payload, l.valor_principal_centavos)
  if (chave === null) return null
  const vencimento = l.origemTipo === 'lancamento-fatura-santander' && (l.periodo_ano === null || l.periodo_mes === null) ? (await mapaPeriodoPorVencimentoSantander(db, [l.documentoFisicoId])).get(l.documentoFisicoId) : undefined
  return { ...chave, entidadeId: entidadeDefinitivaId, processamentoId: l.processamentoId, mesesFatura: mesesDaFatura(l.origemTipo, payload, chave.parcela, { ano: l.periodo_ano, mes: l.periodo_mes }, vencimento) }
}

const mesmaParcela = (a: Parcela | null, b: Parcela | null) => (a === null ? b === null : b !== null && a.atual === b.atual && a.total === b.total)

/**
 * Quantas linhas do MESMO processamento do documento são a mesma compra (gêmeas) — contadas entre os ITENS da fatura, já promovidos ou não: na importação as linhas
 * viram definitivas uma a uma, e a primeira gêmea seria classificada antes de a segunda existir. Com `dataCompra`, conta só as da mesma data (decisão da linha exata).
 */
export async function contarComprasGemeas(db: Kysely<Database>, processamentoId: number, alvo: ChaveGemea, comData: boolean): Promise<number> {
  const itens = await db
    .selectFrom('item_proposto as ip')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .where('re.processamento_id', '=', processamentoId)
    .where('ip.tipo', '=', Object.entries(BANCO_POR_ORIGEM).find(([, b]) => b === alvo.banco)![0])
    .select(['ip.tipo', 'ip.payload_json'])
    .execute()
  let n = 0
  for (const i of itens) {
    let c: ReturnType<typeof chaveDaLinha>
    try {
      const conversao = converterParaEntidade(i.tipo, lerPayloadValidado<unknown>(i.payload_json, i.tipo, VALIDADORES_PROPOSTA))
      c = chaveDaLinha(i.tipo, conversao.payload as Record<string, unknown>, conversao.valorPrincipal.centavos)
    } catch {
      continue
    }
    if (c && c.compacto === alvo.compacto && c.centavos === alvo.centavos && mesmaParcela(c.parcela, alvo.parcela) && (!comData || c.dataCompra === alvo.dataCompra)) n += 1
  }
  return n
}
