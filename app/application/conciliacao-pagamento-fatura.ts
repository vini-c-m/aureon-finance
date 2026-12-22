import { mapaCompetenciaDecididaFaturaC6 } from '../persistence/repositorio-decisao-fatura-c6.js'
import { createHash } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import {
  calcularCandidatasPagamentoFatura,
  coberturaDosPagamentos,
  detectarSuspeitasPagamentoNaoTipado,
  provarPagamentosPorFaturaImportada,
  situacaoDoPagamento,
  validarDecisaoConciliacao,
  type CandidataPagamentoFatura,
  type CodigoRecusaConciliacao,
  type EmissorFatura,
  type FaturaParaConciliar,
  type PagamentoParaConciliar
} from '../domain/conciliacao-pagamento-fatura.js'
import { corrigirClassificacao, obterOrigemClassificacao } from '../persistence/repositorio-classificacao.js'
import { listarLinhasParaConciliacaoCartao, type LinhaConciliacaoCartao } from '../persistence/repositorio-consulta.js'
import { listarEscoposFatura } from '../persistence/repositorio-escopo-fatura.js'
import {
  ChaveSolicitacaoConciliacaoReutilizadaError,
  desfazerVinculo,
  listarHistoricoVinculo,
  listarVinculos,
  registrarVinculo,
  VinculoInexistenteError,
  type VinculoPersistido
} from '../persistence/repositorio-conciliacao-pagamento-fatura.js'
import { idsBoletosAEsclarecer } from './natureza-pagamento.js'
import { lerDireto, type CompartilharLeitura } from './leitura-compartilhada.js'
import { normalizarTextoObservado } from './prova-pagamento-fatura.js'
import { resolverOpcoesLeitura, type RegimeLeitura } from './regime-leitura-santander.js'
import { determinarPeriodo, type Periodo } from '../domain/periodo.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import type {
  CartaoSemDetalhamentoIpc,
  CandidataConciliacaoIpc,
  AlertaIntegridadeCartaoIpc,
  IntegridadeCartaoMensalIpc,
  PeriodoIpc,
  ConciliacaoCartaoIpc,
  DesfazerVinculoPagamentoCartaoInput,
  FaturaConciliacaoIpc,
  PagamentoConciliacaoIpc,
  ResultadoConciliacaoCartaoIpc,
  SuspeitaConciliacaoIpc,
  VincularPagamentoCartaoInput
} from './ipc-contract.js'

/**
 * Conciliação pagamento de cartão × fatura (Pacote 1). Camada de aplicação: lê a evidência NO MESMO regime de vigência das
 * demais leituras, calcula candidatas (coincidência de valor, nunca prova) e grava só a decisão HUMANA. Não cria lançamento, não altera
 * classificação sozinha e não muda Entradas/Saídas/Resultado. O renderer só vê ordinais (`p1`, `f1`, `s1`), datas, valores e rótulos neutros.
 */

const PADRAO_REF_PAGAMENTO = /^p([1-9]\d{0,5})$/
const PADRAO_REF_FATURA = /^f([1-9]\d{0,3})$/
const PADRAO_IMPRESSAO = /^[0-9a-f]{32}$/
const PADRAO_CHAVE = /^[A-Za-z0-9_-]{8,64}$/

export class EntradaConciliacaoInvalidaError extends Error {}

const objeto = (bruto: unknown): Record<string, unknown> => {
  if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) throw new EntradaConciliacaoInvalidaError('payload')
  return bruto as Record<string, unknown>
}

function comuns(o: Record<string, unknown>): { pagamentoRef: string; impressao: string; chaveSolicitacao: string } {
  if (typeof o['pagamentoRef'] !== 'string' || !PADRAO_REF_PAGAMENTO.test(o['pagamentoRef'])) throw new EntradaConciliacaoInvalidaError('pagamentoRef')
  if (typeof o['impressao'] !== 'string' || !PADRAO_IMPRESSAO.test(o['impressao'])) throw new EntradaConciliacaoInvalidaError('impressao')
  if (typeof o['chaveSolicitacao'] !== 'string' || !PADRAO_CHAVE.test(o['chaveSolicitacao'])) throw new EntradaConciliacaoInvalidaError('chaveSolicitacao')
  return { pagamentoRef: o['pagamentoRef'], impressao: o['impressao'], chaveSolicitacao: o['chaveSolicitacao'] }
}

