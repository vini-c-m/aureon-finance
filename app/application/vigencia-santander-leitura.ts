import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import type { Periodo } from '../domain/periodo.js'
import { contarDecisoesManuaisPorDocumentoSantander, listarCorrecoesNaoReconhecidasSantander, listarProvisoriosSantander } from '../persistence/repositorio-vigencia-extrato-santander.js'
import { contarDocumentosSantanderSemEscopoNoMes, listarDocumentosSantanderSemEscopo } from '../persistence/repositorio-escopo-extrato-santander.js'
import type { VigenciaSantanderHomeIpc, VigenciaSantanderMesIpc } from './ipc-contract.js'

/**
 * Leitura da vigência Santander. Com o filtro DESLIGADO é só informativa: nenhum
 * total usa estes estados, e um extrato não vigente (ou em conflito) AINDA conta nos totais. Com o filtro ATIVO
 * (`OpcoesLeituraTransacoes.filtrarVigenciaSantander`, na fonte compartilhada das leituras) os mesmos estados
 * dizem por que um total Santander ficou de fora: conflito, extrato não avaliado ou sem escopo deixam o mês sem
 * vigente — estado explícito, mês sempre acessível, nunca zero confirmado.
 */
export const VIGENCIA_INDETERMINADA: VigenciaSantanderMesIpc = {
  estado: 'indeterminada',
  extratos: 0,
  vigentes: 0,
  naoVigentes: 0,
  emConflito: 0,
  naoAvaliados: 0,
  decisoesForaDaVigencia: 0,
  correcoesNaoReconhecidas: 0,
  filtroAtivo: false,
  totaisIncluemDocumentosNaoVigentes: false,
  totaisSantanderIndeterminados: false
}

/** Leitura que falha: com filtro ativo o Santander pode ter ficado fora dos totais; sem filtro, pode ter entrado em dobro. Nunca "definida". */
export function vigenciaIndeterminada(filtroAtivo: boolean): VigenciaSantanderMesIpc {
  return { ...VIGENCIA_INDETERMINADA, filtroAtivo, totaisSantanderIndeterminados: filtroAtivo }
}

export interface OpcoesDerivacaoVigencia {
  filtroAtivo?: boolean
  /** Documentos Santander com movimentações e SEM escopo: vigência desconhecida (conta como não avaliado, nunca como "sem problema"). */
  semEscopo?: number
  correcoesNaoReconhecidas?: number
  /** Quantos grupos em conflito estão usando uma versão provisória nesta leitura. */
  provisorias?: number
}

/** Pura: deriva o estado do mês a partir dos estados dos escopos e das decisões do usuário por documento. */
export function derivarVigenciaSantanderMes(
  escoposBase: readonly { documentoFisicoId: string; estado: string }[],
  decisoesPorDocumento: ReadonlyMap<string, number>,
  opcoes: OpcoesDerivacaoVigencia = {}
): VigenciaSantanderMesIpc {
  const filtroAtivo = opcoes.filtroAtivo ?? false
  const semEscopo = Array.from({ length: opcoes.semEscopo ?? 0 }, (_, i) => ({ documentoFisicoId: `__sem-escopo-${i}`, estado: 'registrado' }))
  const escopos = [...escoposBase, ...semEscopo]
  const conta = (...estados: string[]) => escopos.filter((e) => estados.includes(e.estado)).length
  const vigentes = conta('vigente')
  const naoVigentes = conta('substituido', 'equivalente', 'contido')
  const emConflito = conta('conflito')
  const naoAvaliados = conta('registrado')
  const decisoesForaDaVigencia = escopos
    .filter((e) => e.estado !== 'vigente')
    .reduce((soma, e) => soma + (decisoesPorDocumento.get(e.documentoFisicoId) ?? 0), 0)
  const estado: VigenciaSantanderMesIpc['estado'] =
    escopos.length === 0 ? 'sem-extrato-santander' : emConflito > 0 ? 'em-conflito' : naoAvaliados > 0 ? 'nao-avaliada' : 'definida'
  // Com versão provisória em todos os grupos em conflito (nada pendente de avaliação), o Santander conta — declarado como provisório, não indeterminado.
  const versaoProvisoria = filtroAtivo && emConflito > 0 && naoAvaliados === 0 && (opcoes.provisorias ?? 0) > 0
  return {
    estado,
    ...(versaoProvisoria ? { versaoProvisoria: true } : {}),
    extratos: escopos.length,
    vigentes,
    naoVigentes,
    emConflito,
    naoAvaliados,
    decisoesForaDaVigencia,
    correcoesNaoReconhecidas: opcoes.correcoesNaoReconhecidas ?? 0,
    filtroAtivo,
    // Filtro desligado: tudo soma. Filtro ativo: só o vigente soma — o restante já está fora dos totais.
    totaisIncluemDocumentosNaoVigentes: !filtroAtivo && naoVigentes + emConflito + naoAvaliados > 0,
    totaisSantanderIndeterminados: filtroAtivo && !versaoProvisoria && emConflito + naoAvaliados > 0
  }
}

/** Mesma forma da Home: `totaisNaoConfirmados` quando há qualquer insegurança (filtro ativo: só o que ainda deixa o total incerto). */
function paraHistorico(base: VigenciaSantanderMesIpc): VigenciaSantanderHomeIpc {
  const inseguro = base.estado === 'indeterminada' || base.estado === 'em-conflito' || base.estado === 'nao-avaliada'
  const restante = base.filtroAtivo ? base.correcoesNaoReconhecidas > 0 : base.totaisIncluemDocumentosNaoVigentes || base.decisoesForaDaVigencia > 0
  return { ...base, totaisNaoConfirmados: inseguro || restante }
}

