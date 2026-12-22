import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { ORIGENS_EXTRATO } from '../domain/fluxo-financeiro.js'
import { determinarPeriodo } from '../domain/periodo.js'
import {
  derivarCoincidencia,
  elegivelParaSomaFutura,
  encontrarCandidatosExatos,
  refRendaBtg,
  refTransacao,
  validarChaveSolicitacao,
  validarDadosReceitaManual,
  ORIGEM_MANUAL,
  type CandidatoComDecisao,
  type CreditoDocumental,
  type DadosReceitaManual,
  type EstadoCoincidencia,
  type SituacaoFontes,
  type TipoDecisao
} from '../domain/receita-manual.js'
import { IdentidadeContaBloqueadaError } from '../persistence/repositorio-identidade-conta.js'
import { listarTransacoesParaCoincidencia } from '../persistence/repositorio-consulta.js'
import {
  atualizarReceita,
  cancelarReceitaNoBanco,
  ConflitoVersaoReceitaManualError,
  inserirDecisao,
  inserirReceita,
  listarDecisoes,
  listarHistoricoDecisao,
  listarHistoricoReceita,
  listarReceitas,
  mudarEstadoDecisao,
  obterDecisaoPorChave,
  obterDecisaoPorId,
  obterReceitaPorChave,
  obterReceitaPorId,
  receitaQueVinculouCandidato,
  type HistoricoDecisaoLinha,
  type HistoricoReceitaManualLinha,
  type ReceitaManualLinha
} from '../persistence/repositorio-receita-manual.js'
import { obterVigenciaSantanderDoMes } from './vigencia-santander-leitura.js'
import type { EntradaReceitasManuais } from '../domain/receitas-identificadas.js'
import { carregar } from './rendas-recebidas.js'

/**
 * Receita manual — aplicação. Backend apenas: sem UI, sem IPC e SEM entrar em nenhum total
 * (a soma mensal ainda não a inclui). O estado de coincidência é sempre DERIVADO na leitura das fontes documentais atuais
 * (transação de extrato sob o regime de vigência Santander; provento BTG vigente), nunca gravado como fato: o que se grava é a
 * decisão humana, que referencia o candidato específico. Coincidência é aviso, nunca prova; nada é unido nem copiado.
 */

export type CodigoErroReceitaManual =
  | 'nao-encontrada'
  | 'versao-antiga'
  | 'receita-cancelada'
  | 'candidato-inexistente'
  | 'verificacao-indisponivel'
  | 'candidato-ja-vinculado'
  | 'receita-ja-vinculada'
  | 'chave-reutilizada-com-dados-diferentes'
  | 'decisao-inexistente'
  | 'decisao-nao-ativa'

export class ReceitaManualError extends Error {
  constructor(public readonly codigo: CodigoErroReceitaManual) {
    super(`receita manual: ${codigo}`)
  }
}

export interface CandidatoDocumentalDto {
  ref: string
  tipo: 'transacao' | 'renda-btg'
  origem: string
  descricao: string
  dataIso: string
  valorCentavos: number
  documentoFisicoId: string
  decisao: { id: number; tipo: TipoDecisao } | null
}

export interface ReceitaManualAvaliada {
  id: number
  descricao: string
  valorCentavos: number
  dataRecebimento: string
  categoria: string
  subcategoria: string | null
  origem: typeof ORIGEM_MANUAL
  estadoRegistro: 'ativa' | 'cancelada'
  versao: number
  criadoEm: string
  atualizadoEm: string
  /** `null` para receita cancelada (sem coincidência a resolver). */
  coincidencia: { estado: EstadoCoincidencia; candidatos: CandidatoDocumentalDto[]; fontes: SituacaoFontes } | null
  /** Contrato da soma FUTURA (ainda não ligada a total algum): pendente, indisponível, vinculada e cancelada nunca soma. */
  elegivelParaSomaFutura: boolean
}

const agoraIso = () => new Date().toISOString()

// ------------------------------------------------------------------------------------------- fontes