export function validarVincularPagamentoCartaoInput(bruto: unknown): VincularPagamentoCartaoInput {
  const o = objeto(bruto)
  const c = comuns(o)
  const decisao = o['decisao']
  if (decisao !== 'vinculada' && decisao !== 'fatura-nao-importada') throw new EntradaConciliacaoInvalidaError('decisao')
  const faturaRef = o['faturaRef'] ?? null
  if (decisao === 'vinculada') {
    if (typeof faturaRef !== 'string' || !PADRAO_REF_FATURA.test(faturaRef)) throw new EntradaConciliacaoInvalidaError('faturaRef')
  } else if (faturaRef !== null) throw new EntradaConciliacaoInvalidaError('faturaRef')
  return { ...c, decisao, faturaRef: faturaRef as string | null }
}

export function validarDesfazerVinculoPagamentoCartaoInput(bruto: unknown): DesfazerVinculoPagamentoCartaoInput {
  return comuns(objeto(bruto))
}

const ORIGENS_EXTRATO = new Set(['lancamento-c6', 'lancamento-santander', 'lancamento-banco-a'])
const EMISSOR_POR_ORIGEM_FATURA: Record<string, EmissorFatura> = { 'lancamento-fatura-c6': 'c6', 'lancamento-fatura-itau': 'itau', 'lancamento-fatura-santander': 'santander' }
const INSTITUICAO_POR_ORIGEM: Record<string, string> = { 'lancamento-c6': 'C6', 'lancamento-santander': 'Santander', 'lancamento-banco-a': 'Banco' }

/** Normaliza as datas que os documentos declaram (ISO ou dd/mm/aaaa) para ISO; `null` quando não dá para provar. */
export function paraDataIso(bruta: string): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(bruta)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(bruta.trim())
  return br ? `${br[3]}-${br[2]}-${br[1]}` : null
}

interface Contexto {
  linhas: LinhaConciliacaoCartao[]
  faturas: FaturaParaConciliar[]
  pagamentos: Array<PagamentoParaConciliar & { instituicao: string }>
  tipados: Set<number>
  candidatas: CandidataPagamentoFatura[]
  vinculos: Map<number, VinculoPersistido>
  refFatura: Map<string, string>
  refPagamento: Map<number, string>
  documentoPorRefFatura: Map<string, string>
  pagamentoPorRef: Map<string, number>
  /** Competência declarada pelo usuário (C6), por documento — a única fonte de mês para fatura sem vencimento lido. */
  competenciaDeclarada: Map<string, Periodo>
}

async function vencimentos(db: Kysely<Database>): Promise<Map<string, string>> {
  const mapa = new Map<string, string>()
  for (const e of await listarEscoposFatura(db)) {
    // C6: vencimento DERIVADO da aba + datas das compras; só existe quando o ano é único e consistente. A competência declarada pelo usuário prevalece (ver `montarContexto`).
    if ((e.instituicao === 'itau' || e.instituicao === 'c6') && e.periodoReferencia &&/^\d{4}-\d{2}-\d{2}$/.test(e.periodoReferencia)) mapa.set(e.documentoFisicoId, e.periodoReferencia)
  }
  const registros = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['dp.documento_fisico_id as documento', 'dp.processamento_versao as versao', 're.payload_json as payload'])
    .where('re.tipo', '=', 'santander-fatura-documento')
    .orderBy('dp.processamento_versao')
    .execute()
  for (const r of registros) {
    try {
      const v = (JSON.parse(r.payload) as { vencimentoOriginal?: unknown }).vencimentoOriginal
      const iso = typeof v === 'string' ? paraDataIso(v) : null
      if (iso) mapa.set(r.documento, iso)
    } catch {
      // payload ilegível: sem vencimento (nunca inventado)
    }
  }
  return mapa
}

