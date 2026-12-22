import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import {
  diaParaNumero,
  diasDescobertos,
  intervalosIguais,
  intervalosSeSobrepoem,
  numeroParaDia,
  saldoAoFimDoDia,
  unirIntervalos,
  type DiaExtratoConta,
  type EscopoExtratoContaCorrente,
  type IntervaloDias
} from '../domain/escopo-extrato-conta.js'
import { formatarDinheiro, paraDinheiro } from '../domain/dinheiro.js'
import { determinarPeriodo, periodosIguais, type Periodo } from '../domain/periodo.js'
import { lerPayloadValidado, VALIDADORES_REGISTRO } from './validadores-payload.js'
import { assegurarLeituraPermitida, contasBtgSuspensas, leituraBtg, type LeituraBtg } from './repositorio-identidade-conta.js'
import { grupoContasBtg, continuidadeBtgIndeterminada } from './continuidade-btg.js'
import { versaoAtual } from './versoes-processamento.js'
import { registrarTitularDocumental } from './repositorio-prova-transferencia.js'

/**
 * Vigência dos extratos da Conta Corrente BTG — Modelo A, documento inteiro +
 * quarentena. Regras vinculantes
 *
 * - Mesma conta + MESMO intervalo: a emissão mais recente substitui
 *   integralmente a anterior para leitura/cálculo; a anterior fica preservada
 *   como `substituido` (nunca apagada).
 * - Intervalos sem sobreposição coexistem (`vigente`).
 * - Sobreposição com os MESMOS lançamentos na região comum: vale o
 *   extrato que cobre o outro por inteiro; o outro fica `substituido`.
 * - Qualquer outra sobreposição (divergente, sem cobertura total ou com decisão
 *   humana no vigente) NÃO é resolvida: o candidato vira `conflito`, com
 *   evidência calculada para uma decisão humana. Nenhuma composição de
 *   segmentos por dia. Nenhum dado do candidato em conflito participa de leitura.
 * - Saldo só valida consistência; a identidade interna de lançamentos
 *   continua posicional (`registro_extraido.ordem`). Sem deduplicação por evento.
 *
 * Reaproveita os padrões de `repositorio-competencia.ts`/
 * `repositorio-resultado-realizado.ts`: escrita atômica dentro de UMA
 * transação (a mesma de `persistirCapacidade`, via `aoPersistir`), versão
 * otimista por linha, histórico append-only, nada apagado.
 */

export type EstadoExtratoConta = 'vigente' | 'substituido' | 'conflito' | 'rejeitado'

export class VigenciaExtratoContaConflitoConcorrenteError extends Error {}

export interface ResultadoRegistroEscopo {
  documentoFisicoId: string
  estado: EstadoExtratoConta
  motivo: string | null
  /** `false` quando o documento já tinha escopo registrado (reapresentação idempotente). */
  alterado: boolean
  /** Documento que deixou de ser vigente por causa deste registro, quando houve substituição. */
  substituiu: string | null
  alertas: string[]
}

interface LinhaEscopo {
  documento_fisico_id: string
  conta_id: string
  periodo_inicio: string
  periodo_fim: string
  emitido_em: string
  saldo_abertura_centavos: number
  saldo_fechamento_centavos: number
  dias_json: string
  estado: string
  motivo_estado: string | null
  substituido_por: string | null
  alertas_json: string
  versao: number
}

interface EscopoLido {
  documentoFisicoId: string
  periodoInicio: string
  periodoFim: string
  emitidoEm: string
  saldoAberturaCentavos: number
  saldoFechamentoCentavos: number
  dias: DiaExtratoConta[]
  versao: number
}

function lerEscopo(l: LinhaEscopo): EscopoLido {
  return {
    documentoFisicoId: l.documento_fisico_id,
    periodoInicio: l.periodo_inicio,
    periodoFim: l.periodo_fim,
    emitidoEm: l.emitido_em,
    saldoAberturaCentavos: l.saldo_abertura_centavos,
    saldoFechamentoCentavos: l.saldo_fechamento_centavos,
    dias: JSON.parse(l.dias_json) as DiaExtratoConta[],
    versao: l.versao
  }
}

async function registrarHistorico(
  db: Kysely<Database>,
  documentoFisicoId: string,
  estadoAnterior: string | null,
  estadoNovo: EstadoExtratoConta,
  motivo: string | null,
  relacionado: string | null,
  agora: string
): Promise<void> {
  await db
    .insertInto('extrato_conta_escopo_historico')
    .values({
      documento_fisico_id: documentoFisicoId,
      estado_anterior: estadoAnterior,
      estado_novo: estadoNovo,
      motivo,
      relacionado_documento_id: relacionado,
      alterado_em: agora
    })
    .execute()
}

async function inserirEscopo(
  db: Kysely<Database>,
  documentoFisicoId: string,
  escopo: EscopoExtratoContaCorrente,
  estado: EstadoExtratoConta,
  motivo: string | null,
  substituidoPor: string | null,
  alertas: string[],
  evidencia: unknown | null,
  agora: string
): Promise<void> {
  await db
    .insertInto('extrato_conta_escopo')
    .values({
      documento_fisico_id: documentoFisicoId,
      conta_id: escopo.contaId,
      periodo_inicio: escopo.periodoInicio,
      periodo_fim: escopo.periodoFim,
      emitido_em: escopo.emitidoEm,
      saldo_abertura_centavos: escopo.saldoAberturaCentavos,
      saldo_fechamento_centavos: escopo.saldoFechamentoCentavos,
      dias_json: JSON.stringify(escopo.dias),
      estado,
      motivo_estado: motivo,
      substituido_por: substituidoPor,
      alertas_json: JSON.stringify(alertas),
      evidencia_json: evidencia === null ? null : JSON.stringify(evidencia),
      versao: 1,
      criado_em: agora,
      atualizado_em: agora
    })
    .execute()
}