/** Pura: estado do HISTÓRICO inteiro (Home). Totais não confirmados se qualquer coisa insegura existir. */
export function derivarVigenciaSantanderHistorico(
  escopos: readonly { documentoFisicoId: string; estado: string }[],
  decisoesPorDocumento: ReadonlyMap<string, number>,
  /** Documentos Santander importados SEM escopo: a vigência deles é desconhecida (conta como não avaliado, nunca como "sem problema"). */
  documentosSemEscopo = 0,
  opcoes: Omit<OpcoesDerivacaoVigencia, 'semEscopo'> = {}
): VigenciaSantanderHomeIpc {
  return paraHistorico(derivarVigenciaSantanderMes(escopos, decisoesPorDocumento, { ...opcoes, semEscopo: documentosSemEscopo }))
}

async function somarCorrecoesNaoReconhecidas(db: Kysely<Database>, documentos?: ReadonlySet<string>): Promise<number> {
  const correcoes = await listarCorrecoesNaoReconhecidasSantander(db)
  return correcoes.filter((c) => documentos === undefined || documentos.has(c.documentoFisicoId)).reduce((soma, c) => soma + c.naoReconhecidas, 0)
}

/** Lê TODOS os escopos Santander e deriva o estado do histórico. */
export async function obterVigenciaSantanderHistorico(db: Kysely<Database>, filtroAtivo = false): Promise<VigenciaSantanderHomeIpc> {
  const escopos = await db.selectFrom('extrato_santander_escopo').select(['documento_fisico_id', 'estado']).execute()
  const decisoes = escopos.length === 0 ? new Map<string, number>() : await contarDecisoesManuaisPorDocumentoSantander(db)
  const semEscopo = (await listarDocumentosSantanderSemEscopo(db)).length
  return derivarVigenciaSantanderHistorico(
    escopos.map((e) => ({ documentoFisicoId: e.documento_fisico_id, estado: e.estado })),
    decisoes,
    semEscopo,
    { filtroAtivo, correcoesNaoReconhecidas: filtroAtivo ? await somarCorrecoesNaoReconhecidas(db) : 0, provisorias: filtroAtivo ? (await listarProvisoriosSantander(db)).length : 0 }
  )
}

/** Falha na leitura NUNCA vira "sem problema": `indeterminada` com totais não confirmados. */
export async function obterVigenciaSantanderHistoricoSeguro(db: Kysely<Database>, filtroAtivo = false): Promise<VigenciaSantanderHomeIpc> {
  try {
    return await obterVigenciaSantanderHistorico(db, filtroAtivo)
  } catch {
    console.error('[aureon] não foi possível ler a vigência dos extratos Santander.')
    return { ...vigenciaIndeterminada(filtroAtivo), totaisNaoConfirmados: true }
  }
}

/** Lê os escopos do mês (todas as contas) e deriva o estado. Documentos Santander do mês sem escopo contam como não avaliados. */
export async function obterVigenciaSantanderDoMes(db: Kysely<Database>, periodo: Periodo, filtroAtivo = false): Promise<VigenciaSantanderMesIpc> {
  const escopos = await db
    .selectFrom('extrato_santander_escopo')
    .select(['documento_fisico_id', 'estado'])
    .where('competencia_ano', '=', periodo.ano)
    .where('competencia_mes', '=', periodo.mes)
    .execute()
  const decisoes = escopos.length === 0 ? new Map<string, number>() : await contarDecisoesManuaisPorDocumentoSantander(db)
  const semEscopo = await contarDocumentosSantanderSemEscopoNoMes(db, periodo)
  const correcoesNaoReconhecidas =
    filtroAtivo && escopos.length > 0 ? await somarCorrecoesNaoReconhecidas(db, new Set(escopos.map((e) => e.documento_fisico_id))) : 0
  return derivarVigenciaSantanderMes(
    escopos.map((e) => ({ documentoFisicoId: e.documento_fisico_id, estado: e.estado })),
    decisoes,
    { filtroAtivo, semEscopo, correcoesNaoReconhecidas, provisorias: filtroAtivo ? (await listarProvisoriosSantander(db)).filter((p) => p.ano === periodo.ano && p.mes === periodo.mes).length : 0 }
  )
}

/** Falha na leitura NUNCA vira "definida": devolve `indeterminada` (só código de log, sem dados). */
export async function obterVigenciaSantanderDoMesSeguro(db: Kysely<Database>, periodo: Periodo, filtroAtivo = false): Promise<VigenciaSantanderMesIpc> {
  try {
    return await obterVigenciaSantanderDoMes(db, periodo, filtroAtivo)
  } catch {
    console.error('[aureon] não foi possível ler a vigência dos extratos Santander.')
    return vigenciaIndeterminada(filtroAtivo)
  }
}

/** Estado para Movimentações: do mês quando há período, de todo o histórico quando não há. Mesma regra e mesma forma da Home. */
export async function obterVigenciaSantanderParaMovimentacoes(db: Kysely<Database>, periodo: Periodo | undefined, filtroAtivo = false): Promise<VigenciaSantanderHomeIpc> {
  if (periodo === undefined) return obterVigenciaSantanderHistoricoSeguro(db, filtroAtivo)
  return paraHistorico(await obterVigenciaSantanderDoMesSeguro(db, periodo, filtroAtivo))
}