async function montarContexto(db: Kysely<Database>, regime: RegimeLeitura): Promise<Contexto> {
  const opcoes = await resolverOpcoesLeitura(db, regime)
  const linhas = await listarLinhasParaConciliacaoCartao(db, opcoes)
  const venc = await vencimentos(db)
  // Só a competência DECIDIDA por pessoa substitui o vencimento; o mês automático é derivado do próprio vencimento, que continua valendo.
  for (const documentoId of (await mapaCompetenciaDecididaFaturaC6(db)).keys()) venc.delete(documentoId)

  const porDoc = new Map<string, FaturaParaConciliar>()
  for (const l of linhas) {
    const emissor = EMISSOR_POR_ORIGEM_FATURA[l.origemTipo]
    if (!emissor) continue
    const f = porDoc.get(l.documentoFisicoId) ?? { documentoId: l.documentoFisicoId, emissor, lancamentos: 0, comprasCentavos: 0, liquidoCentavos: 0, vencimento: venc.get(l.documentoFisicoId) ?? null }
    f.lancamentos += 1
    f.liquidoCentavos += l.centavos
    if (l.centavos > 0) f.comprasCentavos += l.centavos
    porDoc.set(l.documentoFisicoId, f)
  }
  const faturas = [...porDoc.values()].sort((a, b) => a.emissor.localeCompare(b.emissor) || (a.vencimento ?? '').localeCompare(b.vencimento ?? '') || a.documentoId.localeCompare(b.documentoId))

  const pagamentos = linhas
    .filter((l) => ORIGENS_EXTRATO.has(l.origemTipo) && l.tipoEconomico === 'PagamentoFatura' && l.centavos < 0)
    .map((l) => ({ id: l.id, data: paraDataIso(l.dataBruta) ?? '', centavos: Math.abs(l.centavos), origemTipo: l.origemTipo, textoNormalizado: normalizarTextoObservado(l.textoObservado), instituicao: INSTITUICAO_POR_ORIGEM[l.origemTipo] ?? 'Extrato' }))
    .sort((a, b) => a.data.localeCompare(b.data) || a.id - b.id)

  const vinculos = new Map((await listarVinculos(db)).filter((v) => v.estado === 'ativa').map((v) => [v.pagamentoId, v]))
  return {
    linhas,
    faturas,
    pagamentos,
    tipados: new Set(pagamentos.map((p) => p.id)),
    candidatas: calcularCandidatasPagamentoFatura(pagamentos, faturas),
    vinculos,
    refFatura: new Map(faturas.map((f, i) => [f.documentoId, `f${i + 1}`])),
    refPagamento: new Map(pagamentos.map((p, i) => [p.id, `p${i + 1}`])),
    documentoPorRefFatura: new Map(faturas.map((f, i) => [`f${i + 1}`, f.documentoId])),
    pagamentoPorRef: new Map(pagamentos.map((p, i) => [`p${i + 1}`, p.id])),
    competenciaDeclarada: opcoes.c6CompetenciaPorDocumento ?? new Map()
  }
}

function impressaoDe(ctx: Contexto, p: PagamentoParaConciliar, vinculo: VinculoPersistido | null, candidatas: CandidataPagamentoFatura[]): string {
  const estado = JSON.stringify([
    p.id,
    p.centavos,
    p.data,
    vinculo ? [vinculo.decisao, vinculo.faturaDocumentoId, vinculo.versao] : null,
    candidatas.map((c) => [c.faturaDocumentoId, c.confianca]),
    ctx.faturas.map((f) => [f.documentoId, f.comprasCentavos, f.liquidoCentavos])
  ])
  return createHash('sha256').update(estado).digest('hex').slice(0, 32)
}

/** Mês só por prova: vencimento lido ou competência declarada; nunca pela data das compras nem pelo pagamento. */
function mesDaFatura(f: FaturaParaConciliar, declarada: Map<string, Periodo>): PeriodoIpc | null {
  const p = (f.vencimento ? determinarPeriodo(f.vencimento) : null) ?? declarada.get(f.documentoId) ?? null
  return p ? { ano: p.ano, mes: p.mes } : null
}

/**
 * Tipa como `PagamentoFatura` as saídas de extrato comprovadas pela fatura importada (`provarPagamentosPorFaturaImportada`). Mesma
 * disciplina da prova F02: só linha sem Tipo Econômico e nunca a de decisão humana; escrita auditada com origem 'regra' (reversível; a reavaliação retira e só
 * reaplica enquanto a prova existir). Só faturas que o regime de leitura enxerga (reemissões não criam ambiguidade nem prova).
 */
