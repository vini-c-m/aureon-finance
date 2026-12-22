import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarPeriodosComPosicoesDatadas, listarPosicoesConfirmadas, type PosicaoConfirmada } from '../persistence/repositorio-consulta.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import { identidadeAtivoBtg } from '../domain/sobreposicao-btg.js'
import { obterCoberturaBtg } from './cobertura-btg.js'
import { obterProvaClassificacaoPatrimonial } from './prova-classificacao-patrimonial.js'
import { listarContasDosDocumentosBtg } from '../persistence/repositorio-conta-documento-btg.js'
import { listarCompetenciasDeclaradas } from '../persistence/repositorio-competencia.js'
import {
  calcularReferenciaPatrimonio,
  calcularResumoFonte,
  origemDeOrigemTipo,
  origemTipoSemDataDeReferencia,
  type OrigemPatrimonial,
  type PosicaoParaResumo,
  type ResumoFonte
} from '../domain/resumo-carteira.js'
import type {
  AtivoResumoCarteiraIpc,
  CategoriaResumoCarteiraIpc,
  FonteResumoCarteiraIpc,
  PatrimonioTotalConsolidadoIpc,
  PeriodoIpc,
  ReferenciaPatrimonioIpc,
  ResumoCarteiraMensalIpc,
  VisaoPatrimonialIpc
} from './ipc-contract.js'

/**
 * Resumo da Carteira mensal (Fase 5
 * ponto 1; — confirmação
 * explícita do usuário: "a planilha Ativos é um consolidado"). Cada fonte
 * (BTG, XP, Ativos) continua agregada ISOLADAMENTE em `fontes` — nunca
 * somada às demais nesse nível. `patrimonioTotal` é a exceção deliberada e
 * estreita: quando "Ativos" tem cobertura sem ambiguidade temporal
 * (`ambiguidadeTemporal: false` — nunca mais de um documento sem data-base
 * coexistindo), seu total JÁ É o consolidado do usuário (evidência real
 * 100% dos códigos de BTG Ações encontrados dentro de "Ativos") — BTG
 * Ações nunca é somado de novo. BTG Renda Fixa/Fundos e XP não têm
 * correspondência de valor comprovada com "Ativos" (evidência insuficiente
 * para afirmar duplicação OU adição legítima) — nunca entram no total,
 * continuam visíveis em `fontes` sem serem escondidos.
 */

function paraPeriodoIpc(p: { ano: number; mes: number }): PeriodoIpc {
  return { ano: p.ano, mes: p.mes }
}

/**
 * Ainda sem NENHUM período resolvido — nem por evidência interna (nunca é
 * o caso para `origemTipoSemDataDeReferencia`), nem por competência
 * DECLARADA. Só essas posições continuam no
 * comportamento "sempre presente, independente do mês pedido"; assim que
 * uma competência é declarada, `periodoAno`/`periodoMes` deixam de ser
 * `null` e a posição passa a se comportar como qualquer posição datada —
 * filtrada pelo período pedido, nunca mais acumulada em todo mês.
 */
export function aindaSemPeriodoResolvido(p: PosicaoConfirmada): boolean {
  return origemTipoSemDataDeReferencia(p.origemTipo) && p.periodoAno === null
}

function paraPosicaoParaResumo(p: PosicaoConfirmada, contasBtg: ReadonlyMap<string, string>): PosicaoParaResumo {
  return {
    contaId: contasBtg.get(p.documentoFisicoId) ?? null,
    identidadeAtivo: identidadeAtivoBtg(p),
    dataBase: p.dataPosicao,
    id: p.id,
    ativo: p.ativo,
    codigoAtivo: p.codigoAtivo,
    categoria: p.categoria,
    subcategoria: p.subcategoria,
    saldoBrutoTexto: p.saldoBruto,
    semDataDeReferencia: aindaSemPeriodoResolvido(p),
    documentoFisicoId: p.documentoFisicoId,
    titular: p.titular
  }
}

