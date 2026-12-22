import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import type { CandidataCorrespondencia, LadoCorrespondencia } from '../domain/correspondencia-fluxo.js'
import { assegurarLeituraPermitida, contasBtgSuspensas } from './repositorio-identidade-conta.js'

/**
 * Persistência das correspondências CANDIDATAS (opção C): só referências às evidências
 * documentais, critérios observados e nível de confiança. Nunca copia texto de documento, nunca
 * classifica, nunca apaga: uma candidata que deixa de ser sustentada pela evidência vigente fica
 * `ativa = 0` (com motivo), e volta a `ativa = 1` se a mesma coincidência reaparecer — o id é
 * determinístico (tipo + referências), então reprocessar nunca duplica.
 */

export interface CandidataPersistida extends CandidataCorrespondencia {
  estadoEvidencia: 'vigente' | 'temporariamente-suspenso' | 'nao-vigente'
  ativa: boolean
  motivoInativa: string | null
}

/** A suspensão não muda a evidência documental nem o estado persistido da candidata. */
async function referenciasSuspensas(db: Kysely<Database>): Promise<(referencia: string) => boolean> {
  await assegurarLeituraPermitida(db)
  const contas = [...(await contasBtgSuspensas(db)).keys()]
  const documentos = contas.length === 0 ? [] : await db.selectFrom('extrato_conta_escopo')
    .select('documento_fisico_id').where('conta_id', 'in', contas).execute()
  const prefixos = documentos.map(d => `${d.documento_fisico_id}#`)
  return referencia => prefixos.some(p => referencia.startsWith(p))
}

export interface ResultadoSincronizacaoCandidatas {
  contasSuspensas?: string[]
  criadas: number
  atualizadas: number
  reativadas: number
  desativadas: number
  inalteradas: number
}

/** Referência estável de um lançamento do extrato Santander: documento (hash) + posição documental + ordem de extração. */
export function referenciaLancamentoSantander(documentoFisicoId: string, provenancia: { aba: string; linha: number }, ordem: number): string {
  return `${documentoFisicoId}#${provenancia.aba}#${provenancia.linha}#${ordem}`
}

/**
 * Lançamentos do extrato Santander dos documentos de escopo `vigente`, versão mais recente da capacidade por documento.
 * Só data, sentido e valor (nunca descrição nem complemento, que podem trazer dado pessoal de terceiro).
 */
export async function listarLancamentosSantanderVigentes(db: Kysely<Database>): Promise<LadoCorrespondencia[]> {
  const linhas = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .innerJoin('extrato_santander_escopo as es', 'es.documento_fisico_id', 'dp.documento_fisico_id')
    .select([
      'dp.documento_fisico_id as documentoFisicoId',
      'es.conta_id as contaId',
      're.provenancia_json as provenancia',
      're.payload_json as payload',
      're.ordem as ordem'
    ])
    .where('re.tipo', '=', 'santander-conta-corrente')
    .where('dp.formato', '=', 'santander')
    .where('es.estado', '=', 'vigente')
    .where('dp.processamento_versao', '=', (eb) =>
      eb
        .selectFrom('documento_processamento as d2')
        .select((e) => e.fn.max('d2.processamento_versao').as('maxima'))
        .whereRef('d2.documento_fisico_id', '=', 'dp.documento_fisico_id')
        .where('d2.formato', '=', 'santander')
    )
    .orderBy('dp.documento_fisico_id')
    .orderBy('re.ordem')
    .execute()

  return linhas.map((l) => {
    const p = JSON.parse(l.payload) as { dataLancamento: string; valorNormalizado: number }
    const provenancia = JSON.parse(l.provenancia) as { aba: string; linha: number }
    const centavos = Math.round(p.valorNormalizado * 100)
    return {
      referencia: referenciaLancamentoSantander(l.documentoFisicoId, provenancia, l.ordem),
      contaId: l.contaId,
      data: p.dataLancamento,
      sentido: centavos >= 0 ? ('entrada' as const) : ('saida' as const),
      valorCentavos: Math.abs(centavos)
    }
  })
}

