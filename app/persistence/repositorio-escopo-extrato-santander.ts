import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { exigirContinuidadeDocumental } from './continuidade-documental.js'
import type { Periodo } from '../domain/periodo.js'
import { VERSAO_CONTRATO_ESCOPO_SANTANDER, type EscopoSantanderPersistivel } from '../ingestion/santander/escopo.js'
import { listarCorrecoesNaoReconhecidasSantander } from './repositorio-vigencia-extrato-santander.js'

/**
 * Persistência do escopo de cada extrato Santander (tabela própria, separada do
 * `extrato_conta_escopo` do BTG). Só REGISTRA: não decide vigência, substituição nem quarentena,
 * e nenhuma consulta financeira lê esta tabela. Roda DENTRO da transação que persiste o documento
 * (`persistirCapacidade(..., aoPersistir)`): registros, itens propostos e escopo cometem ou
 * revertem juntos. Recebe só o identificador opaco da conta — nunca agência/conta em claro.
 */

export interface ResultadoRegistroEscopoSantander {
  documentoFisicoId: string
  /** `false` quando o documento já tinha escopo (reapresentação idempotente; nada é sobrescrito). */
  registrado: boolean
}

export async function registrarEscopoSantander(
  db: Kysely<Database>,
  documentoFisicoId: string,
  escopo: EscopoSantanderPersistivel
): Promise<ResultadoRegistroEscopoSantander> {
  const existente = await db
    .selectFrom('extrato_santander_escopo')
    .select('documento_fisico_id')
    .where('documento_fisico_id', '=', documentoFisicoId)
    .executeTakeFirst()
  if (existente) return { documentoFisicoId, registrado: false }

  // HMACs de chaves distintas não provam contas distintas. Sem prova de
  // continuidade, não permitir dois grupos no mesmo mês após a rotação.
  // Reapresentação dos mesmos bytes retorna acima; a transação do pipeline
  // reverte integralmente a tentativa ambígua, sem alterar decisões antigas.
  await exigirContinuidadeDocumental(db, 'santander', escopo.contaId, undefined, escopo.competencia)

  const agora = new Date().toISOString()
  await db
    .insertInto('extrato_santander_escopo')
    .values({
      documento_fisico_id: documentoFisicoId,
      conta_id: escopo.contaId,
      competencia_ano: escopo.competencia.ano,
      competencia_mes: escopo.competencia.mes,
      estado: 'registrado',
      cobertura_certeza: escopo.cobertura.certeza,
      inicio_mes: escopo.cobertura.inicioMes,
      fim_mes: escopo.cobertura.fimMes,
      indicio_fim_do_mes: escopo.cobertura.indicioFimDoMes,
      dias_saldos_json: JSON.stringify(escopo.cobertura.diasTabelaSaldos),
      lancamentos_quantidade: escopo.lancamentos.quantidade,
      lancamentos_primeira_data: escopo.lancamentos.primeiraData,
      lancamentos_ultima_data: escopo.lancamentos.ultimaData,
      contrato_versao: VERSAO_CONTRATO_ESCOPO_SANTANDER,
      resumo_dias_json: JSON.stringify(escopo.resumoDias),
      resumo_dias_disponivel: 1,
      motivo_estado: null,
      relacionado_documento_id: null,
      evidencia_json: null,
      versao: 1,
      criado_em: agora,
      atualizado_em: agora
    })
    .execute()
  return { documentoFisicoId, registrado: true }
}

export interface EscopoSantanderListado {
  documentoFisicoId: string
  /** Identificador técnico opaco (HMAC). */
  contaId: string
  competencia: { ano: number; mes: number }
  estado: string
  certeza: string
  indicioFimDoMes: string
  diasTabelaSaldos: string[]
  lancamentos: { quantidade: number; primeiraData: string | null; ultimaData: string | null }
  contratoVersao: number
}

export async function listarEscoposSantander(db: Kysely<Database>): Promise<EscopoSantanderListado[]> {
  const linhas = await db
    .selectFrom('extrato_santander_escopo')
    .selectAll()
    .orderBy('competencia_ano')
    .orderBy('competencia_mes')
    .orderBy('documento_fisico_id')
    .execute()
  return linhas.map((l) => ({
    documentoFisicoId: l.documento_fisico_id,
    contaId: l.conta_id,
    competencia: { ano: l.competencia_ano, mes: l.competencia_mes },
    estado: l.estado,
    certeza: l.cobertura_certeza,
    indicioFimDoMes: l.indicio_fim_do_mes,
    diasTabelaSaldos: JSON.parse(l.dias_saldos_json) as string[],
    lancamentos: {
      quantidade: l.lancamentos_quantidade,
      primeiraData: l.lancamentos_primeira_data,
      ultimaData: l.lancamentos_ultima_data
    },
    contratoVersao: l.contrato_versao
  }))
}

/**
 * Auditoria SOMENTE LEITURA: documentos Santander já importados que não têm escopo (importados
 * antes desta tabela). Nada é escrito nem reprocessado aqui — insumo para um backfill explícito
 * e aprovado, anterior a qualquer filtro por vigência.
 */
export async function listarDocumentosSantanderSemEscopo(db: Kysely<Database>): Promise<string[]> {
  const linhas = await db
    .selectFrom('documento_processamento as dp')
    .where('dp.excluido_em', 'is', null)
    .leftJoin('extrato_santander_escopo as es', 'es.documento_fisico_id', 'dp.documento_fisico_id')
    .select('dp.documento_fisico_id as documentoFisicoId')
    .where('dp.formato', '=', 'santander')
    .where('es.documento_fisico_id', 'is', null)
    .distinct()
    .orderBy('dp.documento_fisico_id')
    .execute()
  return linhas.map((l) => l.documentoFisicoId)
}