/** Saídas dos extratos com data ISO e valor absoluto (evidência para sugestões; nunca altera nada). */
export async function listarSaidasDeExtrato(db: Kysely<Database>): Promise<Array<{ data: string; centavos: number }>> {
  const ctx = await montarContexto(db, { filtroVigenciaSantander: true, filtroVigenciaItau: true })
  return ctx.linhas.filter((l) => ORIGENS_EXTRATO.has(l.origemTipo) && l.centavos < 0).map((l) => ({ data: paraDataIso(l.dataBruta) ?? '', centavos: Math.abs(l.centavos) }))
}

export async function aplicarProvaPorFaturaImportada(db: Kysely<Database>): Promise<{ tipados: number[] }> {
  const ctx = await montarContexto(db, { filtroVigenciaSantander: true, filtroVigenciaItau: true })
  if (ctx.faturas.length === 0) return { tipados: [] }
  const saidas = ctx.linhas.filter((l) => ORIGENS_EXTRATO.has(l.origemTipo) && l.centavos < 0)
  const paraProva = saidas.map((l) => ({ id: l.id, data: paraDataIso(l.dataBruta) ?? '', centavos: Math.abs(l.centavos), origemTipo: l.origemTipo, textoNormalizado: normalizarTextoObservado(l.textoObservado) }))
  const elegiveis = new Set(saidas.filter((l) => l.tipoEconomico === null).map((l) => l.id))
  const vinculadas = faturasVinculadas(ctx)
  const tipados: number[] = []
  for (const p of provarPagamentosPorFaturaImportada(paraProva, ctx.faturas, elegiveis, vinculadas)) {
    const origem = await obterOrigemClassificacao(db, p.pagamentoId)
    if (origem.origem === 'manual') continue // decisão humana nunca é sobrescrita
    const r = await corrigirClassificacao(db, p.pagamentoId, origem.versao, { tipoEconomico: { acao: 'definir', valor: 'PagamentoFatura' } }, { origem: 'regra' })
    if (r.sucesso) tipados.push(p.pagamentoId)
  }
  return { tipados }
}

const faturasVinculadas = (ctx: Contexto): Set<string> => new Set([...ctx.vinculos.values()].map((v) => v.faturaDocumentoId).filter((d): d is string => d !== null))