async function lerCreditosTransacoes(db: Kysely<Database>, dataIso: string): Promise<{ creditos: CreditoDocumental[]; situacao: SituacaoFontes['transacoes'] }> {
  const periodo = determinarPeriodo(dataIso)
  if (periodo === null) return { creditos: [], situacao: 'consultada' }
  try {
    // A vigência do mês precisa estar definida: senão a coincidência poderia estar num extrato fora do que foi lido.
    const vigencia = await obterVigenciaSantanderDoMes(db, periodo, true)
    // Versão provisória ainda não é base para decidir coincidência — segue incerta, como antes.
    if (vigencia.estado === 'indeterminada' || vigencia.versaoProvisoria || vigencia.totaisSantanderIndeterminados) return { creditos: [], situacao: 'incerta' }
    const linhas = await listarTransacoesParaCoincidencia(db, periodo, { filtrarVigenciaSantander: true })
    const creditos = linhas
      .filter((l) => (ORIGENS_EXTRATO as readonly string[]).includes(l.origemTipo) && l.centavos > 0)
      .map<CreditoDocumental>((l) => ({
        ref: refTransacao(l.entidadeDefinitivaId),
        tipo: 'transacao',
        dataIso: l.dataIso,
        valorCentavos: l.centavos,
        documentoFisicoId: l.documentoFisicoId,
        descricao: l.descricao,
        origem: l.origemTipo
      }))
    return { creditos, situacao: 'consultada' }
  } catch {
    console.error('[aureon] não foi possível ler as transações para procurar coincidência com receita manual.')
    return { creditos: [], situacao: 'incerta' }
  }
}

async function lerCreditosBtg(db: Kysely<Database>, dataIso: string): Promise<{ creditos: CreditoDocumental[]; situacao: SituacaoFontes['btg'] }> {
  try {
    const { rendas, coberturas, contasSuspensas } = await carregar(db)
    if (coberturas.length === 0) return { creditos: [], situacao: contasSuspensas.length > 0 ? 'temporariamente-suspensa' : 'sem-cobertura' }
    const creditos = rendas
      .filter((r) => r.dataCredito === dataIso)
      .map<CreditoDocumental>((r) => ({
        ref: refRendaBtg(r.documentoFisicoId, r.linha),
        tipo: 'renda-btg',
        dataIso: r.dataCredito,
        valorCentavos: r.valorCentavos,
        documentoFisicoId: r.documentoFisicoId,
        descricao: r.descricaoOriginal,
        origem: r.natureza
      }))
    return { creditos, situacao: contasSuspensas.length > 0 ? 'temporariamente-suspensa' : 'consultada' }
  } catch (erro) {
    if (erro instanceof IdentidadeContaBloqueadaError) return { creditos: [], situacao: 'identidade-bloqueada' }
    console.error('[aureon] não foi possível ler os proventos BTG para procurar coincidência com receita manual.')
    return { creditos: [], situacao: 'falha' }
  }
}

async function lerFontes(db: Kysely<Database>, dados: Pick<DadosReceitaManual, 'dataRecebimento'>) {
  const [t, b] = await Promise.all([lerCreditosTransacoes(db, dados.dataRecebimento), lerCreditosBtg(db, dados.dataRecebimento)])
  return { creditos: [...t.creditos, ...b.creditos], fontes: { transacoes: t.situacao, btg: b.situacao } satisfies SituacaoFontes }
}

// ------------------------------------------------------------------------------------------ avaliação

function paraCandidatoDto(c: CandidatoComDecisao): CandidatoDocumentalDto {
  return {
    ref: c.candidato.ref,
    tipo: c.candidato.tipo,
    origem: c.candidato.origem,
    descricao: c.candidato.descricao,
    dataIso: c.candidato.dataIso,
    valorCentavos: c.candidato.valorCentavos,
    documentoFisicoId: c.candidato.documentoFisicoId,
    decisao: c.decisao
  }
}

/**
 * Lê as fontes, deriva o estado e REVALIDA: decisão ativa cujo candidato deixou de valer (documento sem vigência, crédito
 * inexistente) e cuja fonte foi verificada é invalidada (registro e histórico permanecem). Fonte não verificada = decisão
 * SUSPENSA (nunca invalidada por falha de leitura) e o estado é `verificacao-indisponivel`. Idempotente.
 */
