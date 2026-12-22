import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { agruparPorDia, resumoDiasPersistivel, VERSAO_CONTRATO_ESCOPO_SANTANDER, type LancamentoDoEscopo } from '../ingestion/santander/escopo.js'
import { avaliarGrupoVigenciaSantander } from '../persistence/repositorio-vigencia-extrato-santander.js'
import { assegurarReferenciaIdentidade, avaliarIdentidadeConta, ingestaoPermitida, type EstadoIdentidadeConta } from '../persistence/repositorio-identidade-conta.js'

/**
 * Reparo dos escopos Santander criados pela migration 19 (bancos de desenvolvimento): ficaram sem o resumo
 * por dia (`resumo_dias_disponivel = 0`) e, por isso, nunca são avaliados. O resumo é reconstruído SÓ dos
 * registros JÁ persistidos do próprio documento (os mesmos que a extração produziu) — não relê PDF, não cria
 * `item_proposto`, não cria nem altera `Transacao`, classificações ou decisões.
 *
 * Segurança: só repara quando os registros persistidos são COERENTES com o escopo (mesma quantidade, primeira
 * e última data e todas as datas dentro da competência); caso contrário o escopo fica como está e é
 * reportado (`divergentes`). Idempotente: repara só o que ainda não tem resumo. Uma transação por
 * documento (resumo + decisão de vigência do grupo). Exige a chave da instalação (o digest é HMAC) e a
 * confirmação explícita de banco descartável; sem chamador em `main`/IPC/UI.
 */

export interface ItemReparoEscopoSantander {
  documentoFisicoId: string
  situacao: 'reparavel' | 'divergente' | 'sem-registros'
}

export interface PreviaReparoEscopoSantander {
  identidade: EstadoIdentidadeConta
  legados: number
  reparaveis: number
  divergentes: number
  semRegistros: number
  itens: ItemReparoEscopoSantander[]
}

interface LinhaLegada {
  documento_fisico_id: string
  competencia_ano: number
  competencia_mes: number
  lancamentos_quantidade: number
  lancamentos_primeira_data: string | null
  lancamentos_ultima_data: string | null
  conta_id: string
  versao: number
}

async function lerLegados(db: Kysely<Database>): Promise<LinhaLegada[]> {
  return (await db
    .selectFrom('extrato_santander_escopo')
    .select(['documento_fisico_id', 'competencia_ano', 'competencia_mes', 'lancamentos_quantidade', 'lancamentos_primeira_data', 'lancamentos_ultima_data', 'conta_id', 'versao'])
    .where('resumo_dias_disponivel', '=', 0)
    .orderBy('documento_fisico_id')
    .execute()) as LinhaLegada[]
}

async function lancamentosPersistidos(db: Kysely<Database>, documentoFisicoId: string): Promise<LancamentoDoEscopo[]> {
  const linhas = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select('re.payload_json as payload')
    .where('dp.documento_fisico_id', '=', documentoFisicoId)
    .where('dp.formato', '=', 'santander')
    .where('re.tipo', '=', 'santander-conta-corrente')
    .execute()
  return linhas.map((l) => {
    const p = JSON.parse(l.payload) as { dataLancamento: string; descricaoLancamento: string; complemento: string | null; valorNormalizado: number }
    return { data: p.dataLancamento, descricao: p.descricaoLancamento, complemento: p.complemento, valorNormalizado: p.valorNormalizado }
  })
}

function coerente(l: LinhaLegada, lancamentos: readonly LancamentoDoEscopo[]): boolean {
  const datas = lancamentos.map((x) => x.data).sort()
  const prefixo = `${l.competencia_ano}-${String(l.competencia_mes).padStart(2, '0')}-`
  return (
    datas.length === l.lancamentos_quantidade &&
    (datas[0] ?? null) === l.lancamentos_primeira_data &&
    (datas[datas.length - 1] ?? null) === l.lancamentos_ultima_data &&
    datas.every((d) => d.startsWith(prefixo))
  )
}

/** Prévia SOMENTE LEITURA: quantos escopos legados existem e quais são reparáveis com segurança. */
export async function previaReparoEscoposLegadosSantander(db: Kysely<Database>, chave: Uint8Array | undefined): Promise<PreviaReparoEscopoSantander> {
  const identidade = await avaliarIdentidadeConta(db, chave)
  const itens: ItemReparoEscopoSantander[] = []
  for (const l of await lerLegados(db)) {
    const lanc = await lancamentosPersistidos(db, l.documento_fisico_id)
    itens.push({ documentoFisicoId: l.documento_fisico_id, situacao: lanc.length === 0 && l.lancamentos_quantidade > 0 ? 'sem-registros' : coerente(l, lanc) ? 'reparavel' : 'divergente' })
  }
  const conta = (s: ItemReparoEscopoSantander['situacao']) => itens.filter((i) => i.situacao === s).length
  return { identidade, legados: itens.length, reparaveis: conta('reparavel'), divergentes: conta('divergente'), semRegistros: conta('sem-registros'), itens }
}

export interface ResultadoReparoEscopoSantander {
  reparados: number
  divergentes: string[]
  semRegistros: string[]
  falhas: string[]
  legadosRestantes: number
}

export async function repararEscoposLegadosSantander(
  db: Kysely<Database>,
  chave: Uint8Array,
  opcoes: { confirmarBancoDescartavel: true }
): Promise<ResultadoReparoEscopoSantander> {
  if (opcoes.confirmarBancoDescartavel !== true) throw new Error('reparo exige confirmação explícita de banco descartável')
  const resultado: ResultadoReparoEscopoSantander = { reparados: 0, divergentes: [], semRegistros: [], falhas: [], legadosRestantes: 0 }
  if (ingestaoPermitida(await avaliarIdentidadeConta(db, chave))) {
    for (const l of await lerLegados(db)) {
      const lanc = await lancamentosPersistidos(db, l.documento_fisico_id)
      if (lanc.length === 0 && l.lancamentos_quantidade > 0) {
        resultado.semRegistros.push(l.documento_fisico_id)
        continue
      }
      if (!coerente(l, lanc)) {
        resultado.divergentes.push(l.documento_fisico_id)
        continue
      }
      const resumo = resumoDiasPersistivel(agruparPorDia(lanc), chave)
      try {
        await db.transaction().execute(async (trx) => {
          await assegurarReferenciaIdentidade(trx, chave)
          const r = await trx
            .updateTable('extrato_santander_escopo')
            .set({ resumo_dias_json: JSON.stringify(resumo), resumo_dias_disponivel: 1, contrato_versao: VERSAO_CONTRATO_ESCOPO_SANTANDER, versao: l.versao + 1, atualizado_em: new Date().toISOString() })
            .where('documento_fisico_id', '=', l.documento_fisico_id)
            .where('resumo_dias_disponivel', '=', 0)
            .where('versao', '=', l.versao)
            .executeTakeFirst()
          if (Number(r.numUpdatedRows) !== 1) throw new Error('escopo mudou durante o reparo')
          await avaliarGrupoVigenciaSantander(trx, l.conta_id, l.competencia_ano, l.competencia_mes)
        })
        resultado.reparados++
      } catch {
        resultado.falhas.push(l.documento_fisico_id)
      }
    }
  }
  resultado.legadosRestantes = (await lerLegados(db)).length
  return resultado
}