export async function obterConciliacaoCartao(db: Kysely<Database>, regime: RegimeLeitura = {}): Promise<ConciliacaoCartaoIpc> {
  try {
    const ctx = await montarContexto(db, regime)
    const disponiveis = new Set(ctx.faturas.map((f) => f.documentoId))

    const pagamentosIpc: PagamentoConciliacaoIpc[] = []
    const automaticos: Array<{ pagamentoId: number; faturaDocumentoId: string }> = []
    for (const p of ctx.pagamentos) {
      const vinculo = ctx.vinculos.get(p.id) ?? null
      const cands = ctx.candidatas.filter((c) => c.pagamentoId === p.id)
      const situacao = situacaoDoPagamento(vinculo ? { decisao: vinculo.decisao, faturaDocumentoId: vinculo.faturaDocumentoId } : null, cands, disponiveis, faturasVinculadas(ctx))
      const documentoVinculado = vinculo?.faturaDocumentoId ?? (situacao === 'conciliado-automatico' ? cands[0]!.faturaDocumentoId : null)
      if (situacao === 'conciliado-automatico') automaticos.push({ pagamentoId: p.id, faturaDocumentoId: documentoVinculado as string })
      const faturaVinculada = documentoVinculado ? ctx.faturas.find((f) => f.documentoId === documentoVinculado) : undefined
      const historico = (await listarHistoricoVinculo(db, p.id)).map((h) => ({ decisao: h.decisao, estado: h.estado, alteradoEm: h.alteradoEm }))
      pagamentosIpc.push({
        ref: ctx.refPagamento.get(p.id) as string,
        data: p.data,
        centavos: p.centavos,
        instituicao: p.instituicao,
        situacao,
        decisao: vinculo?.decisao ?? null,
        faturaRef: documentoVinculado ? (ctx.refFatura.get(documentoVinculado) ?? null) : null,
        valorConfereComVinculo: faturaVinculada ? faturaVinculada.comprasCentavos === p.centavos || faturaVinculada.liquidoCentavos === p.centavos : null,
        candidatas: cands.map(
          (c): CandidataConciliacaoIpc => ({
            faturaRef: ctx.refFatura.get(c.faturaDocumentoId) as string,
            confianca: c.confianca,
            valorConfere: c.criterios.valorConfere,
            dataProximaDoVencimento: c.criterios.dataProximaDoVencimento,
            emissorCompativel: c.criterios.emissorCompativel,
            alternativasDoPagamento: c.criterios.alternativasDoPagamento,
            alternativasDaFatura: c.criterios.alternativasDaFatura
          })
        ),
        historico,
        impressao: impressaoDe(ctx, p, vinculo, cands)
      })
    }

    const vinculadosPorFatura = new Map<string, number[]>()
    for (const v of ctx.vinculos.values()) {
      if (v.decisao === 'vinculada' && v.faturaDocumentoId && ctx.tipados.has(v.pagamentoId)) vinculadosPorFatura.set(v.faturaDocumentoId, [...(vinculadosPorFatura.get(v.faturaDocumentoId) ?? []), v.pagamentoId])
    }
    for (const a of automaticos) vinculadosPorFatura.set(a.faturaDocumentoId, [...(vinculadosPorFatura.get(a.faturaDocumentoId) ?? []), a.pagamentoId])
    const faturasIpc: FaturaConciliacaoIpc[] = ctx.faturas.map((f) => {
      const pagos = (vinculadosPorFatura.get(f.documentoId) ?? []).map((id) => (ctx.pagamentos.find((p) => p.id === id) as PagamentoParaConciliar).centavos)
      const pago = pagos.reduce((s, c) => s + c, 0)
      const alvo = f.comprasCentavos > 0 ? f.comprasCentavos : f.liquidoCentavos
      return {
        ref: ctx.refFatura.get(f.documentoId) as string,
        emissor: f.emissor,
        vencimento: f.vencimento,
        mes: mesDaFatura(f, ctx.competenciaDeclarada),
        lancamentos: f.lancamentos,
        comprasCentavos: f.comprasCentavos,
        liquidoCentavos: f.liquidoCentavos,
        pagamentosVinculados: pagos.length,
        pagoCentavos: pago,
        situacaoPagamento: pagos.length === 0 ? 'sem-pagamento-vinculado' : pago === f.comprasCentavos || pago === f.liquidoCentavos ? 'pago-conforme-total' : pago < alvo ? 'pago-parcialmente' : 'pago-acima-do-total'
      }
    })

    const saidasNaoTipadas = ctx.linhas
      .filter((l) => ORIGENS_EXTRATO.has(l.origemTipo) && l.tipoEconomico === null && l.centavos < 0)
      .map((l) => ({ id: l.id, data: paraDataIso(l.dataBruta) ?? '', centavos: Math.abs(l.centavos), origemTipo: l.origemTipo }))
    const porId = new Map(ctx.linhas.map((l) => [l.id, l]))
    const suspeitasIpc: SuspeitaConciliacaoIpc[] = detectarSuspeitasPagamentoNaoTipado(saidasNaoTipadas, ctx.faturas).map((s, i) => {
      const l = porId.get(s.lancamentoId) as LinhaConciliacaoCartao
      return {
        ref: `s${i + 1}`,
        entidadeDefinitivaId: l.id,
        versaoClassificacao: l.versaoClassificacao,
        data: paraDataIso(l.dataBruta) ?? '',
        centavos: Math.abs(l.centavos),
        instituicao: INSTITUICAO_POR_ORIGEM[l.origemTipo] ?? 'Extrato',
        faturaRef: ctx.refFatura.get(s.faturaDocumentoId) as string,
        confianca: s.confianca,
        dataProximaDoVencimento: s.dataProximaDoVencimento
      }
    })

    const conta = (sit: string) => pagamentosIpc.filter((p) => p.situacao === sit).length
    return {
      estado: 'ok',
      faturas: faturasIpc,
      pagamentos: pagamentosIpc,
      suspeitas: suspeitasIpc,
      resumo: {
        pagamentos: pagamentosIpc.length,
        conciliados: conta('conciliado'),
        automaticos: conta('conciliado-automatico'),
        ambiguos: conta('ambiguo'),
        semFatura: conta('sem-fatura'),
        faturaNaoImportada: conta('fatura-nao-importada'),
        indisponiveis: conta('fatura-vinculada-indisponivel'),
        suspeitas: suspeitasIpc.length,
        faturasSemPagamento: faturasIpc.filter((f) => f.situacaoPagamento === 'sem-pagamento-vinculado').length
      }
    }
  } catch {
    console.error('[aureon] não foi possível montar a conciliação de pagamentos de cartão.')
    return { estado: 'erro' } // falha de leitura NUNCA vira "nada a conciliar"
  }
}