async function avaliar(db: Kysely<Database>, receita: ReceitaManualLinha, agora: string): Promise<ReceitaManualAvaliada> {
  const base = {
    id: receita.id,
    descricao: receita.descricao,
    valorCentavos: receita.valorCentavos,
    dataRecebimento: receita.dataRecebimento,
    categoria: receita.categoria,
    subcategoria: receita.subcategoria,
    origem: ORIGEM_MANUAL,
    estadoRegistro: receita.estado,
    versao: receita.versao,
    criadoEm: receita.criadoEm,
    atualizadoEm: receita.atualizadoEm
  }
  if (receita.estado === 'cancelada') return { ...base, coincidencia: null, elegivelParaSomaFutura: false }

  const { creditos, fontes } = await lerFontes(db, receita)
  const candidatos = encontrarCandidatosExatos(receita, creditos)
  const decisoes = await listarDecisoes(db, receita.id, true)
  const derivada = derivarCoincidencia(candidatos, decisoes, fontes)

  let final = derivada
  if (derivada.decisoesObsoletas.length > 0) {
    await db.transaction().execute(async (trx) => {
      for (const id of derivada.decisoesObsoletas) {
        const d = decisoes.find((x) => x.id === id)
        if (d) await mudarEstadoDecisao(trx, d, 'invalidada', 'candidato-nao-vale-mais', agora)
      }
    })
    final = derivarCoincidencia(candidatos, await listarDecisoes(db, receita.id, true), fontes)
  }
  return {
    ...base,
    coincidencia: { estado: final.estado, candidatos: final.candidatos.map(paraCandidatoDto), fontes },
    elegivelParaSomaFutura: elegivelParaSomaFutura(receita.estado, final.estado)
  }
}

// --------------------------------------------------------------------------------------------- comandos

export interface CadastrarReceitaManualInput {
  /** Idempotência: repetir a mesma solicitação devolve a mesma receita, sem duplicar. */
  chaveSolicitacao: string
  descricao: string
  valorCentavos: number
  dataRecebimento: string
  categoria: string
  subcategoria?: string | null
}

const mesmosDados = (a: ReceitaManualLinha, d: DadosReceitaManual) =>
  a.descricao === d.descricao && a.valorCentavos === d.valorCentavos && a.dataRecebimento === d.dataRecebimento && a.categoria === d.categoria && a.subcategoria === d.subcategoria

export async function cadastrarReceitaManual(
  db: Kysely<Database>,
  entrada: CadastrarReceitaManualInput,
  agora: string = agoraIso()
): Promise<{ receita: ReceitaManualAvaliada; reaproveitada: boolean }> {
  const chave = validarChaveSolicitacao(entrada.chaveSolicitacao)
  const dados = validarDadosReceitaManual(entrada)
  const existente = await obterReceitaPorChave(db, chave)
  if (existente) {
    if (!mesmosDados(existente, dados)) throw new ReceitaManualError('chave-reutilizada-com-dados-diferentes')
    return { receita: await avaliar(db, existente, agora), reaproveitada: true }
  }
  const id = await db.transaction().execute((trx) => inserirReceita(trx, dados, chave, agora))
  return { receita: await avaliar(db, (await obterReceitaPorId(db, id))!, agora), reaproveitada: false }
}

export interface EditarReceitaManualInput {
  id: number
  versaoEsperada: number
  descricao?: string
  valorCentavos?: number
  dataRecebimento?: string
  categoria?: string
  subcategoria?: string | null
}

/** Edita com controle de versão. Mudar data ou valor invalida as decisões de coincidência (elas eram sobre os dados antigos) e reavalia. */
export async function editarReceitaManual(db: Kysely<Database>, entrada: EditarReceitaManualInput, agora: string = agoraIso()): Promise<ReceitaManualAvaliada> {
  const atual = await obterReceitaPorId(db, entrada.id)
  if (!atual) throw new ReceitaManualError('nao-encontrada')
  if (atual.estado === 'cancelada') throw new ReceitaManualError('receita-cancelada')
  const novos = validarDadosReceitaManual({
    descricao: entrada.descricao ?? atual.descricao,
    valorCentavos: entrada.valorCentavos ?? atual.valorCentavos,
    dataRecebimento: entrada.dataRecebimento ?? atual.dataRecebimento,
    categoria: entrada.categoria ?? atual.categoria,
    subcategoria: entrada.subcategoria === undefined ? atual.subcategoria : entrada.subcategoria
  })
  try {
    await db.transaction().execute(async (trx) => {
      const alterados = await atualizarReceita(trx, atual, entrada.versaoEsperada, novos, agora)
      if (alterados.includes('valorCentavos') || alterados.includes('dataRecebimento')) {
        for (const d of await listarDecisoes(trx, atual.id, true)) await mudarEstadoDecisao(trx, d, 'invalidada', 'receita-editada', agora)
      }
    })
  } catch (erro) {
    if (erro instanceof ConflitoVersaoReceitaManualError) throw new ReceitaManualError('versao-antiga')
    throw erro
  }
  return avaliar(db, (await obterReceitaPorId(db, entrada.id))!, agora)
}

