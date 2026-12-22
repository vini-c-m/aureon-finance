import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { extrairDataTransacao, extrairTextoClassificacao } from '../persistence/repositorio-consulta.js'
import { corrigirClassificacao, obterOrigemClassificacao } from '../persistence/repositorio-classificacao.js'
import {
  provarPagamentosDeFatura,
  type EvidenciaPagamentoEmissor,
  type LancamentoSaidaParaProva
} from '../domain/evidencia-pagamento-fatura.js'
import type { EvidenciaDocumentoFaturaItau } from '../domain/registro-extraido.js'

/**
 * Tipagem de `PagamentoFatura` por PROVA DOCUMENTAL (auditoria forense Pacote 3, F02). Ver `app/domain/evidencia-pagamento-fatura.ts` para o critério.
 *
 * Idempotente e independente da ordem de importação: roda depois de qualquer promoção, olha o estado atual do banco e só tipa o que está provado. Regras de segurança:
 * - só Saída de extrato SEM Tipo Econômico; nunca toca uma linha cuja classificação foi feita por humano (`origem = 'manual'`);
 * - só define `tipoEconomico` (Categoria/Subcategoria intactas); a escrita é a mesma correção auditada (histórico por campo), com origem 'regra';
 * - nenhum vínculo com fatura é criado (isso continua sendo decisão humana na conciliação); nada é apagado.
 */

const ORIGENS_EXTRATO_COM_BOLETO = ['lancamento-santander', 'lancamento-c6', 'lancamento-banco-a'] as const

export function normalizarTextoObservado(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

const PAGAMENTO_NA_FATURA_C6 = /^pag(amento)?\.?\s+(de\s+)?fatura/

async function carregarLancamentos(db: Kysely<Database>): Promise<{ lancamentos: LancamentoSaidaParaProva[] }> {
  const linhas = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .leftJoin('classificacao_financeira as cf', 'cf.entidade_definitiva_id', 'ed.id')
    .select(['ed.id as id', 'ed.valor_principal_centavos as centavos', 'ed.payload_json as payload', 'ip.tipo as origemTipo'])
    .where('ed.tipo', '=', 'transacao')
    .where('ed.excluida_em', 'is', null)
    .where('ip.tipo', 'in', [...ORIGENS_EXTRATO_COM_BOLETO])
    .where('ed.valor_principal_centavos', '<', 0)
    .where('cf.tipo_economico', 'is', null)
    .where((eb) => eb.or([eb('cf.origem', 'is', null), eb('cf.origem', '!=', 'manual')]))
    .execute()
  const lancamentos: LancamentoSaidaParaProva[] = []
  for (const l of linhas) {
    const payload = JSON.parse(l.payload) as Record<string, unknown>
    const data = /^\d{4}-\d{2}-\d{2}/.exec(extrairDataTransacao(l.origemTipo, payload))?.[0]
    if (!data) continue
    lancamentos.push({ id: l.id, data, centavos: -l.centavos, textoNormalizado: normalizarTextoObservado(extrairTextoClassificacao(l.origemTipo, payload)) })
  }
  return { lancamentos }
}

async function carregarEvidenciasItau(db: Kysely<Database>): Promise<EvidenciaPagamentoEmissor[]> {
  const registros = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['re.id as registroId', 're.payload_json as payload'])
    .where('re.tipo', '=', 'itau-fatura-documento')
    .execute()
  const evidencias: EvidenciaPagamentoEmissor[] = []
  for (const r of registros) {
    const doc = JSON.parse(r.payload) as EvidenciaDocumentoFaturaItau
    if (doc.pagamentoAnterior) {
      evidencias.push({ chave: `itau:${r.registroId}:pagamento-anterior`, emissor: 'itau', criterio: 'pagamento-declarado-pela-fatura-seguinte', centavos: doc.pagamentoAnterior.valorCentavos, dataExata: doc.pagamentoAnterior.data, vencimento: null })
    }
    if (doc.totalFaturaCentavos !== null && doc.vencimento !== null) {
      evidencias.push({ chave: `itau:${r.registroId}:total`, emissor: 'itau', criterio: 'total-impresso-na-janela-do-vencimento', centavos: doc.totalFaturaCentavos, dataExata: null, vencimento: doc.vencimento })
    }
  }
  return evidencias
}

async function carregarEvidenciasC6(db: Kysely<Database>): Promise<EvidenciaPagamentoEmissor[]> {
  const itens = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .select(['ed.id as id', 'ed.valor_principal_centavos as centavos', 'ed.payload_json as payload'])
    .where('ed.tipo', '=', 'transacao')
    .where('ed.excluida_em', 'is', null)
    .where('ip.tipo', '=', 'lancamento-fatura-c6')
    .where('ed.valor_principal_centavos', '<', 0)
    .execute()
  const evidencias: EvidenciaPagamentoEmissor[] = []
  for (const i of itens) {
    const payload = JSON.parse(i.payload) as Record<string, unknown>
    const descricao = normalizarTextoObservado(String(payload['descricao'] ?? ''))
    if (!PAGAMENTO_NA_FATURA_C6.test(descricao)) continue
    const data = /^\d{4}-\d{2}-\d{2}/.exec(String(payload['data'] ?? ''))?.[0]
    if (!data) continue
    evidencias.push({ chave: `c6:${i.id}`, emissor: 'c6', criterio: 'pagamento-declarado-na-fatura-c6', centavos: -i.centavos, dataExata: data, vencimento: null })
  }
  return evidencias
}

/** Tudo o que os emissores declaram ter recebido nos documentos importados (a mesma prova decide se um boleto tem evidência). */
export async function carregarEvidenciasDoEmissor(db: Kysely<Database>): Promise<EvidenciaPagamentoEmissor[]> {
  return [...(await carregarEvidenciasItau(db)), ...(await carregarEvidenciasC6(db))]
}

export interface ResultadoProvaPagamentoFatura {
  avaliados: number
  tipados: number
  /** Provados que não puderam ser escritos (classificação mudou no meio) — nunca sobrescreve; a próxima execução reavalia. */
  conflitos: number
}

export async function aplicarProvaDePagamentoDeFatura(db: Kysely<Database>): Promise<ResultadoProvaPagamentoFatura> {
  const { lancamentos } = await carregarLancamentos(db)
  if (lancamentos.length === 0) return { avaliados: 0, tipados: 0, conflitos: 0 }
  const evidencias = [...(await carregarEvidenciasItau(db)), ...(await carregarEvidenciasC6(db))]
  if (evidencias.length === 0) return { avaliados: lancamentos.length, tipados: 0, conflitos: 0 }

  let tipados = 0
  let conflitos = 0
  for (const p of provarPagamentosDeFatura(lancamentos, evidencias)) {
    const origem = await obterOrigemClassificacao(db, p.lancamentoId)
    if (origem.origem === 'manual') continue // decisão humana nunca é sobrescrita
    const r = await corrigirClassificacao(db, p.lancamentoId, origem.versao, { tipoEconomico: { acao: 'definir', valor: 'PagamentoFatura' } }, { origem: 'regra' })
    if (r.sucesso) tipados++
    else conflitos++
  }
  return { avaliados: lancamentos.length, tipados, conflitos }
}