/** Emendas de saldo com vizinhos adjacentes: fechamento de um = abertura do seguinte. Só consistência; nunca identidade. */
function emendasDivergentes(candidato: EscopoExtratoContaCorrente, vizinhos: readonly EscopoLido[]): string[] {
  const codigos: string[] = []
  for (const v of vizinhos) {
    if (diaParaNumero(v.periodoFim) + 1 === diaParaNumero(candidato.periodoInicio)) {
      if (v.saldoFechamentoCentavos !== candidato.saldoAberturaCentavos) codigos.push('emenda-saldo-divergente-esquerda')
    }
    if (diaParaNumero(candidato.periodoFim) + 1 === diaParaNumero(v.periodoInicio)) {
      if (candidato.saldoFechamentoCentavos !== v.saldoAberturaCentavos) codigos.push('emenda-saldo-divergente-direita')
    }
  }
  return codigos
}

type TipoSobreposicao = 'contido' | 'contem' | 'parcial-esquerda' | 'parcial-direita'

function tipoSobreposicao(candidato: IntervaloDias, existente: IntervaloDias): TipoSobreposicao {
  if (candidato.inicio >= existente.inicio && candidato.fim <= existente.fim) return 'contido'
  if (candidato.inicio <= existente.inicio && candidato.fim >= existente.fim) return 'contem'
  return candidato.inicio < existente.inicio ? 'parcial-esquerda' : 'parcial-direita'
}

/**
 * Evidência de apoio à decisão humana futura — NUNCA promove nada. Calcula,
 * por documento vigente sobreposto: emenda de saldos (recalculados pelos
 * movimentos, independentes da ordem das linhas), comparação por dia na região
 * sobreposta (quantidade, líquido e digest do multiconjunto) e a proposta de
 * cobertura sob as duas alternativas (manter vigentes / adotar o candidato).
 * Não contém valores individuais nem dados pessoais.
 */
function montarEvidencia(
  candidato: EscopoExtratoContaCorrente,
  sobrepostos: readonly EscopoLido[],
  vigentesDaConta: readonly EscopoLido[],
  motivo: string
): unknown {
  const intervaloCandidato: IntervaloDias = { inicio: candidato.periodoInicio, fim: candidato.periodoFim }
  const porDocumento = sobrepostos.map((o) => {
    const inicio = candidato.periodoInicio > o.periodoInicio ? candidato.periodoInicio : o.periodoInicio
    const fim = candidato.periodoFim < o.periodoFim ? candidato.periodoFim : o.periodoFim
    const diaAntes = numeroParaDia(diaParaNumero(inicio) - 1)
    const mapaCandidato = new Map(candidato.dias.map((d) => [d.data, d]))
    const mapaExistente = new Map(o.dias.map((d) => [d.data, d]))
    const datas = [...new Set([...mapaCandidato.keys(), ...mapaExistente.keys()])].filter((d) => d >= inicio && d <= fim).sort()
    const diasComparados = datas.map((data) => {
      const c = mapaCandidato.get(data)
      const e = mapaExistente.get(data)
      return {
        data,
        igual: !!c && !!e && c.quantidade === e.quantidade && c.liquidoCentavos === e.liquidoCentavos && c.digestValores === e.digestValores,
        diferencaLiquidoCentavos: (c?.liquidoCentavos ?? 0) - (e?.liquidoCentavos ?? 0)
      }
    })
    const saldoExistenteAntes = saldoAoFimDoDia(o, diaAntes)
    const saldoCandidatoAntes = saldoAoFimDoDia(candidato, diaAntes)
    const saldoExistenteFim = saldoAoFimDoDia(o, fim)
    const saldoCandidatoFim = saldoAoFimDoDia(candidato, fim)
    return {
      documentoFisicoId: o.documentoFisicoId,
      intervalo: { inicio: o.periodoInicio, fim: o.periodoFim },
      emitidoEm: o.emitidoEm,
      tipo: tipoSobreposicao(intervaloCandidato, { inicio: o.periodoInicio, fim: o.periodoFim }),
      sobreposicao: { inicio, fim },
      emendaNoInicioDaSobreposicao: {
        dia: diaAntes,
        saldoExistenteCentavos: saldoExistenteAntes,
        saldoCandidatoCentavos: saldoCandidatoAntes,
        igual: saldoExistenteAntes !== null && saldoExistenteAntes === saldoCandidatoAntes
      },
      saldoNoFimDaSobreposicao: {
        dia: fim,
        saldoExistenteCentavos: saldoExistenteFim,
        saldoCandidatoCentavos: saldoCandidatoFim,
        igual: saldoExistenteFim !== null && saldoExistenteFim === saldoCandidatoFim
      },
      diasComparados
    }
  })

  const intervalosVigentes = vigentesDaConta.map((v) => ({ inicio: v.periodoInicio, fim: v.periodoFim }))
  const idsSobrepostos = new Set(sobrepostos.map((o) => o.documentoFisicoId))
  const restantes = vigentesDaConta.filter((v) => !idsSobrepostos.has(v.documentoFisicoId)).map((v) => ({ inicio: v.periodoInicio, fim: v.periodoFim }))
  const cobertos = unirIntervalos(intervalosVigentes)
  const adotando = unirIntervalos([...restantes, intervaloCandidato])
  const perdidos = sobrepostos.flatMap((o) => diasDescobertos({ inicio: o.periodoInicio, fim: o.periodoFim }, [...restantes, intervaloCandidato]))

  return {
    motivo,
    apenasApoioADecisaoHumana: true,
    candidato: { intervalo: intervaloCandidato, emitidoEm: candidato.emitidoEm },
    sobrepostos: porDocumento,
    cobertura: {
      mantendoVigentes: cobertos,
      adotandoCandidato: adotando,
      diasSemCoberturaSeAdotarCandidato: perdidos
    }
  }
}

/**
 * Na região comum, os dois extratos contam EXATAMENTE os mesmos lançamentos (linha a linha: valor e descrição, dia a dia) e os saldos
 * encadeiam no início e no fim da sobreposição. Escopo gravado sem o digest de lançamentos nunca é tratado como equivalente.
 */
