import type { Kysely, Transaction } from 'kysely'
import type { Database } from './schema.js'
import type { ProvaCalculada } from '../domain/prova-transferencia-propria.js'
import { grupoContasBtg } from './continuidade-btg.js'
import { extrairTextoClassificacao, filtrarSantanderNaQuery, type OpcoesLeituraTransacoes } from './repositorio-consulta.js'
import { extrairContraparteTedRecebidaC6, type ContraparteTedRecebidaC6 } from '../domain/pix-proprio.js'

/**
 * Persistência da prova documental de transferência própria. Dois conjuntos, ambos DERIVADOS de documentos importados
 * - fingerprints (HMAC) do nome do titular de cada conta BTG, gravados na importação do extrato (idempotente: mesmo documento, mesmas linhas);
 * - as provas calculadas por lançamento, recalculadas por inteiro a cada rodada (o que deixou de ser provado sai; o que passou a ser entra).
 * Nenhum nome é gravado. Nada aqui classifica: a classificação lê `temProva`.
 */
type Db = Kysely<Database> | Transaction<Database>

export async function registrarTitularDocumental(db: Db, contaId: string, variantes: ReadonlyArray<{ hmac: string; completa: boolean }>): Promise<void> {
  if (variantes.length === 0) return
  for (const v of variantes) {
    await db
      .insertInto('titular_documental_variante')
      .values({ conta_id: contaId, variante_hmac: v.hmac, completa: v.completa ? 1 : 0 })
      .onConflict((oc) => oc.columns(['conta_id', 'variante_hmac']).doNothing())
      .execute()
  }
}

export interface VarianteDeTitular {
  /** Conta BTG canônica (grupo de continuidade), nunca o nome. */
  contaId: string
  completa: boolean
}

/** hmac → contas cujo titular tem essa forma. A conta é canonizada pelo grupo de continuidade, como as pernas BTG. */
export async function listarVariantesTitular(db: Kysely<Database>): Promise<Map<string, VarianteDeTitular[]>> {
  const linhas = await db.selectFrom('titular_documental_variante').select(['conta_id', 'variante_hmac', 'completa']).execute()
  const canonica = new Map<string, string>()
  const mapa = new Map<string, VarianteDeTitular[]>()
  for (const l of linhas) {
    if (!canonica.has(l.conta_id)) canonica.set(l.conta_id, (await grupoContasBtg(db, l.conta_id))[0] ?? l.conta_id)
    const lista = mapa.get(l.variante_hmac) ?? []
    const contaId = canonica.get(l.conta_id)!
    if (!lista.some((x) => x.contaId === contaId && x.completa === (l.completa === 1))) lista.push({ contaId, completa: l.completa === 1 })
    mapa.set(l.variante_hmac, lista)
  }
  return mapa
}

export interface ResultadoSubstituicaoProvas {
  /** Lançamentos que passaram a ter prova. */
  adicionadas: number[]
  /** Lançamentos que perderam a prova. */
  removidas: number[]
  mantidas: number
}

/** Troca o conjunto de provas pelo recém-calculado, atomicamente. Idempotente: o mesmo conjunto não altera nada. */
export async function substituirProvas(db: Kysely<Database>, provas: readonly ProvaCalculada[], agora: string = new Date().toISOString()): Promise<ResultadoSubstituicaoProvas> {
  return db.transaction().execute(async (trx) => {
    const atuais = await trx.selectFrom('transferencia_propria_prova').selectAll().execute()
    const porId = new Map(atuais.map((p) => [p.entidade_definitiva_id, p]))
    const novas = new Map(provas.map((p) => [p.entidadeId, p]))
    const resultado: ResultadoSubstituicaoProvas = { adicionadas: [], removidas: [], mantidas: 0 }
    for (const p of atuais) {
      if (!novas.has(p.entidade_definitiva_id)) {
        await trx.deleteFrom('transferencia_propria_prova').where('entidade_definitiva_id', '=', p.entidade_definitiva_id).execute()
        resultado.removidas.push(p.entidade_definitiva_id)
      }
    }
    for (const p of provas) {
      const antes = porId.get(p.entidadeId)
      if (antes === undefined) {
        await trx.insertInto('transferencia_propria_prova').values({ entidade_definitiva_id: p.entidadeId, prova: p.prova, titular_conta_id: p.titularContaId, par_referencia: p.parReferencia, calculada_em: agora }).execute()
        resultado.adicionadas.push(p.entidadeId)
      } else if (antes.prova !== p.prova || antes.titular_conta_id !== p.titularContaId || antes.par_referencia !== p.parReferencia) {
        await trx.updateTable('transferencia_propria_prova').set({ prova: p.prova, titular_conta_id: p.titularContaId, par_referencia: p.parReferencia, calculada_em: agora }).where('entidade_definitiva_id', '=', p.entidadeId).execute()
        resultado.adicionadas.push(p.entidadeId)
      } else {
        resultado.mantidas += 1
      }
    }
    return resultado
  })
}

