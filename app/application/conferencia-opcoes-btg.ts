import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarCompetenciasDeclaradas } from '../persistence/repositorio-competencia.js'
import { resolverTitularesDeclarados } from '../persistence/repositorio-titularidade.js'
import { parearOpcoes, type OpcaoAtivos, type OpcaoBtg, type ResultadoPareamentoOpcoes } from '../domain/conferencia-opcoes-btg.js'

/**
 * Conferência das opções BTG × planilha Ativos — SOMENTE LEITURA. As opções do BTG ("Posição > Opções", o "Derivativos" do Sumário) são uma fonte independente de conferência: nunca
 * viram posição, não entram em nenhuma soma e não alteram classificação. Titular e mês só valem quando COMPROVADOS (vínculo/identificação automática e competência declarada/Sumário);
 * sem isso não há par. Não presume equivalência de código entre séries parecidas.
 */
export interface ConferenciaOpcoesBtg {
  ativos: OpcaoAtivos[]
  btg: OpcaoBtg[]
  pareamento: ResultadoPareamentoOpcoes
}

export async function carregarConferenciaOpcoesBtg(db: Kysely<Database>): Promise<ConferenciaOpcoesBtg> {
  // BTG: registros do processamento mais recente de cada documento; mês = fim do período do Sumário do mesmo documento.
  const regs = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .where('re.tipo', 'in', ['btg-posicao-opcoes', 'btg-sumario'])
    .select(['re.id as id', 'dp.documento_fisico_id as documentoId', 'dp.id as processamentoId', 're.tipo as tipo', 're.payload_json as payload'])
    .orderBy('dp.id')
    .execute()
  const ultimo = new Map<string, number>()
  for (const r of regs) ultimo.set(`${r.documentoId}|${r.tipo}`, r.processamentoId)
  const vigentes = regs.filter((r) => ultimo.get(`${r.documentoId}|${r.tipo}`) === r.processamentoId)
  const mesDoDocumento = new Map<string, { ano: number; mes: number }>()
  for (const r of vigentes.filter((x) => x.tipo === 'btg-sumario')) {
    const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(String((JSON.parse(r.payload) as { dataFim?: unknown }).dataFim))
    if (m) mesDoDocumento.set(r.documentoId, { ano: Number(m[1]), mes: Number(m[2]) })
  }
  const opcoesBtg = vigentes.filter((x) => x.tipo === 'btg-posicao-opcoes')

  // Ativos: posições de tipo "Opção" confirmadas; mês = o resolvido na posição ou a competência declarada/identificada do documento.
  const ativosRows = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('ip.tipo', '=', 'posicao-ativos')
    .where('ed.tipo', '=', 'posicao-observada')
    .where('ed.excluida_em', 'is', null)
    .where('dp.excluido_em', 'is', null)
    .select(['ed.id as id', 'dp.documento_fisico_id as documentoId', 'ed.valor_principal_centavos as v', 'ed.payload_json as payload', 'ed.periodo_ano as ano', 'ed.periodo_mes as mes'])
    .execute()
  const ativosOpcao = ativosRows.filter((r) => (JSON.parse(r.payload) as { setor?: unknown }).setor === 'Opção')

  const titulares = await resolverTitularesDeclarados(db, [...opcoesBtg.map((r) => r.documentoId), ...ativosOpcao.map((r) => r.documentoId)])
  const competencias = new Map((await listarCompetenciasDeclaradas(db)).map((c) => [c.documentoFisicoId, { ano: c.ano, mes: c.mes }]))

  const btg: OpcaoBtg[] = opcoesBtg.map((r) => {
    const p = JSON.parse(r.payload) as { codigo: string; tipo: string; posicao: string; quantidade: number; valorMercado: number }
    const mes = mesDoDocumento.get(r.documentoId)
    return {
      id: r.id,
      titular: titulares.get(r.documentoId) ?? null,
      ano: mes?.ano ?? null,
      mes: mes?.mes ?? null,
      codigo: p.codigo,
      tipo: p.tipo,
      posicao: p.posicao,
      quantidade: p.quantidade,
      valorMercadoCentavos: Math.round(p.valorMercado * 100)
    }
  })
  const ativos: OpcaoAtivos[] = ativosOpcao.map((r) => {
    const p = JSON.parse(r.payload) as { ativo: string; opcao: string | null; quantidade: number | null; operacao: string | null }
    const periodo = r.ano !== null && r.mes !== null ? { ano: r.ano, mes: r.mes } : (competencias.get(r.documentoId) ?? null)
    return {
      id: r.id,
      titular: titulares.get(r.documentoId) ?? null,
      ano: periodo?.ano ?? null,
      mes: periodo?.mes ?? null,
      codigo: p.ativo,
      tipo: p.opcao,
      quantidade: p.quantidade,
      operacao: p.operacao,
      valorCentavos: r.v
    }
  })
  return { ativos, btg, pareamento: parearOpcoes(ativos, btg) }
}