/**
 * Pagamentos de fatura do MÊS (pela data do pagamento) sem fatura que os cubra — "Cartão sem detalhamento". Só leitura: nunca cria lançamento nem vínculo e
 * não muda Entradas, Saídas nem Resultado (o contrato de fluxo exclui o pagamento como sempre). Falha de leitura vira `null` (nunca "nenhum").
 */
export async function obterCartaoSemDetalhamento(db: Kysely<Database>, periodo: Periodo, regime: RegimeLeitura = {}, compartilhar: CompartilharLeitura = lerDireto): Promise<CartaoSemDetalhamentoIpc | null> {
  try {
    const { ctx, aEsclarecerIds } = await compartilhar('cartao-contexto', regime, async () => {
      const contexto = await montarContexto(db, regime)
      return { ctx: contexto, aEsclarecerIds: await idsBoletosAEsclarecer(db, contexto.linhas) }
    })
    const disponiveis = new Set(ctx.faturas.map((f) => f.documentoId))
    // Todos os pagamentos entram na decisão (uma fatura cobre um pagamento), e só depois o resultado é recortado pelo mês.
    // Boleto sem evidência não é presumido como cartão. Fica fora da cobertura (não consome fatura nem vira "sem detalhe") até a resposta.
    const declaradaNaoImportada = new Set<number>()
    const cobertura = coberturaDosPagamentos(
      ctx.pagamentos.filter((p) => !aEsclarecerIds.has(p.id)).map((p) => {
        const vinculo = ctx.vinculos.get(p.id) ?? null
        const candidatas = ctx.candidatas.filter((c) => c.pagamentoId === p.id)
        const situacao = situacaoDoPagamento(vinculo ? { decisao: vinculo.decisao, faturaDocumentoId: vinculo.faturaDocumentoId } : null, candidatas, disponiveis, faturasVinculadas(ctx))
        if (situacao === 'fatura-nao-importada') declaradaNaoImportada.add(p.id)
        return { pagamento: p, candidatas, faturaVinculadaId: vinculo?.faturaDocumentoId ?? null, situacao }
      }),
      ctx.faturas,
      (f) => { const m = mesDaFatura(f, ctx.competenciaDeclarada); return m ? { ano: m.ano, mes: m.mes } : null }
    )
    const itens: Array<{ data: string; instituicao: string; centavos: number; declarada: boolean }> = []
    let aConferir = 0
    let aConferirCentavos = 0
    let aEsclarecer = 0
    let aEsclarecerCentavos = 0
    for (const p of ctx.pagamentos) {
      const dp = determinarPeriodo(p.data)
      if (dp === null || dp.ano !== periodo.ano || dp.mes !== periodo.mes) continue
      if (aEsclarecerIds.has(p.id)) {
        aEsclarecer += 1
        aEsclarecerCentavos += p.centavos
        continue
      }
      const c = cobertura.get(p.id)
      if (c?.cobertura === 'a-conferir') {
        aConferir += 1
        aConferirCentavos += p.centavos
      }
      if (c && c.semDetalheCentavos > 0) itens.push({ data: p.data, instituicao: p.instituicao, centavos: c.semDetalheCentavos, declarada: declaradaNaoImportada.has(p.id) })
    }
    const total = itens.reduce((s, i) => s + i.centavos, 0)
    return {
      quantidade: itens.length,
      valor: formatarDinheiro({ centavos: total }),
      itens: itens.map((i) => ({ data: i.data, instituicao: i.instituicao, valor: formatarDinheiro({ centavos: i.centavos }), motivo: i.declarada ? ('declarada' as const) : ('sem-fatura-correspondente' as const) })),
      aConferir: { quantidade: aConferir, valor: formatarDinheiro({ centavos: aConferirCentavos }) },
      aEsclarecer: { quantidade: aEsclarecer, valor: formatarDinheiro({ centavos: aEsclarecerCentavos }) }
    }
  } catch {
    console.error('[aureon] não foi possível calcular o Cartão sem detalhamento.')
    return null
  }
}