/** Provas `btg` por referência do fluxo BTG pareado (a perna BTG da transferência própria); fonte do efeito comprovado dos fluxos. */
export async function listarProvasBtgPorFluxo(db: Kysely<Database>): Promise<Map<string, { titularContaId: string }>> {
  const linhas = await db.selectFrom('transferencia_propria_prova').select(['par_referencia', 'titular_conta_id']).where('prova', '=', 'btg').execute()
  return new Map(linhas.map((l) => [l.par_referencia, { titularContaId: l.titular_conta_id }]))
}

/** `entre-titulares`: a contraparte é o titular de OUTRA conta importada (ex.: pai ↔ filha) — transferência entre contas, não é própria nem Entrada/Saída. */
export type NaturezaTransferenciaPropria = 'comprovada' | 'presumida' | 'entre-titulares'

/** Troca o conjunto de presunções pelo recém-calculado, atomicamente. Idempotente. Uma linha que ganhou prova sai daqui (comprovada substitui presumida). */
export async function substituirPresuncoes(
  db: Kysely<Database>,
  presuncoes: readonly { entidadeId: number; titularContaId: string }[],
  agora: string = new Date().toISOString()
): Promise<ResultadoSubstituicaoProvas> {
  return db.transaction().execute(async (trx) => {
    const atuais = await trx.selectFrom('transferencia_propria_presuncao').selectAll().execute()
    const porId = new Map(atuais.map((p) => [p.entidade_definitiva_id, p]))
    const novas = new Map(presuncoes.map((p) => [p.entidadeId, p]))
    const resultado: ResultadoSubstituicaoProvas = { adicionadas: [], removidas: [], mantidas: 0 }
    for (const p of atuais) {
      if (!novas.has(p.entidade_definitiva_id)) {
        await trx.deleteFrom('transferencia_propria_presuncao').where('entidade_definitiva_id', '=', p.entidade_definitiva_id).execute()
        resultado.removidas.push(p.entidade_definitiva_id)
      }
    }
    for (const p of presuncoes) {
      const antes = porId.get(p.entidadeId)
      if (antes === undefined) {
        await trx.insertInto('transferencia_propria_presuncao').values({ entidade_definitiva_id: p.entidadeId, titular_conta_id: p.titularContaId, calculada_em: agora }).execute()
        resultado.adicionadas.push(p.entidadeId)
      } else if (antes.titular_conta_id !== p.titularContaId) {
        await trx.updateTable('transferencia_propria_presuncao').set({ titular_conta_id: p.titularContaId, calculada_em: agora }).where('entidade_definitiva_id', '=', p.entidadeId).execute()
        resultado.adicionadas.push(p.entidadeId)
      } else {
        resultado.mantidas += 1
      }
    }
    return resultado
  })
}

/** Troca o conjunto de transferências entre titulares identificadas pelo recém-calculado, atomicamente. Idempotente; o que deixou de ser identificado sai. */
export async function substituirTransferenciasEntreTitularesIdentificadas(
  db: Kysely<Database>,
  identificadas: readonly { entidadeId: number; titularContraparteContaId: string }[],
  agora: string = new Date().toISOString()
): Promise<ResultadoSubstituicaoProvas> {
  return db.transaction().execute(async (trx) => {
    const atuais = await trx.selectFrom('transferencia_entre_titulares_identificada').selectAll().execute()
    const porId = new Map(atuais.map((p) => [p.entidade_definitiva_id, p]))
    const novas = new Set(identificadas.map((p) => p.entidadeId))
    const resultado: ResultadoSubstituicaoProvas = { adicionadas: [], removidas: [], mantidas: 0 }
    for (const p of atuais) {
      if (!novas.has(p.entidade_definitiva_id)) {
        await trx.deleteFrom('transferencia_entre_titulares_identificada').where('entidade_definitiva_id', '=', p.entidade_definitiva_id).execute()
        resultado.removidas.push(p.entidade_definitiva_id)
      }
    }
    for (const p of identificadas) {
      const antes = porId.get(p.entidadeId)
      if (antes === undefined) {
        await trx.insertInto('transferencia_entre_titulares_identificada').values({ entidade_definitiva_id: p.entidadeId, titular_contraparte_conta_id: p.titularContraparteContaId, calculada_em: agora }).execute()
        resultado.adicionadas.push(p.entidadeId)
      } else if (antes.titular_contraparte_conta_id !== p.titularContraparteContaId) {
        await trx.updateTable('transferencia_entre_titulares_identificada').set({ titular_contraparte_conta_id: p.titularContraparteContaId, calculada_em: agora }).where('entidade_definitiva_id', '=', p.entidadeId).execute()
        resultado.adicionadas.push(p.entidadeId)
      } else {
        resultado.mantidas += 1
      }
    }
    return resultado
  })
}

