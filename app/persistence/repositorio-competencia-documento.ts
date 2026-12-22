import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { mapaPeriodoPorVencimentoSantander, obterCompetenciasDeclaradas } from './repositorio-competencia.js'
import { listarPendenciasFaturaC6, listarProvisoriasFaturaC6, mapaCompetenciaDecididaFaturaC6 } from './repositorio-decisao-fatura-c6.js'
import type { Periodo } from '../domain/periodo.js'

/**
 * Competência do DOCUMENTO — leitura DERIVADA, nada é gravado. O que manda no mês, na ordem
 *  1. competência DECLARADA pela pessoa (`competencia_declarada`);
 *  2. VENCIMENTO impresso da fatura (Santander pelo próprio registro; C6/Itaú pelo escopo da fatura) — a mesma regra que já põe as compras no mês;
 *  3. data-base ÚNICA das posições (quando todas as posições do documento caem no mesmo mês);
 *  4. mês ÚNICO dos movimentos (extrato de um só mês).
 * Sem nenhum desses: `null` ("sem competência definida") — nunca o intervalo das datas de compra (que inclui parcelas antigas).
 */
export type BaseCompetencia = 'declarada' | 'vencimento' | 'data-base' | 'movimentos'
export interface CompetenciaDocumento {
  periodo: Periodo
  base: BaseCompetencia
  /** ISO `AAAA-MM-DD`, só quando a base é o vencimento e ele foi lido. */
  vencimento: string | null
}

const periodoDeIso = (iso: string | null | undefined): Periodo | null => {
  const m = /^(\d{4})-(\d{2})-\d{2}/.exec(iso ?? '')
  if (!m) return null
  const ano = Number(m[1])
  const mes = Number(m[2])
  return mes >= 1 && mes <= 12 ? { ano, mes } : null
}

async function mesesItauInformados(db: Kysely<Database>, ids: readonly string[]): Promise<Map<string, Periodo>> {
  const linhas = await db.selectFrom('itau_mes_informado').select(['documento_fisico_id as id', 'ano', 'mes']).where('documento_fisico_id', 'in', [...ids]).execute()
  return new Map(linhas.map((l) => [l.id, { ano: l.ano, mes: l.mes }]))
}