function paraResumoFonteIpc(resumo: ResumoFonte): FonteResumoCarteiraIpc {
  const composicaoPorCategoria: CategoriaResumoCarteiraIpc[] = resumo.composicaoPorCategoria.map((c) => ({
    categoria: c.categoria,
    subcategoria: c.subcategoria,
    valor: formatarDinheiro({ centavos: c.centavos }),
    quantidade: c.quantidade,
    percentualDentroDaFonte: c.percentualDentroDaFonte
  }))
  const composicaoPorAtivo: AtivoResumoCarteiraIpc[] = resumo.composicaoPorAtivo.map((a) => ({
    id: a.id,
    ativo: a.ativo,
    codigoAtivo: a.codigoAtivo,
    categoria: a.categoria,
    subcategoria: a.subcategoria,
    valor: formatarDinheiro({ centavos: a.centavos }),
    percentualDentroDaFonte: a.percentualDentroDaFonte
  }))
  return {
    origem: resumo.origem,
    temCobertura: resumo.temCobertura,
    totalDentroDaFonte: resumo.totalCentavos === null ? null : formatarDinheiro({ centavos: resumo.totalCentavos }),
    quantidadePosicoes: resumo.quantidadePosicoes,
    quantidadeSemClassificacao: resumo.quantidadeSemClassificacao,
    ambiguidadeTemporal: resumo.ambiguidadeTemporal,
    sobreposicaoDocumental: resumo.sobreposicaoDocumental,
    snapshotsRepetidos: resumo.snapshotsRepetidos,
    composicaoPorCategoria,
    composicaoPorAtivo
  }
}

/**
 * `patrimonioTotal` NUNCA existe numa visão por titular — "Ativos" (a única
 * fonte com cobertura suficiente para um consolidado) nunca tem
 * titularidade comprovada em conteúdo, então
 * não há base legítima para um total individual, mesmo que a fonte tenha
 * cobertura na visão Consolidado. Isso é uma limitação ESTRUTURAL da
 * evidência disponível, não uma checagem de cobertura do período.
 */
function paraPatrimonioTotalIpc(visao: VisaoPatrimonialIpc, fonteAtivos: FonteResumoCarteiraIpc | undefined, referencia: ReferenciaPatrimonioIpc): PatrimonioTotalConsolidadoIpc {
  if (visao.tipo === 'titular') {
    // Só há total individual quando o próprio titular tem uma fonte Ativos (vínculo humano declarado) sem ambiguidade nem repetição.
    if (!fonteAtivos || !fonteAtivos.temCobertura) return { disponivel: false, motivo: 'sem_titularidade_comprovada_nesta_visao' }
    if (fonteAtivos.ambiguidadeTemporal) return { disponivel: false, motivo: 'multiplos_snapshots_ativos_sem_data' }
    if (fonteAtivos.snapshotsRepetidos) return { disponivel: false, motivo: 'snapshots_ativos_repetidos' }
    return { disponivel: true, total: fonteAtivos.totalDentroDaFonte!, baseadoEm: 'Ativos', competenciaMensal: false, titularidadeDeclarada: true, referencia }
  }
  if (!fonteAtivos || !fonteAtivos.temCobertura) return { disponivel: false, motivo: 'consolidacao_pendente' }
  if (fonteAtivos.ambiguidadeTemporal) return { disponivel: false, motivo: 'multiplos_snapshots_ativos_sem_data' }
  if (fonteAtivos.snapshotsRepetidos) return { disponivel: false, motivo: 'snapshots_ativos_repetidos' }
  return { disponivel: true, total: fonteAtivos.totalDentroDaFonte!, baseadoEm: 'Ativos', competenciaMensal: false, referencia }
}

const ORIGENS_CONHECIDAS: readonly OrigemPatrimonial[] = ['BTG', 'XP', 'Ativos']
const VISAO_CONSOLIDADO: VisaoPatrimonialIpc = { tipo: 'consolidado' }

/**
 * `visao` (decisão explícita do usuário
 * "[ Consolidado | titular A | titular B]"). Omitida = Consolidado, comportamento
 * idêntico a antes desta correção. Numa visão por titular, filtra ANTES de
 * agregar por fonte: só posições cujo `titular` (evidência do PRÓPRIO
 * documento — hoje só XP) bate exatamente com `visao.nome` — nunca
 * substring/normalização/fuzzy. BTG/Ativos nunca têm `titular` preenchido,
 * então NUNCA aparecem em nenhuma visão individual — não por serem
 * excluídos explicitamente aqui, mas porque não sobrevivem ao filtro
 * (`titular === null` nunca bate com `visao.nome`), mesmo consequência que
 * `excluirBtgAcoesQuandoAtivosPresente` busca por outro caminho na tela
 * antiga de Patrimônio.
 */
