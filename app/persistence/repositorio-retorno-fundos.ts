import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import {
  agruparRetornoInformado,
  type DocumentoRetornoInformado,
  type GrupoRetornoInformado
} from '../domain/retorno-informado.js'
import { lerPayloadValidado, VALIDADORES_REGISTRO } from './validadores-payload.js'
import { assegurarLeituraPermitida, contasBtgSuspensas } from './repositorio-identidade-conta.js'

/**
 * Leitura do retorno informado (página Performance). Por documento SÓ a
 * versão mais recente da capacidade `retorno-fundos`. Nada é recalculado:
 * os percentuais são os publicados. XP entra apenas como contagem — a janela
 * do percentual XP não é comprovada, então o valor nunca é exposto.
 */

export interface LeituraRetornoInformado {
  contasSuspensas: string[]
  grupos: GrupoRetornoInformado[]
  /** Fundos XP com retorno percentual no documento mais recente — período do retorno NÃO identificado. `null` se não há documento XP. */
  xpRetornoSemPeriodo: { fundos: number } | null
}

interface PayloadDocumento {
  contaId: string
  contaMascarada: string
  periodoInicio: string
  periodoFim: string
  emitidoEm: string
}

type PayloadFundo = DocumentoRetornoInformado['fundos'][number]

export async function listarRetornoInformado(db: Kysely<Database>): Promise<LeituraRetornoInformado> {
  await assegurarLeituraPermitida(db)
  const suspensas = await contasBtgSuspensas(db)

  const linhas = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['dp.documento_fisico_id as documentoFisicoId', 're.tipo as tipo', 're.payload_json as payload', 're.ordem as ordem'])
    .where('re.tipo', 'in', ['btg-fundos-documento', 'btg-retorno-fundo'])
    .where('dp.formato', '=', 'btg')
    .where('dp.capacidade', '=', 'retorno-fundos')
    .where('dp.processamento_versao', '=', (eb) =>
      eb
        .selectFrom('documento_processamento as d2')
        .select((e) => e.fn.max('d2.processamento_versao').as('maxima'))
        .whereRef('d2.documento_fisico_id', '=', 'dp.documento_fisico_id')
        .where('d2.formato', '=', 'btg')
        .where('d2.capacidade', '=', 'retorno-fundos')
    )
    .orderBy('dp.documento_fisico_id')
    .orderBy('re.ordem')
    .execute()

  const porDocumento = new Map<string, { meta: PayloadDocumento | null; fundos: PayloadFundo[] }>()
  for (const l of linhas) {
    const entrada = porDocumento.get(l.documentoFisicoId) ?? { meta: null, fundos: [] }
    porDocumento.set(l.documentoFisicoId, entrada)
    if (l.tipo === 'btg-fundos-documento') {
      entrada.meta = lerPayloadValidado<PayloadDocumento>(l.payload, 'btg-fundos-documento', VALIDADORES_REGISTRO)
    } else {
      entrada.fundos.push(lerPayloadValidado<PayloadFundo>(l.payload, 'btg-retorno-fundo', VALIDADORES_REGISTRO))
    }
  }

  const documentos: DocumentoRetornoInformado[] = []
  for (const [documentoFisicoId, { meta, fundos }] of porDocumento) {
    if (!meta || suspensas.has(meta.contaId)) continue // sem metadados do documento não há competência: não se infere
    documentos.push({
      documentoFisicoId,
      contaId: meta.contaId,
      contaMascarada: meta.contaMascarada,
      periodoInicio: meta.periodoInicio,
      periodoFim: meta.periodoFim,
      emitidoEm: meta.emitidoEm,
      fundos: fundos.map((f) => ({
        nomeFundo: f.nomeFundo,
        benchmark: f.benchmark,
        mes: f.mes,
        ano: f.ano,
        dozeMeses: f.dozeMeses,
        posicao: f.posicao,
        aplicacoesLiquidas: f.aplicacoesLiquidas,
        resgatesLiquidos: f.resgatesLiquidos
      }))
    })
  }

  // XP: só contagem do processamento mais recente (nunca o percentual, nunca um período).
  const ultimoXp = await db
    .selectFrom('documento_processamento')
    .select((e) => e.fn.max('id').as('id'))
    .where('formato', '=', 'xp-posicao')
    .where('capacidade', '=', 'posicao')
    .executeTakeFirst()
  let xp: LeituraRetornoInformado['xpRetornoSemPeriodo'] = null
  if (ultimoXp?.id != null) {
    const r = await db
      .selectFrom('registro_extraido')
      .select((e) => e.fn.countAll<number>().as('n'))
      .where('processamento_id', '=', ultimoXp.id)
      .where('tipo', '=', 'xp-posicao-fundo')
      .executeTakeFirst()
    const n = Number(r?.n ?? 0)
    if (n > 0) xp = { fundos: n }
  }

  return { grupos: agruparRetornoInformado(documentos), xpRetornoSemPeriodo: xp, contasSuspensas: [...suspensas.keys()].sort() }
}