const MENSAGENS: Record<CodigoRecusaConciliacao, string> = {
  'pagamento-inexistente-ou-nao-tipado': 'Este pagamento não está mais disponível como pagamento de fatura. Atualize a tela. Nada foi alterado.',
  'fatura-inexistente': 'Esta fatura não está mais disponível (não é a que está em uso ou não foi lida). Atualize a tela. Nada foi alterado.',
  'fatura-obrigatoria': 'Escolha a fatura que este pagamento quitou. Nada foi alterado.',
  'fatura-nao-permitida': 'Pedido inválido. Nada foi alterado.'
}

const ANTIGO: ResultadoConciliacaoCartaoIpc = {
  resultado: 'recusado',
  motivo: 'estado-antigo',
  mensagem: 'Os documentos ou as decisões mudaram desde que você abriu esta tela. Revise as informações e decida de novo. Nada foi alterado.',
  requerRevisao: true
}

export async function vincularPagamentoCartao(db: Kysely<Database>, entrada: VincularPagamentoCartaoInput, regime: RegimeLeitura = {}): Promise<ResultadoConciliacaoCartaoIpc> {
  try {
    const ctx = await montarContexto(db, regime)
    const pagamentoId = ctx.pagamentoPorRef.get(entrada.pagamentoRef)
    const p = ctx.pagamentos.find((x) => x.id === pagamentoId)
    if (pagamentoId === undefined || !p) return ANTIGO
    const atual = ctx.vinculos.get(pagamentoId) ?? null
    const cands = ctx.candidatas.filter((c) => c.pagamentoId === pagamentoId)
    if (impressaoDe(ctx, p, atual, cands) !== entrada.impressao) return ANTIGO
    const faturaDocumentoId = entrada.faturaRef === null ? null : (ctx.documentoPorRefFatura.get(entrada.faturaRef) ?? null)
    if (entrada.decisao === 'vinculada' && faturaDocumentoId === null) return ANTIGO
    const recusa = validarDecisaoConciliacao({ decisao: entrada.decisao, pagamentoId, faturaDocumentoId, pagamentosTipados: ctx.tipados, faturasDisponiveis: new Set(ctx.faturas.map((f) => f.documentoId)) })
    if (recusa) return { resultado: 'recusado', motivo: 'recusada', mensagem: MENSAGENS[recusa], requerRevisao: false }
    const r = await registrarVinculo(db, { pagamentoId, decisao: entrada.decisao, faturaDocumentoId, chaveSolicitacao: entrada.chaveSolicitacao })
    return { resultado: r.resultado === 'sem-alteracao' ? 'sem-alteracao' : 'aplicado' }
  } catch (e) {
    if (e instanceof ChaveSolicitacaoConciliacaoReutilizadaError) return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false }
    console.error('[aureon] falha ao registrar a conciliação de pagamento de cartão.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível registrar a decisão. Nada foi alterado.', requerRevisao: true }
  }
}

