import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import type { Periodo } from '../domain/periodo.js'
import type { FontesDoMesIpc } from './ipc-contract.js'

/**
 * Cobertura por fonte do mês (F09, auditoria forense Pacote 3): quais fontes de movimentação trazem lançamentos neste mês × quais existem na base inteira.
 * Só declara — mês com uma única fonte, quando a base tem outras, NÃO é apresentado como o mês completo (ausência de informação ≠ zero).
 * Nada aqui entra em Entradas/Saídas nem decide competência.
 */
const FONTE_POR_ORIGEM: Readonly<Record<string, string>> = {
  'lancamento-banco-a': 'Banco do Brasil (conta)',
  'lancamento-santander': 'Santander (conta)',
  'lancamento-fatura-santander': 'Santander (cartão)',
  'lancamento-c6': 'C6 (conta)',
  'lancamento-fatura-c6': 'C6 (cartão)',
  'lancamento-fatura-itau': 'Itaú (cartão)'
}

export function rotuloDaFonte(origemTipo: string): string | null {
  return FONTE_POR_ORIGEM[origemTipo] ?? null
}

/** `origensVizinhas` = fontes com lançamentos no mês anterior ou no seguinte; só essas podem ser dadas como ausentes (fonte encerrada ou ainda não aberta não marca o mês). */
export function calcularFontesDoMes(origensNoMes: readonly string[], origensNaBase: readonly string[], origensVizinhas: readonly string[] = origensNaBase): FontesDoMesIpc {
  const rotulos = (o: readonly string[]) => [...new Set(o.flatMap((x) => rotuloDaFonte(x) ?? []))].sort((a, b) => a.localeCompare(b, 'pt-BR'))
  const noMes = rotulos(origensNoMes)
  const naBase = rotulos(origensNaBase)
  const vizinhas = rotulos(origensVizinhas)
  return { noMes, naBase, ausentesNoMes: vizinhas.filter((f) => !noMes.includes(f)) }
}

/**
 * Competência EFETIVA por documento das origens que NÃO usam a coluna `periodo_ano/mes` (Itaú por vencimento; C6 por decisão humana) — os MESMOS mapas que `buscarLinhasPorTipo` usa
 * para decidir em que mês a compra entra nos totais. `undefined` = a origem segue a coluna persistida (comportamento anterior). Sem isto, a fonte aparecia "ausente" num mês
 * em que a sua fatura JÁ está nos totais (a data da compra Itaú vem sem ano, então a coluna é nula).
 */
export interface CompetenciasEfetivasFontes {
  itauPorDocumento?: ReadonlyMap<string, Periodo> | undefined
  c6PorDocumento?: ReadonlyMap<string, Periodo> | undefined
}

const ORIGEM_ITAU = 'lancamento-fatura-itau'
const ORIGEM_C6 = 'lancamento-fatura-c6'

const vizinho = ({ ano, mes }: Periodo, delta: -1 | 1): Periodo => {
  const i = ano * 12 + mes - 1 + delta
  return { ano: Math.floor(i / 12), mes: (i % 12) + 1 }
}

export async function obterFontesDoMes(db: Kysely<Database>, periodo: Periodo, competencias: CompetenciasEfetivasFontes = {}): Promise<FontesDoMesIpc> {
  const base = db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .select('ip.tipo as origemTipo')
    .where('ed.tipo', '=', 'transacao')
    .where('ed.excluida_em', 'is', null)
    .distinct()
  const [naBase, noMes, anterior, seguinte] = await Promise.all([base.execute(), origensDoMes(db, periodo, competencias), origensDoMes(db, vizinho(periodo, -1), competencias), origensDoMes(db, vizinho(periodo, 1), competencias)])
  return calcularFontesDoMes(noMes, naBase.map((r) => r.origemTipo), [...anterior, ...seguinte])
}

async function origensDoMes(db: Kysely<Database>, periodo: Periodo, competencias: CompetenciasEfetivasFontes): Promise<string[]> {
  const base = db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .select('ip.tipo as origemTipo')
    .where('ed.tipo', '=', 'transacao')
    .where('ed.excluida_em', 'is', null)
    .distinct()
  const comMapa: Array<[string, ReadonlyMap<string, Periodo>]> = []
  if (competencias.itauPorDocumento) comMapa.push([ORIGEM_ITAU, competencias.itauPorDocumento])
  if (competencias.c6PorDocumento) comMapa.push([ORIGEM_C6, competencias.c6PorDocumento])
  const doMes = base.where('ed.periodo_ano', '=', periodo.ano).where('ed.periodo_mes', '=', periodo.mes)
  const noMesPorColuna = await (comMapa.length > 0 ? doMes.where('ip.tipo', 'not in', comMapa.map(([t]) => t)) : doMes).execute()
  const origensNoMes = noMesPorColuna.map((r) => r.origemTipo)
  for (const [tipo, mapa] of comMapa) {
    const ids = [...mapa.entries()].filter(([, p]) => p.ano === periodo.ano && p.mes === periodo.mes).map(([id]) => id)
    if (ids.length === 0) continue
    // A origem só conta como presente se o documento atribuído ao mês tem, de fato, lançamento confirmado.
    const existe = await db
      .selectFrom('entidade_definitiva as ed')
      .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
      .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
      .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
      .select('ed.id')
      .where('ed.tipo', '=', 'transacao')
      .where('ed.excluida_em', 'is', null)
      .where('dp.excluido_em', 'is', null)
      .where('ip.tipo', '=', tipo)
      .where('dp.documento_fisico_id', 'in', ids)
      .limit(1)
      .executeTakeFirst()
    if (existe) origensNoMes.push(tipo)
  }
  return origensNoMes
}
