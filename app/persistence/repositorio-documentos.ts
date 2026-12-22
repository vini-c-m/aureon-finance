import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { determinarPeriodo, type Periodo } from '../domain/periodo.js'
import { lerPayloadEntidadeValidado } from './validadores-entidade.js'
import { extrairDataTransacao } from './repositorio-consulta.js'
import { obterClassificacoes } from './repositorio-classificacao.js'

/**
 * Histórico de documentos + resumo pós-upload (V1 UX premium). Read-only,
 * agregado por `documento_fisico` — nunca por processamento isolado, para
 * que um documento com múltiplas capacidades (BTG posição+receita) vire um
 * único card, e nunca "1 documento = 1 mês": o range de período é o
 * mín/máx observado entre as entidades já confirmadas desse documento,
 * pulando qualquer uma sem evidência de data (nunca preenchida por
 * aproximação).
 */

export interface RangePeriodo {
  inicio: Periodo
  fim: Periodo
}

export interface ResumoDocumento {
  documentoFisicoId: string
  nomeArquivoOriginal: string | null
  formato: string
  criadoEm: string
  quantidadeMovimentacoes: number
  quantidadePosicoes: number
  quantidadeReceitas: number
  /** Só entre as Transacao deste documento — mesma regra de `apresentacaoAusente`: Categoria OU Tipo Econômico presentes. */
  movimentacoesComFinalidade: number
  movimentacoesSemFinalidade: number
  /** `null` quando NENHUMA entidade confirmada deste documento tem período derivável (ex.: só posições BTG). */
  periodo: RangePeriodo | null
}

interface LinhaDocumentoBase {
  documentoFisicoId: string
  nomeArquivoOriginal: string | null
  criadoEm: string
  formato: string
}

interface LinhaEntidadeDoDocumento {
  id: number
  tipo: string
  origemTipo: string
  payloadJson: string
  documentoFisicoId: string
}

async function buscarDocumentosBase(
  db: Kysely<Database>,
  documentoFisicoIds?: readonly string[]
): Promise<LinhaDocumentoBase[]> {
  let query = db
    .selectFrom('documento_fisico as df')
    .innerJoin('documento_processamento as dp', 'dp.documento_fisico_id', 'df.id')
    .where('dp.excluido_em', 'is', null)
    .where('dp.formato', '<>', 'manual') // A movimentação manual não é um documento do usuário — não aparece na lista de documentos
    .select(['df.id as documentoFisicoId', 'df.nome_arquivo_original as nomeArquivoOriginal', 'df.criado_em as criadoEm', 'dp.formato as formato'])
  if (documentoFisicoIds && documentoFisicoIds.length > 0) {
    query = query.where('df.id', 'in', documentoFisicoIds as string[])
  }
  const linhas = await query.execute()

  // Um documento_fisico pode ter mais de uma linha documento_processamento (ex.: BTG
  // posição+receita, mesmo formato) — mantém só uma linha-base por documento.
  const porDocumento = new Map<string, LinhaDocumentoBase>()
  for (const linha of linhas) {
    if (!porDocumento.has(linha.documentoFisicoId)) porDocumento.set(linha.documentoFisicoId, linha)
  }
  return [...porDocumento.values()]
}

async function buscarEntidadesDosDocumentos(
  db: Kysely<Database>,
  documentoFisicoIds?: readonly string[]
): Promise<LinhaEntidadeDoDocumento[]> {
  let query = db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select([
      'ed.id',
      'ed.tipo',
      'ed.payload_json as payloadJson',
      'ip.tipo as origemTipo',
      'dp.documento_fisico_id as documentoFisicoId'
    ])
  if (documentoFisicoIds && documentoFisicoIds.length > 0) {
    query = query.where('dp.documento_fisico_id', 'in', documentoFisicoIds as string[])
  }
  return query.execute()
}