/** `comprovada` (outra perna documentada) tem precedência sobre `presumida` (só a identidade do titular), e esta sobre `entre-titulares`; `null` = não é transferência entre contas. */
export async function obterNaturezaTransferenciaPropria(db: Db, entidadeDefinitivaId: number): Promise<NaturezaTransferenciaPropria | null> {
  if (await temProvaDeTransferenciaPropria(db, entidadeDefinitivaId)) return 'comprovada'
  const p = await db.selectFrom('transferencia_propria_presuncao').select('entidade_definitiva_id').where('entidade_definitiva_id', '=', entidadeDefinitivaId).executeTakeFirst()
  if (p !== undefined) return 'presumida'
  const t = await db.selectFrom('transferencia_entre_titulares_identificada').select('entidade_definitiva_id').where('entidade_definitiva_id', '=', entidadeDefinitivaId).executeTakeFirst()
  return t === undefined ? null : 'entre-titulares'
}

/** Natureza de várias linhas de uma vez (listagens). */
export async function listarNaturezasTransferenciaPropria(db: Db, ids: readonly number[]): Promise<Map<number, NaturezaTransferenciaPropria>> {
  const mapa = new Map<number, NaturezaTransferenciaPropria>()
  for (let i = 0; i < ids.length; i += 500) {
    const lote = ids.slice(i, i + 500)
    for (const p of await db.selectFrom('transferencia_entre_titulares_identificada').select('entidade_definitiva_id').where('entidade_definitiva_id', 'in', lote).execute()) mapa.set(p.entidade_definitiva_id, 'entre-titulares')
    for (const p of await db.selectFrom('transferencia_propria_presuncao').select('entidade_definitiva_id').where('entidade_definitiva_id', 'in', lote).execute()) mapa.set(p.entidade_definitiva_id, 'presumida')
    for (const p of await db.selectFrom('transferencia_propria_prova').select('entidade_definitiva_id').where('entidade_definitiva_id', 'in', lote).execute()) mapa.set(p.entidade_definitiva_id, 'comprovada')
  }
  return mapa
}

export async function temProvaDeTransferenciaPropria(db: Db, entidadeDefinitivaId: number): Promise<boolean> {
  const linha = await db.selectFrom('transferencia_propria_prova').select('entidade_definitiva_id').where('entidade_definitiva_id', '=', entidadeDefinitivaId).executeTakeFirst()
  return linha !== undefined
}

export interface LancamentoCandidatoAProva {
  entidadeId: number
  origemTipo: string
  centavos: number
  /** `payload.data` (ISO). */
  data: string
  /** Conta opaca do extrato Santander a que o lançamento pertence; `null` fora do Santander ou sem escopo registrado. */
  contaExtratoId: string | null
  /** C6, "RECEBIMENTO DE TED" no molde literal (CPF-nome na descrição); `null` nos demais. */
  tedRecebidaC6: ContraparteTedRecebidaC6 | null
  /**  (pós-homologação 2027): o texto observado sai do MESMO payload já lido (antes: uma consulta por candidato). Igual a `obterTextoObservadoTransacao(...).texto`. */
  texto: string
}