function mesmosLancamentosNaSobreposicao(a: EscopoComDias, b: EscopoComDias): boolean {
  const inicio = a.periodoInicio > b.periodoInicio ? a.periodoInicio : b.periodoInicio
  const fim = a.periodoFim < b.periodoFim ? a.periodoFim : b.periodoFim
  const da = new Map(a.dias.map((d) => [d.data, d]))
  const db = new Map(b.dias.map((d) => [d.data, d]))
  for (const data of new Set([...da.keys(), ...db.keys()])) {
    if (data < inicio || data > fim) continue
    const x = da.get(data)
    const y = db.get(data)
    if (!x || !y || x.quantidade !== y.quantidade || x.liquidoCentavos !== y.liquidoCentavos || !x.digestLancamentos || x.digestLancamentos !== y.digestLancamentos) return false
  }
  return [numeroParaDia(diaParaNumero(inicio) - 1), fim].every((dia) => {
    const sa = saldoAoFimDoDia(a, dia)
    return sa !== null && sa === saldoAoFimDoDia(b, dia)
  })
}

type EscopoComDias = Pick<EscopoExtratoContaCorrente, 'periodoInicio' | 'periodoFim' | 'saldoAberturaCentavos' | 'dias'>

/** Alguma decisão HUMANA ativa está presa a este documento? Substituí-lo sozinho a deixaria sem efeito — então a pessoa decide. */
async function temDecisaoHumanaNoDocumento(db: Kysely<Database>, documentoFisicoId: string): Promise<boolean> {
  const renda = await db.selectFrom('renda_pendente_qualificacao_decisao').select('id').where('documento_fisico_id', '=', documentoFisicoId).where('estado', '=', 'ativa').executeTakeFirst()
  if (renda) return true
  const manual = await db.selectFrom('receita_manual_decisao').select('id').where('candidato_documento_id', '=', documentoFisicoId).where('estado', '=', 'ativa').executeTakeFirst()
  if (manual) return true
  const decididos = new Set((await db.selectFrom('fluxo_decisao').select('fluxo_referencia').where('estado', '=', 'ativa').execute()).map((l) => l.fluxo_referencia))
  if (decididos.size === 0) return false
  const fluxos = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .select('re.provenancia_json as provenancia')
    .where('dp.documento_fisico_id', '=', documentoFisicoId)
    .where('re.tipo', '=', 'btg-fluxo-conta-corrente')
    .execute()
  return fluxos.some((l) => decididos.has(referenciaFluxoConta(documentoFisicoId, JSON.parse(l.provenancia) as { aba: string; linha: number })))
}

/**
 * Registra o escopo de um extrato e decide sua vigência. NÃO abre transação
 * própria: precisa rodar DENTRO da transação que persiste o documento
 * (`persistirCapacidade(..., aoPersistir)`) — assim registros extraídos,
 * escopo, troca de vigência e histórico cometem ou revertem juntos. Idempotente
 * por `documento_fisico_id`.
 */