/**
 * Período de uma linha de entidade confirmada — `null` quando o formato/tipo
 * não tem evidência de data COMPATÍVEL com navegação mensal (BTG Posição,
 * Itaú Fatura sem ano, receita BTG).
 *
 * Correção pós-demo (auditoria real): `receita-investimento` (BTG) vem
 * exclusivamente da aba "Valores em Trânsito" do extrato — proventos JÁ
 * ANUNCIADOS pela empresa mas AINDA NÃO liquidados na conta na data de
 * referência do documento (por isso "em trânsito"). A `dataLiquidacao` ali é
 * sempre uma liquidação agendada/futura em relação ao documento, nunca um
 * evento observado no mês — comprovado com o corpus real (BTG Mar-2026: JCP
 * de WEG/CEMIG com `dataLiquidacao` em 2027 e 2028). Usar essa data no range
 * de período faz a Home "pular" anos à frente, como se essas movimentações
 * já tivessem ocorrido. A data continua exibida normalmente na lista de
 * Receitas — só nunca alimenta o período de navegação mensal.
 */
function periodoDaEntidade(linha: LinhaEntidadeDoDocumento): Periodo | null {
  const payload = lerPayloadEntidadeValidado<Record<string, unknown>>(linha.payloadJson, linha.origemTipo)

  if (linha.tipo === 'transacao') {
    if (linha.origemTipo === 'lancamento-fatura-itau') return null // data sem ano — nunca inventado
    return determinarPeriodo(extrairDataTransacao(linha.origemTipo, payload))
  }
  return null // receita-investimento (liquidação futura/"em trânsito") e posicao-observada: sem data compatível com período mensal
}

function combinarRange(atual: RangePeriodo | null, periodo: Periodo | null): RangePeriodo | null {
  if (periodo === null) return atual
  const chave = (p: Periodo) => p.ano * 12 + p.mes
  if (atual === null) return { inicio: periodo, fim: periodo }
  const inicio = chave(periodo) < chave(atual.inicio) ? periodo : atual.inicio
  const fim = chave(periodo) > chave(atual.fim) ? periodo : atual.fim
  return { inicio, fim }
}

function temFinalidade(linha: LinhaEntidadeDoDocumento, categoriasPorEntidade: Map<number, { categoria: string | null; tipoEconomico: string | null }>): boolean {
  const classificacao = categoriasPorEntidade.get(linha.id)
  if (!classificacao) return false
  return classificacao.categoria !== null || classificacao.tipoEconomico !== null
}

/**
 * Resumo agregado por documento físico. Sem `documentoFisicoIds`, devolve
 * todos os documentos já processados com sucesso (histórico completo).
 * Com `documentoFisicoIds`, escopo a um subconjunto (uso: enriquecer o
 * resultado do upload que acabou de acontecer, sem reprocessar nada — só
 * relê o que a promoção automática já confirmou).
 */
export async function listarResumosDocumentos(
  db: Kysely<Database>,
  documentoFisicoIds?: readonly string[]
): Promise<ResumoDocumento[]> {
  const [base, entidades] = await Promise.all([
    buscarDocumentosBase(db, documentoFisicoIds),
    buscarEntidadesDosDocumentos(db, documentoFisicoIds)
  ])
  if (base.length === 0) return []

  const entidadeIds = entidades.map((e) => e.id)
  const classificacoes = await obterClassificacoes(db, entidadeIds)

  const porDocumento = new Map<
    string,
    {
      quantidadeMovimentacoes: number
      quantidadePosicoes: number
      quantidadeReceitas: number
      movimentacoesComFinalidade: number
      movimentacoesSemFinalidade: number
      periodo: RangePeriodo | null
    }
  >()

  for (const linha of entidades) {
    const acumulado = porDocumento.get(linha.documentoFisicoId) ?? {
      quantidadeMovimentacoes: 0,
      quantidadePosicoes: 0,
      quantidadeReceitas: 0,
      movimentacoesComFinalidade: 0,
      movimentacoesSemFinalidade: 0,
      periodo: null as RangePeriodo | null
    }

    if (linha.tipo === 'transacao') {
      acumulado.quantidadeMovimentacoes += 1
      if (temFinalidade(linha, classificacoes)) acumulado.movimentacoesComFinalidade += 1
      else acumulado.movimentacoesSemFinalidade += 1
    } else if (linha.tipo === 'posicao-observada') {
      acumulado.quantidadePosicoes += 1
    } else if (linha.tipo === 'receita-investimento') {
      acumulado.quantidadeReceitas += 1
    }

    acumulado.periodo = combinarRange(acumulado.periodo, periodoDaEntidade(linha))
    porDocumento.set(linha.documentoFisicoId, acumulado)
  }

  return base.map((doc) => {
    const agregado = porDocumento.get(doc.documentoFisicoId) ?? {
      quantidadeMovimentacoes: 0,
      quantidadePosicoes: 0,
      quantidadeReceitas: 0,
      movimentacoesComFinalidade: 0,
      movimentacoesSemFinalidade: 0,
      periodo: null
    }
    return {
      documentoFisicoId: doc.documentoFisicoId,
      nomeArquivoOriginal: doc.nomeArquivoOriginal,
      formato: doc.formato,
      criadoEm: doc.criadoEm,
      ...agregado
    }
  })
}

