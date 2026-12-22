import { createHash } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { formatarDinheiro, paraDinheiro } from '../domain/dinheiro.js'
import { lerPayloadValidado, VALIDADORES_REGISTRO } from './validadores-payload.js'
import { assegurarLeituraPermitida, contasBtgSuspensas, leituraBtg, type LeituraBtg } from './repositorio-identidade-conta.js'

/**
 * F13 (G1a — decisão do usuário, 2026-10-16)
 * decisão HUMANA, com evidência obrigatória e rastreável, que qualifica uma
 * linha "JUROS S/ CAPITAL S/ {ativo}" (sem À VISTA/ALUGUEL) da Conta
 * Corrente BTG como à-vista ou aluguel. Nunca inferida por nome de ativo ou
 * repetição de valor — essas duas pistas são explicitamente insuficientes
 * (o próprio corpus real já provou um caso de cada lado com valores
 * idênticos entre meses). Enquanto não houver decisão ativa, a linha fica
 * fora de `listarRendasRecebidasVigentes` e de qualquer total de proventos.
 */

export type DecisaoQualificacaoRenda = 'a-vista' | 'aluguel'

export interface PendenciaQualificacaoRenda {
  documentoFisicoId: string
  provenancia: { aba: string; linha: number }
  descricaoOriginal: string
  naturezaBase: string
  dataCredito: string
  valorCreditado: string
  /** Centavos inteiros exatos — nunca reparsear a string formatada. */
  valorCentavos: number
  ticker: string | null
}

export class DecisaoQualificacaoInvalidaError extends Error {
  constructor(public readonly codigo: 'evidencia-ausente' | 'decisao-ja-ativa' | 'decisao-inexistente') {
    super(`decisão de qualificação de renda recusada: ${codigo}`)
  }
}

/** Linhas pendentes de documentos VIGENTES que ainda NÃO têm decisão humana ativa — para a tela de Pendências. */
export async function listarPendenciasQualificacaoRenda(db: Kysely<Database>): Promise<LeituraBtg<PendenciaQualificacaoRenda>> {
  await assegurarLeituraPermitida(db)
  const suspensas = await contasBtgSuspensas(db)
  const linhas = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .innerJoin('extrato_conta_escopo as es', 'es.documento_fisico_id', 'dp.documento_fisico_id')
    .select(['es.conta_id as conta_id', 'dp.documento_fisico_id as documentoFisicoId', 're.provenancia_json as provenancia', 're.payload_json as payload'])
    .where('re.tipo', '=', 'btg-renda-pendente-qualificacao')
    .where('dp.formato', '=', 'btg')
    .where('dp.capacidade', '=', 'renda-recebida')
    .where('es.estado', '=', 'vigente')
    .where('dp.processamento_versao', '=', (eb) =>
      eb
        .selectFrom('documento_processamento as d2')
        .select((e) => e.fn.max('d2.processamento_versao').as('maxima'))
        .whereRef('d2.documento_fisico_id', '=', 'dp.documento_fisico_id')
        .where('d2.formato', '=', 'btg')
        .where('d2.capacidade', '=', 'renda-recebida')
    )
    .execute()
  if (linhas.length === 0) return leituraBtg([], suspensas)

  const decididas = await db
    .selectFrom('renda_pendente_qualificacao_decisao')
    .select(['documento_fisico_id', 'aba', 'linha'])
    .where('estado', '=', 'ativa')
    .where('documento_fisico_id', 'in', [...new Set(linhas.map((l) => l.documentoFisicoId))])
    .execute()
  const temDecisao = new Set(decididas.map((d) => `${d.documento_fisico_id}#${d.aba}#${d.linha}`))

  const resultado: PendenciaQualificacaoRenda[] = []
  for (const linha of linhas) {
    if (suspensas.has(linha.conta_id)) continue
    const provenancia = JSON.parse(linha.provenancia) as { aba: string; linha: number }
    if (temDecisao.has(`${linha.documentoFisicoId}#${provenancia.aba}#${provenancia.linha}`)) continue
    const p = lerPayloadValidado<{ descricaoOriginal: string; naturezaBase: string; dataCredito: string; valorCreditado: number; ticker: string | null }>(
      linha.payload,
      'btg-renda-pendente-qualificacao',
      VALIDADORES_REGISTRO
    )
    resultado.push({
      documentoFisicoId: linha.documentoFisicoId,
      provenancia,
      descricaoOriginal: p.descricaoOriginal,
      naturezaBase: p.naturezaBase,
      dataCredito: p.dataCredito,
      valorCreditado: formatarDinheiro(paraDinheiro(p.valorCreditado)),
      valorCentavos: paraDinheiro(p.valorCreditado).centavos,
      ticker: p.ticker
    })
  }
  return leituraBtg(resultado.sort(
    (a, b) => a.dataCredito.localeCompare(b.dataCredito) || a.documentoFisicoId.localeCompare(b.documentoFisicoId) || a.provenancia.linha - b.provenancia.linha
  ), suspensas)
}