/** Lançamentos de extrato (Santander, BB e C6) ainda ativos: os únicos que podem ter prova. O texto da contraparte é lido à parte (`obterTextoObservadoTransacao`). */
export async function listarLancamentosCandidatosAProva(db: Kysely<Database>, opcoesLeitura: OpcoesLeituraTransacoes = {}): Promise<LancamentoCandidatoAProva[]> {
  const base = db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .leftJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .leftJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .leftJoin('extrato_santander_escopo as es', 'es.documento_fisico_id', 'dp.documento_fisico_id')
    .select(['ed.id as id', 'ip.tipo as origemTipo', 'ed.valor_principal_centavos as centavos', 'ed.payload_json as payload', 'es.conta_id as contaId'])
    .where('ed.tipo', '=', 'transacao')
    .where('ed.excluida_em', 'is', null)
    .where('ip.tipo', 'in', ['lancamento-santander', 'lancamento-banco-a', 'lancamento-c6'])
  //  (pós-homologação 2027): só lançamentos que as telas enxergam — o Santander fora da vigência não prova nem é provado.
  const linhas = await filtrarSantanderNaQuery(base, opcoesLeitura).orderBy('ed.id').execute()
  const resultado: LancamentoCandidatoAProva[] = []
  for (const l of linhas) {
    const p = JSON.parse(l.payload) as { data?: unknown; dataPrincipal?: unknown; titulo?: unknown; descricao?: unknown }
    const data = l.origemTipo === 'lancamento-c6' ? p.dataPrincipal : p.data
    if (typeof data === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data)) resultado.push({ entidadeId: l.id, origemTipo: l.origemTipo, centavos: l.centavos, data, contaExtratoId: l.origemTipo === 'lancamento-santander' ? (l.contaId ?? null) : null, tedRecebidaC6: l.origemTipo === 'lancamento-c6' && typeof p.titulo === 'string' && typeof p.descricao === 'string' ? extrairContraparteTedRecebidaC6(p.titulo, p.descricao) : null, texto: extrairTextoClassificacao(l.origemTipo, p as Record<string, unknown>) })
  }
  return resultado
}

// ───────────────────────── transferência entre titulares distintos ─────────────────────────

/** Troca o conjunto de provas de transferência entre titulares pelo recém-calculado, atomicamente. Idempotente; o que deixou de ser provado sai. */
export async function substituirProvasEntreTitulares(
  db: Kysely<Database>,
  provas: readonly { referencia: string; contaId: string; contaContraparteId: string | null; prova: 'btg-btg' | 'btg-extrato'; parReferencia: string }[],
  agora: string = new Date().toISOString()
): Promise<{ adicionadas: number; removidas: number; mantidas: number }> {
  return db.transaction().execute(async (trx) => {
    const atuais = await trx.selectFrom('transferencia_entre_titulares_prova').selectAll().execute()
    const porRef = new Map(atuais.map((p) => [p.fluxo_referencia, p]))
    const novas = new Map(provas.map((p) => [p.referencia, p]))
    const resultado = { adicionadas: 0, removidas: 0, mantidas: 0 }
    for (const p of atuais) {
      if (!novas.has(p.fluxo_referencia)) {
        await trx.deleteFrom('transferencia_entre_titulares_prova').where('fluxo_referencia', '=', p.fluxo_referencia).execute()
        resultado.removidas += 1
      }
    }
    for (const p of provas) {
      const valores = { conta_id: p.contaId, conta_contraparte_id: p.contaContraparteId, prova: p.prova, par_referencia: p.parReferencia }
      const antes = porRef.get(p.referencia)
      if (antes === undefined) {
        await trx.insertInto('transferencia_entre_titulares_prova').values({ fluxo_referencia: p.referencia, ...valores, calculada_em: agora }).execute()
        resultado.adicionadas += 1
      } else if (antes.conta_id !== valores.conta_id || antes.conta_contraparte_id !== valores.conta_contraparte_id || antes.prova !== valores.prova || antes.par_referencia !== valores.par_referencia) {
        await trx.updateTable('transferencia_entre_titulares_prova').set({ ...valores, calculada_em: agora }).where('fluxo_referencia', '=', p.referencia).execute()
        resultado.adicionadas += 1
      } else resultado.mantidas += 1
    }
    return resultado
  })
}

/** Provas por referência do fluxo BTG. `contaContraparteId` é a conta BTG do outro lado (`null`: o outro lado é um extrato fora do BTG). */
export async function listarProvasEntreTitularesPorFluxo(db: Kysely<Database>): Promise<Map<string, { contaId: string; contaContraparteId: string | null }>> {
  const linhas = await db.selectFrom('transferencia_entre_titulares_prova').select(['fluxo_referencia', 'conta_id', 'conta_contraparte_id']).execute()
  return new Map(linhas.map((l) => [l.fluxo_referencia, { contaId: l.conta_id, contaContraparteId: l.conta_contraparte_id }]))
}