export async function registrarEscopoExtratoConta(
  db: Kysely<Database>,
  documentoFisicoId: string,
  escopo: EscopoExtratoContaCorrente
): Promise<ResultadoRegistroEscopo> {
  // Prova de transferência própria: fingerprints do titular da Capa; idempotente e independente de o escopo já estar registrado.
  await registrarTitularDocumental(db, escopo.contaId, escopo.titularVariantes ?? [])
  const jaRegistrado = await db
    .selectFrom('extrato_conta_escopo')
    .select(['estado', 'motivo_estado', 'alertas_json'])
    .where('documento_fisico_id', '=', documentoFisicoId)
    .executeTakeFirst()
  if (jaRegistrado) {
    return {
      documentoFisicoId,
      estado: jaRegistrado.estado as EstadoExtratoConta,
      motivo: jaRegistrado.motivo_estado,
      alterado: false,
      substituiu: null,
      alertas: JSON.parse(jaRegistrado.alertas_json) as string[]
    }
  }

  const agora = new Date().toISOString()
  const alertasIntegridade = [...escopo.integridade.alertas]

  if (escopo.integridade.bloqueantes.length > 0) {
    const motivo = `integridade: ${escopo.integridade.bloqueantes.join(', ')}`
    await inserirEscopo(db, documentoFisicoId, escopo, 'rejeitado', motivo, null, alertasIntegridade, { bloqueantes: escopo.integridade.bloqueantes }, agora)
    await registrarHistorico(db, documentoFisicoId, null, 'rejeitado', motivo, null, agora)
    return { documentoFisicoId, estado: 'rejeitado', motivo, alterado: true, substituiu: null, alertas: alertasIntegridade }
  }

  if (await continuidadeBtgIndeterminada(db, escopo.contaId)) {
    const motivo = 'continuidade-de-chave-nao-comprovada'
    await inserirEscopo(db, documentoFisicoId, escopo, 'conflito', motivo, null, alertasIntegridade, { criterio: 'original-historico-indisponivel', hmacAntigoReautenticado: false }, agora)
    await registrarHistorico(db, documentoFisicoId, null, 'conflito', motivo, null, agora)
    return { documentoFisicoId, estado: 'conflito', motivo, alterado: true, substituiu: null, alertas: alertasIntegridade }
  }
  const grupo = await grupoContasBtg(db, escopo.contaId)
  const linhasVigentes = (await db
    .selectFrom('extrato_conta_escopo')
    .selectAll()
    .where('conta_id', 'in', grupo)
    .where('estado', '=', 'vigente')
    .execute()) as LinhaEscopo[]
  const vigentes = linhasVigentes.map(lerEscopo)
  const intervaloCandidato: IntervaloDias = { inicio: escopo.periodoInicio, fim: escopo.periodoFim }
  const sobrepostos = vigentes.filter((v) => intervalosSeSobrepoem(intervaloCandidato, { inicio: v.periodoInicio, fim: v.periodoFim }))

  const tornarConflito = async (motivo: string): Promise<ResultadoRegistroEscopo> => {
    const evidencia = montarEvidencia(escopo, sobrepostos, vigentes, motivo)
    await inserirEscopo(db, documentoFisicoId, escopo, 'conflito', motivo, null, alertasIntegridade, evidencia, agora)
    await registrarHistorico(db, documentoFisicoId, null, 'conflito', motivo, sobrepostos[0]?.documentoFisicoId ?? null, agora)
    return { documentoFisicoId, estado: 'conflito', motivo, alterado: true, substituiu: null, alertas: alertasIntegridade }
  }

  /** O candidato não acrescenta nada ao vigente: preservado, fora da leitura, sem pergunta. */
  const ficarDeFora = async (motivo: string, vigente: string): Promise<ResultadoRegistroEscopo> => {
    await inserirEscopo(db, documentoFisicoId, escopo, 'substituido', motivo, vigente, alertasIntegridade, null, agora)
    await registrarHistorico(db, documentoFisicoId, null, 'substituido', motivo, vigente, agora)
    return { documentoFisicoId, estado: 'substituido', motivo, alterado: true, substituiu: null, alertas: alertasIntegridade }
  }

  // 1) Nenhuma sobreposição: coexiste como vigente; emendas com vizinhos adjacentes só geram alerta.
  if (sobrepostos.length === 0) {
    const alertas = [...alertasIntegridade, ...emendasDivergentes(escopo, vigentes)]
    await inserirEscopo(db, documentoFisicoId, escopo, 'vigente', null, null, alertas, null, agora)
    await registrarHistorico(db, documentoFisicoId, null, 'vigente', null, null, agora)
    return { documentoFisicoId, estado: 'vigente', motivo: null, alterado: true, substituiu: null, alertas }
  }

  // 2) Mesmo intervalo (único sobreposto e idêntico): decide pela emissão declarada na Capa.
  const unico = sobrepostos[0]!
  if (sobrepostos.length === 1 && intervalosIguais(intervaloCandidato, { inicio: unico.periodoInicio, fim: unico.periodoFim })) {
    if (escopo.emitidoEm === unico.emitidoEm) {
      if (mesmosLancamentosNaSobreposicao(escopo, unico)) return ficarDeFora('equivalente-ao-vigente', unico.documentoFisicoId)
      return tornarConflito('emissao-empatada')
    }
    if (escopo.emitidoEm < unico.emitidoEm) {
      const motivo = 'emissao-anterior-a-vigente'
      await inserirEscopo(db, documentoFisicoId, escopo, 'substituido', motivo, unico.documentoFisicoId, alertasIntegridade, null, agora)
      await registrarHistorico(db, documentoFisicoId, null, 'substituido', motivo, unico.documentoFisicoId, agora)
      return { documentoFisicoId, estado: 'substituido', motivo, alterado: true, substituiu: null, alertas: alertasIntegridade }
    }

    // Candidato mais novo: substituição só se as bordas continuarem encadeadas com os vizinhos vigentes.
    const vizinhos = vigentes.filter((v) => v.documentoFisicoId !== unico.documentoFisicoId)
    const emendas = emendasDivergentes(escopo, vizinhos)
    if (emendas.length > 0) {
      return tornarConflito('emenda-de-saldo-incompativel-com-vizinhos')
    }

    const resultado = await db
      .updateTable('extrato_conta_escopo')
      .set({
        estado: 'substituido',
        motivo_estado: 'substituido-por-emissao-mais-recente',
        substituido_por: documentoFisicoId,
        versao: unico.versao + 1,
        atualizado_em: agora
      })
      .where('documento_fisico_id', '=', unico.documentoFisicoId)
      .where('estado', '=', 'vigente')
      .where('versao', '=', unico.versao)
      .executeTakeFirst()
    if (Number(resultado.numUpdatedRows) !== 1) {
      throw new VigenciaExtratoContaConflitoConcorrenteError(
        `vigência do documento ${unico.documentoFisicoId} mudou durante a substituição — abortando a transação inteira`
      )
    }
    await registrarHistorico(db, unico.documentoFisicoId, 'vigente', 'substituido', 'substituido-por-emissao-mais-recente', documentoFisicoId, agora)
    await inserirEscopo(db, documentoFisicoId, escopo, 'vigente', null, null, alertasIntegridade, null, agora)
    await registrarHistorico(db, documentoFisicoId, null, 'vigente', 'substitui-emissao-anterior', unico.documentoFisicoId, agora)
    return {
      documentoFisicoId,
      estado: 'vigente',
      motivo: null,
      alterado: true,
      substituiu: unico.documentoFisicoId,
      alertas: alertasIntegridade
    }
  }

  // 3): sobreposição em que os lançamentos comuns são idênticos linha a linha e os saldos encadeiam — vale o extrato que cobre o outro por inteiro, sem
  // composição por dia. Nunca substitui um documento que carregue decisão humana.
  if (sobrepostos.every((v) => mesmosLancamentosNaSobreposicao(escopo, v))) {
    if (sobrepostos.length === 1 && unico.periodoInicio <= escopo.periodoInicio && unico.periodoFim >= escopo.periodoFim) return ficarDeFora('contido-em-vigente', unico.documentoFisicoId)
    const adocao = avaliarAdocao({ ...escopo, documentoFisicoId, versao: 1 }, escopo.contaId, vigentes)
    let comDecisao = false
    for (const v of sobrepostos) comDecisao ||= await temDecisaoHumanaNoDocumento(db, v.documentoFisicoId)
    if (adocao.recusa === null && !comDecisao) {
      for (const v of sobrepostos) {
        const r = await db
          .updateTable('extrato_conta_escopo')
          .set({ estado: 'substituido', motivo_estado: 'substituido-por-extrato-mais-completo', substituido_por: documentoFisicoId, versao: v.versao + 1, atualizado_em: agora })
          .where('documento_fisico_id', '=', v.documentoFisicoId)
          .where('estado', '=', 'vigente')
          .where('versao', '=', v.versao)
          .executeTakeFirst()
        if (Number(r.numUpdatedRows) !== 1) throw new VigenciaExtratoContaConflitoConcorrenteError(`vigência do documento ${v.documentoFisicoId} mudou durante a substituição — abortando a transação inteira`)
        await registrarHistorico(db, v.documentoFisicoId, 'vigente', 'substituido', 'substituido-por-extrato-mais-completo', documentoFisicoId, agora)
      }
      await inserirEscopo(db, documentoFisicoId, escopo, 'vigente', null, null, alertasIntegridade, null, agora)
      await registrarHistorico(db, documentoFisicoId, null, 'vigente', 'cobre-o-vigente-com-os-mesmos-lancamentos', unico.documentoFisicoId, agora)
      // Conflitos antigos da conta que o novo extrato passou a cobrir com os mesmos lançamentos deixam de ser pergunta (mesmo resultado de qualquer ordem de importação).
      const abertos = (await db.selectFrom('extrato_conta_escopo').selectAll().where('conta_id', 'in', grupo).where('estado', '=', 'conflito').execute()) as LinhaEscopo[]
      for (const linha of abertos) {
        const c = lerEscopo(linha)
        if (linha.motivo_estado === 'continuidade-de-chave-nao-comprovada' || c.periodoInicio < escopo.periodoInicio || c.periodoFim > escopo.periodoFim || !mesmosLancamentosNaSobreposicao(c, escopo)) continue
        await db
          .updateTable('extrato_conta_escopo')
          .set({ estado: 'substituido', motivo_estado: 'contido-em-vigente', substituido_por: documentoFisicoId, versao: linha.versao + 1, atualizado_em: agora })
          .where('documento_fisico_id', '=', linha.documento_fisico_id)
          .where('versao', '=', linha.versao)
          .execute()
        await registrarHistorico(db, linha.documento_fisico_id, 'conflito', 'substituido', 'contido-em-vigente', documentoFisicoId, agora)
      }
      return { documentoFisicoId, estado: 'vigente', motivo: null, alterado: true, substituiu: unico.documentoFisicoId, alertas: alertasIntegridade }
    }
  }

  // 4) Qualquer outra sobreposição (divergente, parcial sem cobrir o vigente, com decisão humana): quarentena, sem composição.
  return tornarConflito(sobrepostos.length > 1 ? 'sobreposicao-multipla' : 'sobreposicao-parcial')
}