export interface DecidirQualificacaoRendaInput {
  documentoFisicoId: string
  provenancia: { aba: string; linha: number }
  decisao: DecisaoQualificacaoRenda
  /** Justificativa humana obrigatória (nunca nome de ativo ou repetição de valor sozinhos) — texto livre, nunca vazio. */
  evidencia: string
}

const chaveDecisao = (input: DecidirQualificacaoRendaInput) =>
  createHash('sha256')
    .update(JSON.stringify({ t: 'qualificacao-renda', d: input.documentoFisicoId, a: input.provenancia.aba, l: input.provenancia.linha, de: input.decisao, ev: input.evidencia.trim() }))
    .digest('hex')

/**
 * Registra a decisão humana. Idempotente para o MESMO pedido exato (mesma linha, mesma decisão, mesma
 * evidência) — reenviar não duplica. Uma decisão ativa diferente para a mesma linha é recusada
 * explicitamente (nunca sobrescrita silenciosamente); revogar primeiro é o caminho para redecidir.
 */
export async function decidirQualificacaoRenda(db: Kysely<Database>, input: DecidirQualificacaoRendaInput): Promise<{ resultado: 'aplicado' | 'sem-alteracao' }> {
  const evidencia = input.evidencia.trim()
  if (evidencia.length === 0) throw new DecisaoQualificacaoInvalidaError('evidencia-ausente')
  const chave = chaveDecisao({ ...input, evidencia })

  return db.transaction().execute(async (trx) => {
    const ativa = await trx
      .selectFrom('renda_pendente_qualificacao_decisao')
      .select(['chave_solicitacao'])
      .where('documento_fisico_id', '=', input.documentoFisicoId)
      .where('aba', '=', input.provenancia.aba)
      .where('linha', '=', input.provenancia.linha)
      .where('estado', '=', 'ativa')
      .executeTakeFirst()
    if (ativa) {
      if (ativa.chave_solicitacao === chave) return { resultado: 'sem-alteracao' as const }
      throw new DecisaoQualificacaoInvalidaError('decisao-ja-ativa')
    }
    const agora = new Date().toISOString()
    await trx
      .insertInto('renda_pendente_qualificacao_decisao')
      .values({
        documento_fisico_id: input.documentoFisicoId,
        aba: input.provenancia.aba,
        linha: input.provenancia.linha,
        decisao: input.decisao,
        evidencia,
        chave_solicitacao: chave,
        estado: 'ativa',
        versao: 1,
        criado_em: agora,
        atualizado_em: agora
      })
      .execute()
    return { resultado: 'aplicado' as const }
  })
}

export interface RevogarQualificacaoRendaInput {
  documentoFisicoId: string
  provenancia: { aba: string; linha: number }
}

/** Revoga a decisão ativa (nunca apaga) — a linha volta a ficar pendente até uma nova decisão. */
export async function revogarQualificacaoRenda(db: Kysely<Database>, input: RevogarQualificacaoRendaInput): Promise<{ resultado: 'aplicado' | 'sem-alteracao' }> {
  return db.transaction().execute(async (trx) => {
    const ativa = await trx
      .selectFrom('renda_pendente_qualificacao_decisao')
      .select(['id', 'versao'])
      .where('documento_fisico_id', '=', input.documentoFisicoId)
      .where('aba', '=', input.provenancia.aba)
      .where('linha', '=', input.provenancia.linha)
      .where('estado', '=', 'ativa')
      .executeTakeFirst()
    if (!ativa) return { resultado: 'sem-alteracao' as const }
    await trx
      .updateTable('renda_pendente_qualificacao_decisao')
      .set({ estado: 'revogada', versao: ativa.versao + 1, atualizado_em: new Date().toISOString() })
      .where('id', '=', ativa.id)
      .where('versao', '=', ativa.versao)
      .execute()
    return { resultado: 'aplicado' as const }
  })
}
