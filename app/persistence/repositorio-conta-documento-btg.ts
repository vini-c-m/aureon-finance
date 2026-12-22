import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { lerPayloadValidado, VALIDADORES_REGISTRO } from './validadores-payload.js'

/**
 * Conta (HMAC opaco: agência + conta controle da Capa, mesmo namespace nas duas fontes) de cada documento BTG, quando o PRÓPRIO
 * documento a provou: escopo do extrato da Conta Corrente (`extrato_conta_escopo`) ou metadados da aba Fundos (`btg-fundos-documento`,
 * retorno-fundos). Documento sem nenhuma das duas fontes fica FORA do mapa (conta desconhecida — nunca presumida). Duas fontes que
 * discordam sobre a conta do mesmo documento também deixam o documento fora (identidade incerta). O HMAC nunca sai da aplicação.
 */
export async function listarContasDosDocumentosBtg(db: Kysely<Database>, documentoFisicoIds: readonly string[]): Promise<Map<string, string>> {
  const ids = [...new Set(documentoFisicoIds)]
  const candidatos = new Map<string, Set<string>>()
  const adicionar = (documento: string, conta: string) => candidatos.set(documento, (candidatos.get(documento) ?? new Set<string>()).add(conta))
  if (ids.length === 0) return new Map()

  const escopos = await db.selectFrom('extrato_conta_escopo').select(['documento_fisico_id', 'conta_id']).where('documento_fisico_id', 'in', ids).execute()
  for (const e of escopos) adicionar(e.documento_fisico_id, e.conta_id)

  const metas = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['dp.documento_fisico_id as documentoFisicoId', 're.payload_json as payload'])
    .where('re.tipo', '=', 'btg-fundos-documento')
    .where('dp.documento_fisico_id', 'in', ids)
    .execute()
  for (const m of metas) {
    const meta = lerPayloadValidado<{ contaId: string }>(m.payload, 'btg-fundos-documento', VALIDADORES_REGISTRO)
    adicionar(m.documentoFisicoId, meta.contaId)
  }

  const resultado = new Map<string, string>()
  for (const [documento, contas] of candidatos) if (contas.size === 1) resultado.set(documento, [...contas][0]!)
  return resultado
}