/**
 * Faturas Santander guardadas cujo total NÃO foi conferido com o resumo impresso (`reconciliacaoLancamentos` ≠ 'exata'): os lançamentos ficam como
 * evidência e nenhuma proposta é criada, então nada entra nos totais. Lido do registro extraído persistido (sobrevive ao reinício); nunca recalculado.
 */
export type MotivoForaDosTotais = 'nao-confere-com-resumo' | 'resumo-nao-lido' | 'possivel-reapresentacao'

export async function listarFaturasForaDosTotais(db: Kysely<Database>, documentoFisicoIds?: readonly string[]): Promise<Map<string, MotivoForaDosTotais>> {
  let query = db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['dp.documento_fisico_id as documentoFisicoId', 're.payload_json as payload', 're.provenancia_json as proveniencia'])
    .where('re.tipo', '=', 'santander-fatura-documento')
  if (documentoFisicoIds && documentoFisicoIds.length > 0) query = query.where('dp.documento_fisico_id', 'in', documentoFisicoIds as string[])
  const resultado = new Map<string, MotivoForaDosTotais>()
  for (const linha of await query.execute()) {
    // Fatura que parece reapresentação de uma já incorporada por revisão humana, sem prova suficiente: guardada, nenhum fato novo (marca na proveniência).
    if (linha.proveniencia.includes('"retencaoReapresentacao"')) {
      resultado.set(linha.documentoFisicoId, 'possivel-reapresentacao')
      continue
    }
    let reconciliacao: unknown
    try {
      reconciliacao = (JSON.parse(linha.payload) as { reconciliacaoLancamentos?: unknown }).reconciliacaoLancamentos
    } catch {
      continue
    }
    if (reconciliacao === 'divergente') resultado.set(linha.documentoFisicoId, 'nao-confere-com-resumo')
    else if (reconciliacao === 'indisponivel') resultado.set(linha.documentoFisicoId, 'resumo-nao-lido')
  }
  // Fatura com ALGUM lançamento já nos totais não está "fora dos totais": a diferença com o resumo impresso é só informativa e as linhas incertas
  // aparecem à parte. Só permanece aqui o documento sem nenhum lançamento incorporado (ou guardado por parecer reapresentação).
  const comLancamentos = resultado.size === 0 ? [] : await db
    .selectFrom('item_proposto as ip')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .where('ip.tipo', '=', 'lancamento-fatura-santander')
    .where('dp.documento_fisico_id', 'in', [...resultado.keys()])
    .select('dp.documento_fisico_id as id')
    .distinct()
    .execute()
  for (const c of comLancamentos) if (resultado.get(c.id) !== 'possivel-reapresentacao') resultado.delete(c.id)
  // Fatura cuja revisão humana foi incorporada (conferência exata com o resumo impresso comprovada pelas decisões) deixa de estar fora dos totais.
  if (resultado.size > 0) {
    const incorporadas = await db.selectFrom('santander_revisao_promocao').select('documento_fisico_id').where('documento_fisico_id', 'in', [...resultado.keys()]).execute()
    for (const i of incorporadas) resultado.delete(i.documento_fisico_id)
  }
  return resultado
}