export async function obterCompetenciasDosDocumentos(db: Kysely<Database>, documentoFisicoIds: readonly string[]): Promise<Map<string, CompetenciaDocumento>> {
  const saida = new Map<string, CompetenciaDocumento>()
  if (documentoFisicoIds.length === 0) return saida
  const ids = [...documentoFisicoIds]

  const declaradas = await obterCompetenciasDeclaradas(db, ids)
  for (const [id, d] of declaradas) saida.set(id, { periodo: { ano: d.ano, mes: d.mes }, base: 'declarada', vencimento: null })

  // A lista mostra o mês usado nos totais. Fatura C6 decidida pela pessoa fica no mês decidido; a que ainda aguarda decisão está fora dos totais e não tem mês.
  const pedidos = new Set(ids)
  for (const [id, p] of await mapaCompetenciaDecididaFaturaC6(db)) if (pedidos.has(id) && !saida.has(id)) saida.set(id, { periodo: p, base: 'declarada', vencimento: null })
  const provisorias = await listarProvisoriasFaturaC6(db)
  const c6Pendentes = new Set((await listarPendenciasFaturaC6(db)).filter((id) => !provisorias.has(id)))
  for (const [id, p] of await mesesItauInformados(db, ids)) if (!saida.has(id)) saida.set(id, { periodo: p, base: 'declarada', vencimento: null })

  const santander = await mapaPeriodoPorVencimentoSantander(db, ids.filter((id) => !saida.has(id)))
  for (const [id, p] of santander) if (!saida.has(id)) saida.set(id, { periodo: p, base: 'vencimento', vencimento: null })

  const escopos = await db.selectFrom('fatura_escopo').select(['documento_fisico_id as id', 'periodo_referencia as ref']).where('documento_fisico_id', 'in', ids).execute()
  for (const e of escopos) {
    if (saida.has(e.id) || c6Pendentes.has(e.id)) continue
    const p = periodoDeIso(e.ref)
    if (p) saida.set(e.id, { periodo: p, base: 'vencimento', vencimento: e.ref })
  }

  // posições e movimentos: o mês das entidades confirmadas (já resolvido por evidência ou declaração), só quando ÚNICO no documento
  const linhas = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .where('ed.excluida_em', 'is', null)
    .where('dp.documento_fisico_id', 'in', ids)
    .where('ed.tipo', 'in', ['transacao', 'posicao-observada'])
    .select(['dp.documento_fisico_id as id', 'ed.tipo as tipo', 'ed.periodo_ano as ano', 'ed.periodo_mes as mes'])
    .distinct()
    .execute()
  const porDoc = new Map<string, { posicoes: Set<string>; movimentos: Set<string>; semMes: boolean }>()
  for (const l of linhas) {
    const acc = porDoc.get(l.id) ?? { posicoes: new Set<string>(), movimentos: new Set<string>(), semMes: false }
    if (l.ano === null || l.mes === null) acc.semMes = true
    else (l.tipo === 'posicao-observada' ? acc.posicoes : acc.movimentos).add(`${l.ano}-${l.mes}`)
    porDoc.set(l.id, acc)
  }
  for (const [id, acc] of porDoc) {
    if (saida.has(id) || acc.semMes || c6Pendentes.has(id)) continue
    const [unico, base] = acc.posicoes.size > 0 ? [acc.posicoes, 'data-base' as const] : [acc.movimentos, 'movimentos' as const]
    if (unico.size !== 1 || (base === 'data-base' && acc.movimentos.size > 0)) continue
    const [ano, mes] = [...unico][0]!.split('-').map(Number) as [number, number]
    saida.set(id, { periodo: { ano, mes }, base, vencimento: null })
  }
  return saida
}

/**
 * Compras × créditos de cada FATURA, pela natureza que o próprio documento traz — a mesma contagem do resumo da importação (Santander: natureza
 * `compra`; C6: sinal positivo; Itaú: valor positivo na seção corrente). Pagamentos, encargos, tarifas e saques não são compras. Só o processamento vigente.
 */
export async function contarComprasDasFaturas(db: Kysely<Database>, documentoFisicoIds: readonly string[]): Promise<Map<string, { compras: number; creditos: number }>> {
  const saida = new Map<string, { compras: number; creditos: number }>()
  if (documentoFisicoIds.length === 0) return saida
  const linhas = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .where('dp.documento_fisico_id', 'in', [...documentoFisicoIds])
    .where('re.tipo', 'in', ['santander-fatura-lancamento', 'c6-fatura', 'itau-fatura-corrente'])
    .select(['dp.documento_fisico_id as id', 'dp.id as processamentoId', 're.tipo as tipo', 're.payload_json as payload'])
    .execute()
  const ultimo = new Map<string, number>()
  for (const l of linhas) ultimo.set(l.id, Math.max(ultimo.get(l.id) ?? 0, l.processamentoId))
  for (const l of linhas) {
    if (ultimo.get(l.id) !== l.processamentoId) continue
    const acc = saida.get(l.id) ?? { compras: 0, creditos: 0 }
    let p: Record<string, unknown>
    try { p = JSON.parse(l.payload) as Record<string, unknown> } catch { continue }
    if (l.tipo === 'santander-fatura-lancamento') {
      if (p['natureza'] === 'compra') acc.compras++
      else if (p['natureza'] === 'credito-nao-classificado') acc.creditos++
    } else if (l.tipo === 'c6-fatura') {
      if (p['sinalValor'] === 'Positivo') acc.compras++
      else if (p['sinalValor'] === 'Negativo') acc.creditos++
    } else {
      const v = Number(p['valorReais'])
      if (v > 0) acc.compras++
      else if (v < 0) acc.creditos++
    }
    saida.set(l.id, acc)
  }
  return saida
}