export interface EscopoExtratoContaListado {
  documentoFisicoId: string
  /** Identificador técnico opaco da conta (HMAC) — nunca banco/agência/conta. */
  contaId: string
  periodoInicio: string
  periodoFim: string
  emitidoEm: string
  estado: EstadoExtratoConta
  motivo: string | null
  substituidoPor: string | null
  alertas: string[]
  evidencia: unknown | null
  versao: number
}

export async function listarEscoposExtratoConta(db: Kysely<Database>, contaId?: string): Promise<EscopoExtratoContaListado[]> {
  let consulta = db.selectFrom('extrato_conta_escopo').selectAll().orderBy('conta_id').orderBy('periodo_inicio').orderBy('emitido_em')
  if (contaId) consulta = consulta.where('conta_id', 'in', await grupoContasBtg(db, contaId))
  const linhas = await consulta.execute()
  return linhas.map((l) => ({
    documentoFisicoId: l.documento_fisico_id,
    contaId: l.conta_id,
    periodoInicio: l.periodo_inicio,
    periodoFim: l.periodo_fim,
    emitidoEm: l.emitido_em,
    estado: l.estado as EstadoExtratoConta,
    motivo: l.motivo_estado,
    substituidoPor: l.substituido_por,
    alertas: JSON.parse(l.alertas_json) as string[],
    evidencia: l.evidencia_json === null ? null : (JSON.parse(l.evidencia_json) as unknown),
    versao: l.versao
  }))
}

export async function listarHistoricoVigenciaExtratoConta(db: Kysely<Database>, documentoFisicoId: string) {
  return db
    .selectFrom('extrato_conta_escopo_historico')
    .select(['estado_anterior', 'estado_novo', 'motivo', 'relacionado_documento_id', 'alterado_em'])
    .where('documento_fisico_id', '=', documentoFisicoId)
    .orderBy('id')
    .execute()
}

export interface RendaRecebidaVigente {
  documentoFisicoId: string
  provenancia: { aba: string; linha: number }
  descricaoOriginal: string
  natureza: string
  dataCredito: string
  valorCreditado: string
  /** Mesmo valor em centavos inteiros exatos — insumo de qualquer agregação (nunca reparsear a string). */
  valorCentavos: number
  ticker: string | null
  /** `true` quando o documento ainda tem só extração de uma versão anterior da capacidade (a leitura usa a mais recente existente; reapresentar o documento a atualiza). */
  processamentoDesatualizado: boolean
}

/**
 * Leitura financeira das rendas recebidas: SÓ documentos com escopo `vigente`,
 * e por documento SÓ a versão mais recente da capacidade que existir — uma
 * mudança de versão nunca faz a renda de um documento vigente desaparecer nem
 * dobrar (duas versões nunca somam). Nunca soma documento substituído, em
 * conflito, rejeitado ou sem escopo. Identidade de conta inconsistente
 * (`sem-referencia`/`bloqueado`) bloqueia a leitura. Nenhuma deduplicação:
 * cada linha de um documento vigente é um fato distinto (identidade posicional).
 */