/**
 * Documentos Santander SEM escopo que têm Transacao confirmada no mês (`entidade_definitiva.periodo_*`). Sem escopo
 * não há vigência conhecida: com o filtro ativo as transações deles ficam fora dos totais e o mês é declarado
 * bloqueado (nunca "sem extrato Santander"). Só leitura.
 */
export async function contarDocumentosSantanderSemEscopoNoMes(db: Kysely<Database>, periodo: Periodo): Promise<number> {
  const linhas = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .leftJoin('extrato_santander_escopo as es', 'es.documento_fisico_id', 'dp.documento_fisico_id')
    .select('dp.documento_fisico_id as documentoFisicoId')
    .where('ed.tipo', '=', 'transacao')
    .where('ed.periodo_ano', '=', periodo.ano)
    .where('ed.periodo_mes', '=', periodo.mes)
    .where('dp.formato', '=', 'santander')
    .where('es.documento_fisico_id', 'is', null)
    .distinct()
    .execute()
  return linhas.length
}

export class EscopoSantanderIncompletoError extends Error {
  constructor(public readonly pendencias: number) {
    super(`ativação do filtro por vigência Santander bloqueada: ${pendencias} pendência(s) (sem escopo, não avaliado, em conflito ou decisão do usuário em documento não vigente)`)
  }
}

export interface ProntidaoFiltroSantander {
  pronto: boolean
  /** Documentos Santander sem escopo — inclui os bloqueados, que nunca são gravados. */
  semEscopo: number
  /** Escopos ainda `registrado` (vigência não avaliada, p.ex. sem resumo por dia). */
  naoAvaliados: number
  /** Escopos em `conflito` explícito — exigem resolução humana antes de qualquer filtro. */
  emConflito: number
  /** Correções manuais em documento NÃO vigente ainda NÃO reconhecidas pelo usuário como inativas: com o filtro ligado deixariam de valer nos totais. */
  decisoesEmDocumentoNaoVigente: number
}

/** Pré-condição da ativação futura de qualquer filtro por vigência Santander: nenhum documento sem escopo, não avaliado ou em conflito, e nenhuma decisão do usuário em documento não vigente. */
export async function avaliarProntidaoFiltroSantander(db: Kysely<Database>): Promise<ProntidaoFiltroSantander> {
  const semEscopo = (await listarDocumentosSantanderSemEscopo(db)).length
  const contar = async (estado: string) =>
    Number((await db.selectFrom('extrato_santander_escopo').select((eb) => eb.fn.countAll().as('n')).where('estado', '=', estado).executeTakeFirstOrThrow()).n)
  const naoAvaliados = await contar('registrado')
  const emConflito = await contar('conflito')
  const decisoesEmDocumentoNaoVigente = (await listarCorrecoesNaoReconhecidasSantander(db)).reduce((soma, d) => soma + d.naoReconhecidas, 0)
  return {
    pronto: semEscopo === 0 && naoAvaliados === 0 && emConflito === 0 && decisoesEmDocumentoNaoVigente === 0,
    semEscopo,
    naoAvaliados,
    emConflito,
    decisoesEmDocumentoNaoVigente
  }
}

/** O filtro futuro DEVE chamar isto antes de ligar: lança enquanto houver documento sem escopo, não avaliado, bloqueado ou em conflito. */
export async function assegurarProntoParaFiltroSantander(db: Kysely<Database>): Promise<void> {
  const { pronto, semEscopo, naoAvaliados, emConflito, decisoesEmDocumentoNaoVigente } = await avaliarProntidaoFiltroSantander(db)
  if (!pronto) throw new EscopoSantanderIncompletoError(semEscopo + naoAvaliados + emConflito + decisoesEmDocumentoNaoVigente)
}

export interface DivergenciaSaldoSantander {
  data: string
  esperadoCentavos: number
  impressoCentavos: number
  diferencaCentavos: number
}

/** Grava (idempotente por documento+dia) os dias em que o saldo impresso não fechou. Informativo: nenhuma leitura financeira o usa. */
export async function registrarDivergenciasSaldoSantander(
  db: Kysely<Database>,
  documentoFisicoId: string,
  divergencias: readonly DivergenciaSaldoSantander[]
): Promise<void> {
  for (const d of divergencias) {
    await db
      .insertInto('extrato_santander_divergencia_saldo')
      .values({ documento_fisico_id: documentoFisicoId, data: d.data, esperado_centavos: d.esperadoCentavos, impresso_centavos: d.impressoCentavos, diferenca_centavos: d.diferencaCentavos })
      .onConflict((oc) => oc.columns(['documento_fisico_id', 'data']).doNothing())
      .execute()
  }
}

export async function listarDivergenciasSaldoSantander(db: Kysely<Database>, documentoFisicoId: string): Promise<DivergenciaSaldoSantander[]> {
  const linhas = await db.selectFrom('extrato_santander_divergencia_saldo').selectAll().where('documento_fisico_id', '=', documentoFisicoId).orderBy('data').execute()
  return linhas.map((l) => ({ data: l.data, esperadoCentavos: l.esperado_centavos, impressoCentavos: l.impresso_centavos, diferencaCentavos: l.diferenca_centavos }))
}