export async function desfazerVinculoPagamentoCartao(db: Kysely<Database>, entrada: DesfazerVinculoPagamentoCartaoInput, regime: RegimeLeitura = {}): Promise<ResultadoConciliacaoCartaoIpc> {
  try {
    const ctx = await montarContexto(db, regime)
    const pagamentoId = ctx.pagamentoPorRef.get(entrada.pagamentoRef)
    const p = ctx.pagamentos.find((x) => x.id === pagamentoId)
    if (pagamentoId === undefined || !p) return ANTIGO
    const atual = ctx.vinculos.get(pagamentoId) ?? null
    if (impressaoDe(ctx, p, atual, ctx.candidatas.filter((c) => c.pagamentoId === pagamentoId)) !== entrada.impressao) return ANTIGO
    if (atual === null) return { resultado: 'recusado', motivo: 'recusada', mensagem: 'Não há decisão para desfazer neste pagamento. Nada foi alterado.', requerRevisao: true }
    const r = await desfazerVinculo(db, { pagamentoId, chaveSolicitacao: entrada.chaveSolicitacao })
    return { resultado: r.resultado === 'sem-alteracao' ? 'sem-alteracao' : 'aplicado' }
  } catch (e) {
    if (e instanceof VinculoInexistenteError) return { resultado: 'recusado', motivo: 'recusada', mensagem: 'Não há decisão para desfazer neste pagamento. Nada foi alterado.', requerRevisao: true }
    console.error('[aureon] falha ao desfazer a conciliação de pagamento de cartão.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível desfazer a decisão. Nada foi alterado.', requerRevisao: true }
  }
}

/**
 * Alertas do mês para o Financeiro (Pacote 2A, Frente C). Reaproveita a conciliação (nenhum segundo motor) e só recorta por mês:
 * pagamentos/suspeitas pela data do lançamento no extrato; faturas pelo mês provado (vencimento ou competência declarada).
 * Fatura sem mês provado não entra em nenhum mês. "Fatura sem pagamento vinculado" é ausência de comprovação, nunca inadimplência.
 * Somente leitura: não escreve nada e não influencia Entradas/Saídas/Resultado.
 */
export async function obterIntegridadeCartaoDoMes(db: Kysely<Database>, periodo: PeriodoIpc, regime: RegimeLeitura = {}, compartilhar: CompartilharLeitura = lerDireto): Promise<IntegridadeCartaoMensalIpc> {
  const c = await compartilhar('conciliacao-cartao', regime, () => obterConciliacaoCartao(db, regime), (v) => v.estado !== 'ok')
  if (c.estado !== 'ok') return { estado: 'erro' }
  const noMes = (iso: string) => {
    const p = determinarPeriodo(iso)
    return p !== null && p.ano === periodo.ano && p.mes === periodo.mes
  }
  const soma = (xs: Array<{ centavos: number }>) => formatarDinheiro({ centavos: xs.reduce((s, x) => s + x.centavos, 0) })
  const pagamentos = c.pagamentos.filter((p) => noMes(p.data))
  const semVinculo = pagamentos.filter((p) => p.situacao === 'sem-fatura')
  const ambiguos = pagamentos.filter((p) => p.situacao === 'ambiguo')
  const revisao = pagamentos.filter((p) => p.situacao === 'fatura-vinculada-indisponivel')
  const suspeitas = c.suspeitas.filter((s) => noMes(s.data))
  const faturas = c.faturas.filter((f) => f.mes !== null && f.mes.ano === periodo.ano && f.mes.mes === periodo.mes && f.situacaoPagamento === 'sem-pagamento-vinculado')
  const alertas: AlertaIntegridadeCartaoIpc[] = []
  if (suspeitas.length > 0) alertas.push({ tipo: 'possivel-dupla-contagem', quantidade: suspeitas.length, valor: soma(suspeitas) })
  if (semVinculo.length > 0) alertas.push({ tipo: 'pagamento-sem-vinculo-confirmado', quantidade: semVinculo.length, valor: soma(semVinculo) })
  if (ambiguos.length > 0) alertas.push({ tipo: 'correspondencia-ambigua', quantidade: ambiguos.length, valor: soma(ambiguos) })
  if (revisao.length > 0) alertas.push({ tipo: 'vinculo-requer-revisao', quantidade: revisao.length })
  if (faturas.length > 0) alertas.push({ tipo: 'fatura-sem-pagamento-vinculado', quantidade: faturas.length, valor: soma(faturas.map((f) => ({ centavos: f.comprasCentavos > 0 ? f.comprasCentavos : f.liquidoCentavos }))) })
  return { estado: 'ok', alertas }
}