export async function listarRendasRecebidasVigentes(db: Kysely<Database>, periodo?: Periodo): Promise<LeituraBtg<RendaRecebidaVigente>> {
  await assegurarLeituraPermitida(db)
  const suspensas = await contasBtgSuspensas(db)
  const versaoCorrente = versaoAtual('btg', 'renda-recebida')
  const linhas = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .innerJoin('extrato_conta_escopo as es', 'es.documento_fisico_id', 'dp.documento_fisico_id')
    .select([
      'dp.documento_fisico_id as documentoFisicoId',
      'es.conta_id as conta_id',
      'dp.processamento_versao as versao',
      're.provenancia_json as provenancia',
      're.payload_json as payload',
      're.ordem as ordem'
    ])
    .where('re.tipo', '=', 'btg-renda-recebida-conta-corrente')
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
    .orderBy('es.periodo_inicio')
    .orderBy('dp.documento_fisico_id')
    .orderBy('re.ordem')
    .execute()

  const resultado: RendaRecebidaVigente[] = []
  for (const linha of linhas) {
    if (suspensas.has(linha.conta_id)) continue
    const p = lerPayloadValidado<{
      descricaoOriginal: string
      natureza: string
      dataCredito: string
      valorCreditado: number
      ticker: string | null
    }>(linha.payload, 'btg-renda-recebida-conta-corrente', VALIDADORES_REGISTRO)
    if (periodo) {
      const periodoDaLinha = determinarPeriodo(p.dataCredito)
      if (periodoDaLinha === null || !periodosIguais(periodoDaLinha, periodo)) continue
    }
    resultado.push({
      documentoFisicoId: linha.documentoFisicoId,
      provenancia: JSON.parse(linha.provenancia) as { aba: string; linha: number },
      descricaoOriginal: p.descricaoOriginal,
      natureza: p.natureza,
      dataCredito: p.dataCredito,
      valorCreditado: formatarDinheiro(paraDinheiro(p.valorCreditado)),
      valorCentavos: paraDinheiro(p.valorCreditado).centavos,
      ticker: p.ticker,
      processamentoDesatualizado: linha.versao < versaoCorrente
    })
  }

  // F13 revisto: a linha "pendente de qualificação" é um crédito comprovado de JCP e entra na leitura financeira desde já, UMA vez.
  // A decisão humana (à vista ou aluguel) só registra o mecanismo: a natureza é sempre `naturezaBase`, então decidir ou revogar não muda total algum.
  const pendentes = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .innerJoin('extrato_conta_escopo as es', 'es.documento_fisico_id', 'dp.documento_fisico_id')
    .select([
      'dp.documento_fisico_id as documentoFisicoId',
      'es.conta_id as conta_id',
      'dp.processamento_versao as versao',
      're.provenancia_json as provenancia',
      're.payload_json as payload'
    ])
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

  for (const linha of pendentes) {
    if (suspensas.has(linha.conta_id)) continue
    const provenancia = JSON.parse(linha.provenancia) as { aba: string; linha: number }
    const p = lerPayloadValidado<{
      descricaoOriginal: string
      naturezaBase: string
      dataCredito: string
      valorCreditado: number
      ticker: string | null
    }>(linha.payload, 'btg-renda-pendente-qualificacao', VALIDADORES_REGISTRO)
    if (periodo) {
      const periodoDaLinha = determinarPeriodo(p.dataCredito)
      if (periodoDaLinha === null || !periodosIguais(periodoDaLinha, periodo)) continue
    }
    resultado.push({
      documentoFisicoId: linha.documentoFisicoId,
      provenancia,
      descricaoOriginal: p.descricaoOriginal,
      natureza: p.naturezaBase,
      dataCredito: p.dataCredito,
      valorCreditado: formatarDinheiro(paraDinheiro(p.valorCreditado)),
      valorCentavos: paraDinheiro(p.valorCreditado).centavos,
      ticker: p.ticker,
      processamentoDesatualizado: linha.versao < versaoCorrente
    })
  }

  return leituraBtg(resultado, suspensas)
}

export interface FluxoContaVigente {
  /** Referência estável da evidência: documento (hash do conteúdo) + linha da aba. Não depende de versão de processamento. */
  referencia: string
  documentoFisicoId: string
  /** Identificador técnico opaco da conta (HMAC) — nunca agência/conta em claro, nunca titular. */
  contaId: string
  provenancia: { aba: string; linha: number }
  /** Nome do fundo/emissão, só quando o meio é fundo ou renda fixa; `null` caso contrário (nunca nome de contraparte). */
  detalheAtivo: string | null
  meio: string
  data: string
  sentido: 'entrada' | 'saida'
  valorCentavos: number
  /** PIX/CIP cuja contraparte é o próprio titular da conta (lido na importação); `null` quando o documento não permite afirmar. */
  contraparteEhTitular: boolean | null
  /** HMAC (chave da instalação) do nome da contraparte de PIX/CIP/transferência BTG, derivado na importação; `null` em documento importado antes dele existir. O nome nunca é gravado. */
  contraparteFp: string | null
}

export function referenciaFluxoConta(documentoFisicoId: string, provenancia: { aba: string; linha: number }): string {
  return `${documentoFisicoId}#${provenancia.aba}#${provenancia.linha}`
}

/**
 * Leitura da EVIDÊNCIA de fluxos de fronteira: mesma regra de vigência das rendas — só
 * documentos de escopo `vigente`, só a versão mais recente da capacidade por documento, nenhuma
 * deduplicação (cada linha é um fato posicional distinto). Nunca classifica o fluxo.
 */
export async function listarFluxosContaVigentes(db: Kysely<Database>): Promise<LeituraBtg<FluxoContaVigente>> {
  await assegurarLeituraPermitida(db)
  const suspensas = await contasBtgSuspensas(db)
  const linhas = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .innerJoin('extrato_conta_escopo as es', 'es.documento_fisico_id', 'dp.documento_fisico_id')
    .select([
      'dp.documento_fisico_id as documentoFisicoId',
      'es.conta_id as conta_id',
      'es.conta_id as contaId',
      're.provenancia_json as provenancia',
      're.payload_json as payload'
    ])
    .where('re.tipo', '=', 'btg-fluxo-conta-corrente')
    .where('dp.formato', '=', 'btg')
    .where('dp.capacidade', '=', 'fluxos-conta')
    .where('es.estado', '=', 'vigente')
    .where('dp.processamento_versao', '=', (eb) =>
      eb
        .selectFrom('documento_processamento as d2')
        .select((e) => e.fn.max('d2.processamento_versao').as('maxima'))
        .whereRef('d2.documento_fisico_id', '=', 'dp.documento_fisico_id')
        .where('d2.formato', '=', 'btg')
        .where('d2.capacidade', '=', 'fluxos-conta')
    )
    .orderBy('es.periodo_inicio')
    .orderBy('dp.documento_fisico_id')
    .orderBy('re.ordem')
    .execute()

  return leituraBtg(await Promise.all(linhas.filter(l => !suspensas.has(l.conta_id)).map(async (linha) => {
    const p = lerPayloadValidado<{ detalheAtivo: string | null; meio: string; data: string; sentido: 'entrada' | 'saida'; valor: number; contraparteEhTitular?: boolean; contraparteFp?: string }>(
      linha.payload,
      'btg-fluxo-conta-corrente',
      VALIDADORES_REGISTRO
    )
    const provenancia = JSON.parse(linha.provenancia) as { aba: string; linha: number }
    return {
      referencia: referenciaFluxoConta(linha.documentoFisicoId, provenancia),
      documentoFisicoId: linha.documentoFisicoId,
      contaId: (await grupoContasBtg(db, linha.contaId))[0]!,
      provenancia,
      detalheAtivo: p.detalheAtivo,
      meio: p.meio,
      data: p.data,
      sentido: p.sentido,
      valorCentavos: paraDinheiro(p.valor).centavos,
      contraparteEhTitular: typeof p.contraparteEhTitular === 'boolean' ? p.contraparteEhTitular : null,
      contraparteFp: typeof p.contraparteFp === 'string' && /^[0-9a-f]{64}$/.test(p.contraparteFp) ? p.contraparteFp : null
    }
  })), suspensas)
}