export async function obterResumoCarteiraMensal(db: Kysely<Database>, periodo: PeriodoIpc, visao: VisaoPatrimonialIpc = VISAO_CONSOLIDADO): Promise<ResumoCarteiraMensalIpc> {
  const [posicoesComPeriodo, posicoesTodas] = await Promise.all([listarPosicoesConfirmadas(db, periodo), listarPosicoesConfirmadas(db)])
  // `posicoesComPeriodo` é sempre subconjunto de `posicoesTodas`.
  const semDataDeReferencia = posicoesTodas.filter(aindaSemPeriodoResolvido)
  const comDataDeReferenciaNoPeriodo = posicoesComPeriodo.filter((p) => !aindaSemPeriodoResolvido(p))

  const relevantesPorPeriodo = [...semDataDeReferencia, ...comDataDeReferenciaNoPeriodo]
  const relevantes = visao.tipo === 'consolidado' ? relevantesPorPeriodo : relevantesPorPeriodo.filter((p) => p.titular === visao.nome)

  // Conta de cada documento BTG (quando o próprio documento a provou) — só para a regra de sobreposição compartilhada com a Evolução.
  const contasBtg = await listarContasDosDocumentosBtg(
    db,
    relevantes.filter((p) => origemDeOrigemTipo(p.origemTipo) === 'BTG').map((p) => p.documentoFisicoId)
  )
  const porOrigem = new Map<OrigemPatrimonial, PosicaoParaResumo[]>()
  for (const p of relevantes) {
    const origem = origemDeOrigemTipo(p.origemTipo)
    if (origem === null) continue
    if (!porOrigem.has(origem)) porOrigem.set(origem, [])
    porOrigem.get(origem)!.push(paraPosicaoParaResumo(p, contasBtg))
  }

  const fontes: FonteResumoCarteiraIpc[] = ORIGENS_CONHECIDAS.map((origem) =>
    paraResumoFonteIpc(calcularResumoFonte(origem, porOrigem.get(origem) ?? []))
  )

  // Cobertura BTG: documentos cuja data final do Sumário cai no mês pedido; sem nenhum no mês, todos (nunca esconde a lacuna). Só na visão consolidada
  // o BTG não tem titularidade comprovada por conteúdo (sem presumir titular por documento).
  let coberturaBtg: ResumoCarteiraMensalIpc['coberturaBtg']
  let provaClassificacao: ResumoCarteiraMensalIpc['provaClassificacao']
  if (visao.tipo === 'consolidado') {
    provaClassificacao = await obterProvaClassificacaoPatrimonial(db)
    const todas = await obterCoberturaBtg(db)
    const prefixo = `${periodo.ano}-${String(periodo.mes).padStart(2, '0')}`
    const doMes = todas.filter((c) => c.dataFim.startsWith(prefixo))
    coberturaBtg = doMes.length > 0 ? doMes : todas
  }

  // Referência temporal das posições Ativos que compõem o total (leitura da competência e de sua origem; nenhum valor muda)
  const ativosIncluidos = relevantes.filter((p) => origemDeOrigemTipo(p.origemTipo) === 'Ativos')
  const origemDoMes = new Map((await listarCompetenciasDeclaradas(db)).map((c) => [c.documentoFisicoId, c.origem] as const))
  const referencia: ReferenciaPatrimonioIpc = calcularReferenciaPatrimonio(
    ativosIncluidos.map((p) => ({ documentoFisicoId: p.documentoFisicoId, titular: p.titular, periodoAno: p.periodoAno, periodoMes: p.periodoMes, semDataDeReferencia: aindaSemPeriodoResolvido(p) })),
    periodo,
    origemDoMes
  )
  return {
    periodo,
    visao,
    fontes,
    patrimonioTotal: paraPatrimonioTotalIpc(visao, fontes.find((f) => f.origem === 'Ativos'), referencia),
    ...(coberturaBtg && coberturaBtg.length > 0 ? { coberturaBtg } : {}),
    ...(provaClassificacao && provaClassificacao.totalPosicoes > 0 ? { provaClassificacao } : {})
  }
}

/** Meses navegáveis pelo seletor (Fase 5) — só os que têm ao menos uma posição com data-base real por posição (XP/BTG Fundos). Nunca fabrica mês sem evidência. */
export async function listarMesesPatrimonioDisponiveis(db: Kysely<Database>): Promise<PeriodoIpc[]> {
  const periodos = await listarPeriodosComPosicoesDatadas(db)
  return periodos.map(paraPeriodoIpc)
}

/** Titulares com evidência real de titularidade (hoje só XP, `titularObservado`) — nunca hardcoded, mesma derivação dinâmica já usada em `Patrimonio.tsx`. Base das opções da visão individual do seletor. */
export async function listarTitularesDisponiveis(db: Kysely<Database>): Promise<string[]> {
  const posicoes = await listarPosicoesConfirmadas(db)
  return [...new Set(posicoes.map((p) => p.titular).filter((t): t is string => t !== null))].sort()
}