/** Cancela (não apaga): registra no histórico e invalida as decisões ativas, liberando candidatos vinculados. Repetir é idempotente. */
export async function cancelarReceitaManual(
  db: Kysely<Database>,
  entrada: { id: number; versaoEsperada: number; motivo?: string | null },
  agora: string = agoraIso()
): Promise<ReceitaManualAvaliada> {
  const atual = await obterReceitaPorId(db, entrada.id)
  if (!atual) throw new ReceitaManualError('nao-encontrada')
  if (atual.estado === 'cancelada') return avaliar(db, atual, agora)
  try {
    await db.transaction().execute(async (trx) => {
      await cancelarReceitaNoBanco(trx, atual, entrada.versaoEsperada, entrada.motivo ?? null, agora)
      for (const d of await listarDecisoes(trx, atual.id, true)) await mudarEstadoDecisao(trx, d, 'invalidada', 'receita-cancelada', agora)
    })
  } catch (erro) {
    if (erro instanceof ConflitoVersaoReceitaManualError) throw new ReceitaManualError('versao-antiga')
    throw erro
  }
  return avaliar(db, (await obterReceitaPorId(db, entrada.id))!, agora)
}

/**
 * Resumo das receitas manuais do MÊS para a soma "Receitas identificadas — parcial": só as ELEGÍVEIS somam (uma vez por fato);
 * as demais (pendente, vinculada, fonte indisponível) apenas são contadas para declarar a soma como parcial. Cancelada não conta.
 * Nunca lança: falha vira estado explícito (nunca "nenhuma receita" nem zero).
 */
export async function resumirReceitasManuaisDoMes(db: Kysely<Database>, periodo: { ano: number; mes: number }, agora: string = agoraIso()): Promise<EntradaReceitasManuais> {
  try {
    const prefixo = `${periodo.ano}-${String(periodo.mes).padStart(2, '0')}-`
    const doMes = (await listarReceitasManuais(db, {}, agora)).filter((r) => r.dataRecebimento.startsWith(prefixo))
    const elegiveis = doMes.filter((r) => r.elegivelParaSomaFutura)
    return {
      estado: 'lidas',
      quantidadeElegivel: elegiveis.length,
      totalElegivelCentavos: elegiveis.reduce((s, r) => s + r.valorCentavos, 0),
      quantidadeNaoElegivel: doMes.length - elegiveis.length
    }
  } catch {
    console.error('[aureon] não foi possível ler as receitas manuais do mês.')
    return { estado: 'leitura-falhou' }
  }
}

export async function obterReceitaManual(db: Kysely<Database>, id: number, agora: string = agoraIso()): Promise<ReceitaManualAvaliada | null> {
  const r = await obterReceitaPorId(db, id)
  return r ? avaliar(db, r, agora) : null
}

export async function listarReceitasManuais(db: Kysely<Database>, opcoes: { incluirCanceladas?: boolean } = {}, agora: string = agoraIso()): Promise<ReceitaManualAvaliada[]> {
  const linhas = await listarReceitas(db, opcoes.incluirCanceladas === true)
  const saida: ReceitaManualAvaliada[] = []
  for (const l of linhas) saida.push(await avaliar(db, l, agora))
  return saida
}

export interface DecidirCoincidenciaInput {
  receitaId: number
  /** Identidade do candidato ESPECÍFICO (`candidatos[].ref`). */
  candidatoRef: string
  decisao: TipoDecisao
  chaveSolicitacao: string
}

/**
 * Decisão humana sobre UM candidato: `vincular` (é o mesmo fato do crédito documental — o documental conta, a manual não soma)
 * ou `distinto` (é outro fato). Só sobre candidato atual e com fontes verificadas; um candidato documental pode ser vinculado a
 * no máximo uma receita ativa. Repetir a mesma solicitação é idempotente. Nunca une nem copia.
 */