export interface CoberturaVigente {
  contaId: string
  inicio: string
  fim: string
}

/**
 * Intervalos cobertos pelos extratos VIGENTES (um por documento), por conta
 * (identificador técnico opaco). Só documentos `vigente` — substituído, em
 * conflito e rejeitado nunca contam. Sujeita à mesma trava de identidade da
 * leitura das rendas.
 */
export async function listarCoberturaVigente(db: Kysely<Database>): Promise<LeituraBtg<CoberturaVigente>> {
  await assegurarLeituraPermitida(db)
  const suspensas = await contasBtgSuspensas(db)
  const linhas = await db
    .selectFrom('extrato_conta_escopo')
    .select(['conta_id', 'periodo_inicio', 'periodo_fim'])
    .where('estado', '=', 'vigente')
    .orderBy('conta_id')
    .orderBy('periodo_inicio')
    .execute()
  return leituraBtg(await Promise.all(linhas.filter(l => !suspensas.has(l.conta_id)).map(async l => ({ contaId: (await grupoContasBtg(db, l.conta_id))[0]!, inicio: l.periodo_inicio, fim: l.periodo_fim }))), suspensas)
}

/**
 * Intervalos de extratos em CONFLITO de vigência, por conta. Nunca alimentam leitura de valores: servem só para
 * declarar que o período tocado por eles NÃO pode ser apresentado como completo (QA-BTG-01).
 */
export async function listarCoberturaEmConflito(db: Kysely<Database>): Promise<LeituraBtg<CoberturaVigente>> {
  await assegurarLeituraPermitida(db)
  const suspensas = await contasBtgSuspensas(db)
  const linhas = await db
    .selectFrom('extrato_conta_escopo')
    .select(['conta_id', 'periodo_inicio', 'periodo_fim'])
    .where('estado', '=', 'conflito')
    .orderBy('conta_id')
    .orderBy('periodo_inicio')
    .execute()
  return leituraBtg(await Promise.all(linhas.filter(l => !suspensas.has(l.conta_id)).map(async l => ({ contaId: (await grupoContasBtg(db, l.conta_id))[0]!, inicio: l.periodo_inicio, fim: l.periodo_fim }))), suspensas)
}

/** Quantidade de créditos de proventos extraídos de um documento (versão mais recente da capacidade) — só contagem, nunca valor. */
export async function contarRendasExtraidasDoDocumento(db: Kysely<Database>, documentoFisicoId: string): Promise<number> {
  const linha = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('dp.documento_fisico_id', '=', documentoFisicoId)
    .where('re.tipo', '=', 'btg-renda-recebida-conta-corrente')
    .where('dp.formato', '=', 'btg')
    .where('dp.capacidade', '=', 'renda-recebida')
    .where('dp.processamento_versao', '=', (eb) =>
      eb
        .selectFrom('documento_processamento as d2')
        .select((e) => e.fn.max('d2.processamento_versao').as('maxima'))
        .whereRef('d2.documento_fisico_id', '=', 'dp.documento_fisico_id')
        .where('d2.formato', '=', 'btg')
        .where('d2.capacidade', '=', 'renda-recebida')
    )
    .executeTakeFirst()
  return Number(linha?.n ?? 0)
}

export type CodigoRecusaDecisaoVigenciaBtg = 'conflito-inexistente' | 'estado-antigo' | 'sobreposicao-parcial-com-vigente' | 'emenda-de-saldo-incompativel' | 'continuidade-nao-comprovada'

export class DecisaoVigenciaBtgRecusadaError extends Error {
  constructor(readonly codigo: CodigoRecusaDecisaoVigenciaBtg) {
    super(codigo)
  }
}

export interface ConflitoVigenciaBtg {
  documentoFisicoId: string
  contaId: string
  periodoInicio: string
  periodoFim: string
  emitidoEm: string
  motivo: string | null
  versao: number
  /** Documentos vigentes da mesma conta cujo intervalo toca o do candidato. */
  sobrepostos: Array<{ documentoFisicoId: string; periodoInicio: string; periodoFim: string; emitidoEm: string; versao: number }>
  diasDivergentes: number
  /** `null` = a adoção é possível; senão o código da recusa que o servidor aplicaria. */
  recusaAdocao: CodigoRecusaDecisaoVigenciaBtg | null
}

/**
 * Adotar um candidato substitui o(s) vigente(s) sobreposto(s) por INTEIRO: só é seguro se o candidato cobre cada um por completo
 * (nenhum dia vigente fica sem cobertura, nenhuma composição parcial) e as bordas ainda encadeiam com os demais vigentes.
 */
function avaliarAdocao(
  candidato: EscopoLido,
  contaId: string,
  vigentes: readonly EscopoLido[]
): { recusa: CodigoRecusaDecisaoVigenciaBtg | null; sobrepostos: EscopoLido[] } {
  const intervalo: IntervaloDias = { inicio: candidato.periodoInicio, fim: candidato.periodoFim }
  const sobrepostos = vigentes.filter((v) => intervalosSeSobrepoem(intervalo, { inicio: v.periodoInicio, fim: v.periodoFim }))
  if (sobrepostos.some((v) => v.periodoInicio < candidato.periodoInicio || v.periodoFim > candidato.periodoFim)) {
    return { recusa: 'sobreposicao-parcial-com-vigente', sobrepostos }
  }
  const ids = new Set(sobrepostos.map((v) => v.documentoFisicoId))
  const restantes = vigentes.filter((v) => !ids.has(v.documentoFisicoId))
  const comoEscopo = { contaId, periodoInicio: candidato.periodoInicio, periodoFim: candidato.periodoFim, saldoAberturaCentavos: candidato.saldoAberturaCentavos, saldoFechamentoCentavos: candidato.saldoFechamentoCentavos } as EscopoExtratoContaCorrente
  return { recusa: emendasDivergentes(comoEscopo, restantes).length > 0 ? 'emenda-de-saldo-incompativel' : null, sobrepostos }
}