export async function listarCandidatas(db: Kysely<Database>, filtro?: { apenasAtivas?: boolean }): Promise<CandidataPersistida[]> {
  const suspensa = await referenciasSuspensas(db)
  let q = db.selectFrom('fluxo_correspondencia_candidata').selectAll().orderBy('id')
  if (filtro?.apenasAtivas) q = q.where('ativa', '=', 1)
  const linhas = await q.execute()
  return linhas.map((l) => ({
    id: l.id,
    tipo: l.tipo as CandidataCorrespondencia['tipo'],
    referenciaBtg: l.referencia_btg,
    referenciaContraparte: l.referencia_contraparte,
    confianca: l.confianca as CandidataCorrespondencia['confianca'],
    criterios: JSON.parse(l.criterios_json) as CandidataCorrespondencia['criterios'],
    ativa: l.ativa === 1,
    motivoInativa: l.motivo_inativa,
    estadoEvidencia: l.ativa === 0 ? 'nao-vigente' : suspensa(l.referencia_btg) || suspensa(l.referencia_contraparte) ? 'temporariamente-suspenso' : 'vigente'
  }))
}

/**
 * Sincroniza as candidatas persistidas com o conjunto recém-calculado, numa única transação.
 * Idempotente: o mesmo conjunto de entrada nunca altera nada (`inalteradas`). Nada é apagado.
 */
export async function sincronizarCandidatas(
  db: Kysely<Database>,
  calculadas: readonly CandidataCorrespondencia[],
  agora: string = new Date().toISOString()
): Promise<ResultadoSincronizacaoCandidatas> {
  return db.transaction().execute(async (trx) => {
    const suspensa = await referenciasSuspensas(trx)
    const existentes = new Map((await trx.selectFrom('fluxo_correspondencia_candidata').selectAll().execute()).map((l) => [l.id, l]))
    const resultado: ResultadoSincronizacaoCandidatas = { criadas: 0, atualizadas: 0, reativadas: 0, desativadas: 0, inalteradas: 0 }
    const contas = [...(await contasBtgSuspensas(trx)).keys()].sort()
    if (contas.length > 0) resultado.contasSuspensas = contas
    const vistos = new Set<string>()

    for (const c of calculadas) {
      if (suspensa(c.referenciaBtg) || suspensa(c.referenciaContraparte)) continue
      vistos.add(c.id)
      const criteriosJson = JSON.stringify(c.criterios)
      const atual = existentes.get(c.id)
      if (!atual) {
        await trx
          .insertInto('fluxo_correspondencia_candidata')
          .values({
            id: c.id,
            tipo: c.tipo,
            referencia_btg: c.referenciaBtg,
            referencia_contraparte: c.referenciaContraparte,
            confianca: c.confianca,
            criterios_json: criteriosJson,
            ativa: 1,
            motivo_inativa: null,
            criado_em: agora,
            atualizado_em: agora
          })
          .execute()
        resultado.criadas += 1
        continue
      }
      const mudou = atual.confianca !== c.confianca || atual.criterios_json !== criteriosJson
      if (atual.ativa === 1 && !mudou) {
        resultado.inalteradas += 1
        continue
      }
      await trx
        .updateTable('fluxo_correspondencia_candidata')
        .set({ confianca: c.confianca, criterios_json: criteriosJson, ativa: 1, motivo_inativa: null, atualizado_em: agora })
        .where('id', '=', c.id)
        .execute()
      if (atual.ativa === 0) resultado.reativadas += 1
      else resultado.atualizadas += 1
    }

    for (const [id, atual] of existentes) {
      if (vistos.has(id) || atual.ativa === 0) continue
      if (suspensa(atual.referencia_btg) || suspensa(atual.referencia_contraparte)) {
        resultado.inalteradas += 1
        continue
      }
      await trx
        .updateTable('fluxo_correspondencia_candidata')
        .set({ ativa: 0, motivo_inativa: 'evidencia-nao-vigente-ou-nao-coincide', atualizado_em: agora })
        .where('id', '=', id)
        .execute()
      resultado.desativadas += 1
    }
    return resultado
  })
}