export async function decidirCoincidencia(
  db: Kysely<Database>,
  entrada: DecidirCoincidenciaInput,
  agora: string = agoraIso()
): Promise<{ decisaoId: number; reaproveitada: boolean; receita: ReceitaManualAvaliada }> {
  const chave = validarChaveSolicitacao(entrada.chaveSolicitacao)
  const receita = await obterReceitaPorId(db, entrada.receitaId)
  if (!receita) throw new ReceitaManualError('nao-encontrada')
  if (receita.estado === 'cancelada') throw new ReceitaManualError('receita-cancelada')

  const ja = await obterDecisaoPorChave(db, chave)
  if (ja) {
    if (ja.receitaId !== receita.id || ja.candidatoRef !== entrada.candidatoRef || ja.tipo !== entrada.decisao) throw new ReceitaManualError('chave-reutilizada-com-dados-diferentes')
    return { decisaoId: ja.id, reaproveitada: true, receita: await avaliar(db, receita, agora) }
  }

  const { creditos, fontes } = await lerFontes(db, receita)
  if (!(fontes.transacoes === 'consultada' && (fontes.btg === 'consultada' || fontes.btg === 'sem-cobertura'))) throw new ReceitaManualError('verificacao-indisponivel')
  const candidato = encontrarCandidatosExatos(receita, creditos).find((c) => c.ref === entrada.candidatoRef)
  if (!candidato) throw new ReceitaManualError('candidato-inexistente')

  const decisaoId = await db.transaction().execute(async (trx) => {
    if (entrada.decisao === 'vincular') {
      const outra = await receitaQueVinculouCandidato(trx, candidato.ref)
      if (outra !== null && outra !== receita.id) throw new ReceitaManualError('candidato-ja-vinculado')
      // Uma receita manual é UM fato: não pode ser o mesmo fato de dois créditos documentais distintos.
      const vinculoAtivo = (await listarDecisoes(trx, receita.id, true)).find((d) => d.tipo === 'vincular' && d.candidatoRef !== candidato.ref)
      if (vinculoAtivo) throw new ReceitaManualError('receita-ja-vinculada')
    }
    // Decisão anterior sobre o MESMO candidato é substituída (fica no histórico); mudar de ideia é uma nova decisão.
    for (const d of await listarDecisoes(trx, receita.id, true)) {
      if (d.candidatoRef === candidato.ref) await mudarEstadoDecisao(trx, d, 'substituida', 'nova-decisao', agora)
    }
    return inserirDecisao(trx, { receitaId: receita.id, candidatoRef: candidato.ref, candidatoTipo: candidato.tipo, candidatoDocumentoId: candidato.documentoFisicoId, tipo: entrada.decisao, chave }, agora)
  })
  return { decisaoId, reaproveitada: false, receita: await avaliar(db, receita, agora) }
}

/** Reverte uma decisão ativa (nada é apagado): a coincidência volta a pendente de decisão. Repetir é idempotente. */
export async function revogarDecisaoCoincidencia(db: Kysely<Database>, decisaoId: number, agora: string = agoraIso()): Promise<ReceitaManualAvaliada> {
  const d = await obterDecisaoPorId(db, decisaoId)
  if (!d) throw new ReceitaManualError('decisao-inexistente')
  const receita = (await obterReceitaPorId(db, d.receitaId))!
  if (d.estado === 'revogada') return avaliar(db, receita, agora)
  if (d.estado !== 'ativa') throw new ReceitaManualError('decisao-nao-ativa')
  await db.transaction().execute(async (trx) => {
    await mudarEstadoDecisao(trx, d, 'revogada', 'revogada-pelo-usuario', agora)
  })
  return avaliar(db, receita, agora)
}

export async function historicoReceitaManual(db: Kysely<Database>, id: number): Promise<HistoricoReceitaManualLinha[]> {
  return listarHistoricoReceita(db, id)
}
export async function historicoDecisaoCoincidencia(db: Kysely<Database>, decisaoId: number): Promise<HistoricoDecisaoLinha[]> {
  return listarHistoricoDecisao(db, decisaoId)
}