async function vigentesDaConta(db: Kysely<Database>, contaId: string): Promise<EscopoLido[]> {
  const linhas = (await db.selectFrom('extrato_conta_escopo').selectAll().where('conta_id', 'in', await grupoContasBtg(db, contaId)).where('estado', '=', 'vigente').execute()) as LinhaEscopo[]
  return linhas.map(lerEscopo)
}

/** Conflitos de vigência abertos, com a evidência reduzida a contagens e à elegibilidade da adoção. Nada é decidido aqui. */
export async function listarConflitosVigenciaBtg(db: Kysely<Database>): Promise<ConflitoVigenciaBtg[]> {
  await assegurarLeituraPermitida(db, true)
  const linhas = (await db
    .selectFrom('extrato_conta_escopo')
    .selectAll()
    .where('estado', '=', 'conflito')
    .orderBy('conta_id')
    .orderBy('periodo_inicio')
    .orderBy('emitido_em')
    .orderBy('documento_fisico_id')
    .execute()) as Array<LinhaEscopo & { evidencia_json: string | null }>
  const resultado: ConflitoVigenciaBtg[] = []
  for (const l of linhas) {
    const avaliacao = avaliarAdocao(lerEscopo(l), l.conta_id, await vigentesDaConta(db, l.conta_id))
    const sobrepostos = avaliacao.sobrepostos
    const recusa = await continuidadeBtgIndeterminada(db, l.conta_id) ? 'continuidade-nao-comprovada' as const : avaliacao.recusa
    const evidencia = l.evidencia_json ? (JSON.parse(l.evidencia_json) as { sobrepostos?: Array<{ diasComparados: Array<{ data: string; igual: boolean }> }> }) : null
    const divergentes = new Set<string>()
    for (const s of evidencia?.sobrepostos ?? []) for (const d of s.diasComparados) if (!d.igual) divergentes.add(d.data)
    resultado.push({
      documentoFisicoId: l.documento_fisico_id,
      contaId: l.conta_id,
      periodoInicio: l.periodo_inicio,
      periodoFim: l.periodo_fim,
      emitidoEm: l.emitido_em,
      motivo: l.motivo_estado,
      versao: l.versao,
      sobrepostos: sobrepostos.map((v) => ({ documentoFisicoId: v.documentoFisicoId, periodoInicio: v.periodoInicio, periodoFim: v.periodoFim, emitidoEm: v.emitidoEm, versao: v.versao })),
      diasDivergentes: divergentes.size,
      recusaAdocao: recusa
    })
  }
  return resultado
}

export interface DecisaoConflitoVigenciaBtgInput {
  documentoFisicoId: string
  versaoEsperada: number
  /** Versões dos vigentes sobrepostos que a pessoa viu — qualquer mudança desde então recusa a decisão. */
  vigentesEsperados: ReadonlyArray<{ documentoFisicoId: string; versao: number }>
  decisao: 'adotar' | 'descartar'
}

/**
 * Decisão HUMANA sobre um extrato em conflito (nunca automática). Atômica, numa transação; nada é apagado:
 * - `descartar`: o candidato fica `substituido` (preservado, fora da leitura); os vigentes não mudam;
 * - `adotar`: só se `avaliarAdocao` permitir; os vigentes sobrepostos viram `substituido` e o candidato `vigente`.
 * Sem composição por dia e sem soma de documentos. Cada passo grava histórico com motivo `decisao-humana-*`.
 */
export async function decidirConflitoVigenciaBtg(db: Kysely<Database>, input: DecisaoConflitoVigenciaBtgInput): Promise<void> {
  await assegurarLeituraPermitida(db, true)
  await db.transaction().execute(async (trx) => {
    const agora = new Date().toISOString()
    const linha = (await trx.selectFrom('extrato_conta_escopo').selectAll().where('documento_fisico_id', '=', input.documentoFisicoId).executeTakeFirst()) as LinhaEscopo | undefined
    if (!linha || linha.estado !== 'conflito') throw new DecisaoVigenciaBtgRecusadaError('conflito-inexistente')
    if (linha.versao !== input.versaoEsperada) throw new DecisaoVigenciaBtgRecusadaError('estado-antigo')
    if (input.decisao === 'adotar' && await continuidadeBtgIndeterminada(trx, linha.conta_id)) throw new DecisaoVigenciaBtgRecusadaError('continuidade-nao-comprovada')
    const { recusa, sobrepostos } = avaliarAdocao(lerEscopo(linha), linha.conta_id, await vigentesDaConta(trx, linha.conta_id))
    const esperados = new Map(input.vigentesEsperados.map((v) => [v.documentoFisicoId, v.versao]))
    if (sobrepostos.length !== esperados.size || sobrepostos.some((v) => esperados.get(v.documentoFisicoId) !== v.versao)) {
      throw new DecisaoVigenciaBtgRecusadaError('estado-antigo')
    }

    const mudarEstado = async (id: string, versao: number, de: EstadoExtratoConta, para: EstadoExtratoConta, motivo: string, substituidoPor: string | null) => {
      const r = await trx
        .updateTable('extrato_conta_escopo')
        .set({ estado: para, motivo_estado: motivo, substituido_por: substituidoPor, versao: versao + 1, atualizado_em: agora })
        .where('documento_fisico_id', '=', id)
        .where('estado', '=', de)
        .where('versao', '=', versao)
        .executeTakeFirst()
      if (Number(r.numUpdatedRows) !== 1) throw new DecisaoVigenciaBtgRecusadaError('estado-antigo')
      await registrarHistorico(trx, id, de, para, motivo, substituidoPor, agora)
    }

    if (input.decisao === 'descartar') {
      await mudarEstado(linha.documento_fisico_id, linha.versao, 'conflito', 'substituido', 'decisao-humana-descartar-candidato', null)
      return
    }
    if (recusa) throw new DecisaoVigenciaBtgRecusadaError(recusa)
    for (const v of sobrepostos) {
      await mudarEstado(v.documentoFisicoId, v.versao, 'vigente', 'substituido', 'substituido-por-decisao-humana', linha.documento_fisico_id)
    }
    await mudarEstado(linha.documento_fisico_id, linha.versao, 'conflito', 'vigente', 'decisao-humana-adotar-candidato', null)
  })
}
