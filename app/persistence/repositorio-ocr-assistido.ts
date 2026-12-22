import type { Kysely, Transaction } from 'kysely'
import type { Database } from './schema.js'
import type { LinhaOcrItau, ResultadoOcrItau, SugestaoLinhaOcrItau } from '../ingestion/itau-ocr/contrato.js'
import { VERSAO_PROCESSAMENTO_OCR_ITAU } from '../ingestion/itau-ocr/contrato.js'

type Db = Kysely<Database> | Transaction<Database>

export interface CamposHumanosOcr {
  data: string
  descricao: string
  parcela: { parcelaAtual: number; totalParcelas: number; textoOriginal: string } | null
  valorReais: number
  sinal: 'positivo' | 'negativo'
}

export interface DocumentoOcrResumo {
  documentoFisicoId: string
  estado: string
  reconciliacao: string
  paginas: number
  linhasDocumentais: number
  lancamentosAtuais: number
  classificacoes: { A: number; B: number; C: number }
  pendentes: number
  confirmadas: number
  rejeitadas: number
  promovidas: number
  reaproveitado: boolean
}

export interface LinhaRevisaoOcr {
  id: number
  ordem: number
  pagina: number
  secao: string
  bbox: unknown
  classificacao: 'A' | 'B' | 'C'
  motivoRetencao: string | null
  sugestao: SugestaoLinhaOcrItau
  evidencias: unknown
  recorteDataUrl: string
  decisao: null | { tipo: 'confirmada' | 'rejeitada'; camposHumanos: CamposHumanosOcr | null; versao: number }
  promovida: boolean
}

function parseJson<T>(valor: string): T {
  return JSON.parse(valor) as T
}

async function contarEstado(db: Db, documentoFisicoId: string) {
  const linhas = await db
    .selectFrom('ocr_linha')
    .leftJoin('ocr_decisao', 'ocr_decisao.linha_id', 'ocr_linha.id')
    .leftJoin('ocr_promocao', 'ocr_promocao.linha_id', 'ocr_linha.id')
    .select(['ocr_linha.secao', 'ocr_decisao.tipo', 'ocr_promocao.linha_id as promovida', 'ocr_decisao.campos_humanos_json'])
    .where('ocr_linha.documento_fisico_id', '=', documentoFisicoId)
    .execute()
  const atuais = linhas.filter((l) => l.secao === 'lancamentos-atuais')
  const confirmadas = atuais.filter((l) => l.tipo === 'confirmada').length
  const rejeitadas = atuais.filter((l) => l.tipo === 'rejeitada').length
  const promovidas = atuais.filter((l) => l.promovida !== null).length
  const pendentes = atuais.length - confirmadas - rejeitadas
  return { atuais, confirmadas, rejeitadas, promovidas, pendentes }
}

async function recalcularEstadoDocumento(db: Db, documentoFisicoId: string): Promise<void> {
  const documento = await db.selectFrom('ocr_documento').select(['total_impresso_centavos']).where('documento_fisico_id', '=', documentoFisicoId).executeTakeFirstOrThrow()
  const estado = await contarEstado(db, documentoFisicoId)
  let reconciliacao: 'pendente' | 'comprovada' | 'divergente' | 'indisponivel' = estado.pendentes > 0 ? 'pendente' : documento.total_impresso_centavos === null ? 'indisponivel' : 'divergente'
  if (estado.pendentes === 0 && estado.rejeitadas === 0 && documento.total_impresso_centavos !== null) {
    const soma = estado.atuais.reduce((total, linha) => {
      if (linha.tipo !== 'confirmada' || !linha.campos_humanos_json) return total
      return total + Math.round(parseJson<CamposHumanosOcr>(linha.campos_humanos_json).valorReais * 100)
    }, 0)
    reconciliacao = soma === documento.total_impresso_centavos ? 'comprovada' : 'divergente'
  }
  let novoEstado: string
  if (estado.confirmadas + estado.rejeitadas === 0) novoEstado = 'aguardando-revisao'
  else if (estado.pendentes > 0) novoEstado = estado.promovidas > 0 ? 'promovido-parcialmente' : 'parcialmente-revisado'
  else if (estado.rejeitadas > 0) novoEstado = estado.promovidas > 0 ? 'promovido-parcialmente' : 'revisado'
  else novoEstado = reconciliacao === 'comprovada' ? 'completo-reconciliado' : 'completo-divergente'
  await db.updateTable('ocr_documento').set({ estado: novoEstado, reconciliacao, atualizado_em: new Date().toISOString() }).where('documento_fisico_id', '=', documentoFisicoId).execute()
}

/** Marca da decisão tomada pelo próprio Aureon para linha de classe A (rastreável no histórico). */
export const PREFIXO_DECISAO_AUTOMATICA = 'auto-classe-a:'

/** Campos completos da sugestão (a linha de classe A traz data, descrição, valor e sinal); `null` se faltar algum — nunca preenchido por palpite. */
function camposDaSugestaoClasseA(sugestao: SugestaoLinhaOcrItau): CamposHumanosOcr | null {
  if (sugestao.data === null || sugestao.descricao === null || sugestao.valorReais === null || sugestao.sinal === null) return null
  return { data: sugestao.data, descricao: sugestao.descricao, parcela: sugestao.parcela, valorReais: sugestao.valorReais, sinal: sugestao.sinal }
}

export async function persistirResultadoOcr(
  db: Kysely<Database>,
  resultado: ResultadoOcrItau,
  nomeArquivoOriginal?: string
): Promise<DocumentoOcrResumo> {
  const existente = await db.selectFrom('ocr_documento').select('processamento_versao').where('documento_fisico_id', '=', resultado.documentoFisicoId).executeTakeFirst()
  if (existente?.processamento_versao === VERSAO_PROCESSAMENTO_OCR_ITAU) {
    return obterResumoOcr(db, resultado.documentoFisicoId, true)
  }
  const agora = new Date().toISOString()
  await db.transaction().execute(async (trx) => {
    await trx.insertInto('documento_fisico').values({ id: resultado.documentoFisicoId, criado_em: agora, nome_arquivo_original: nomeArquivoOriginal ?? null }).onConflict((oc) => oc.column('id').doNothing()).execute()
    await trx.insertInto('ocr_documento').values({
      documento_fisico_id: resultado.documentoFisicoId,
      processamento_versao: VERSAO_PROCESSAMENTO_OCR_ITAU,
      paginas: resultado.paginas,
      linhas_documentais: resultado.linhasDocumentais,
      lancamentos_atuais: resultado.lancamentosAtuais,
      classificacao_a: resultado.classificacoes.A,
      classificacao_b: resultado.classificacoes.B,
      classificacao_c: resultado.classificacoes.C,
      vencimento: resultado.vencimento,
      total_impresso_centavos: resultado.totalImpressoCentavos,
      estado: 'aguardando-revisao',
      reconciliacao: resultado.totalImpressoCentavos === null ? 'indisponivel' : 'pendente',
      erro_codigo: null,
      criado_em: agora,
      atualizado_em: agora
    }).onConflict((oc) => oc.column('documento_fisico_id').doUpdateSet({
      processamento_versao: VERSAO_PROCESSAMENTO_OCR_ITAU,
      paginas: resultado.paginas,
      linhas_documentais: resultado.linhasDocumentais,
      lancamentos_atuais: resultado.lancamentosAtuais,
      classificacao_a: resultado.classificacoes.A,
      classificacao_b: resultado.classificacoes.B,
      classificacao_c: resultado.classificacoes.C,
      vencimento: resultado.vencimento,
      total_impresso_centavos: resultado.totalImpressoCentavos,
      erro_codigo: null,
      atualizado_em: agora
    })).execute()
    for (let ordem = 0; ordem < resultado.linhas.length; ordem++) {
      const linha = resultado.linhas[ordem]!
      await trx.insertInto('ocr_linha').values({
        documento_fisico_id: resultado.documentoFisicoId,
        chave: linha.chave,
        ordem,
        pagina: linha.pagina,
        secao: linha.secao,
        bbox_json: JSON.stringify(linha.bbox),
        sugestao_json: JSON.stringify(linha.sugestao),
        evidencias_json: JSON.stringify(linha.evidencias),
        classificacao: linha.classificacao,
        motivo_retencao: linha.motivoRetencao,
        recorte_png: linha.recortePng,
        criado_em: agora
      }).onConflict((oc) => oc.columns(['documento_fisico_id', 'chave']).doUpdateSet({
        pagina: linha.pagina,
        secao: linha.secao,
        bbox_json: JSON.stringify(linha.bbox),
        sugestao_json: JSON.stringify(linha.sugestao),
        evidencias_json: JSON.stringify(linha.evidencias),
        classificacao: linha.classificacao,
        motivo_retencao: linha.motivoRetencao,
        recorte_png: linha.recortePng
      })).execute()
    }
    // A linha de classe A (duas leituras concordantes, alta confiança, valor sem vírgula reconstruída nem divergência) entra
    // sozinha, com decisão rastreável (chave `auto-classe-a:`). B e C continuam esperando a pessoa; a soma × total impresso é só informativa.
    for (const linha of resultado.linhas) {
      if (linha.classificacao !== 'A' || linha.secao !== 'lancamentos-atuais') continue
      const campos = camposDaSugestaoClasseA(linha.sugestao)
      if (campos === null) continue
      const gravada = await trx.selectFrom('ocr_linha').select(['id', 'ordem', 'pagina', 'bbox_json']).where('documento_fisico_id', '=', resultado.documentoFisicoId).where('chave', '=', linha.chave).executeTakeFirst()
      if (!gravada) continue
      const jaDecidida = await trx.selectFrom('ocr_decisao').select('linha_id').where('linha_id', '=', gravada.id).executeTakeFirst()
      const jaPromovida = await trx.selectFrom('ocr_promocao').select('linha_id').where('linha_id', '=', gravada.id).executeTakeFirst()
      if (jaDecidida || jaPromovida) continue
      try {
        validarCampos(campos)
      } catch {
        continue // sugestão que não passa a validação nunca entra sozinha: fica para a pessoa
      }
      await gravarDecisaoOcr(trx, { id: gravada.id, documento_fisico_id: resultado.documentoFisicoId, ordem: gravada.ordem, pagina: gravada.pagina, bbox_json: gravada.bbox_json, vencimento: resultado.vencimento }, 'confirmada', campos, `${PREFIXO_DECISAO_AUTOMATICA}${gravada.id}`, undefined, agora)
    }
    await recalcularEstadoDocumento(trx, resultado.documentoFisicoId)
  })
  return obterResumoOcr(db, resultado.documentoFisicoId, false)
}

export async function obterResumoOcr(db: Kysely<Database>, documentoFisicoId: string, reaproveitado = false): Promise<DocumentoOcrResumo> {
  const documento = await db.selectFrom('ocr_documento').selectAll().where('documento_fisico_id', '=', documentoFisicoId).executeTakeFirstOrThrow()
  const estado = await contarEstado(db, documentoFisicoId)
  return {
    documentoFisicoId,
    estado: documento.estado,
    reconciliacao: documento.reconciliacao,
    paginas: documento.paginas,
    linhasDocumentais: documento.linhas_documentais,
    lancamentosAtuais: documento.lancamentos_atuais,
    classificacoes: { A: documento.classificacao_a, B: documento.classificacao_b, C: documento.classificacao_c },
    pendentes: estado.pendentes,
    confirmadas: estado.confirmadas,
    rejeitadas: estado.rejeitadas,
    promovidas: estado.promovidas,
    reaproveitado
  }
}

export interface DocumentoOcrPendente {
  documentoFisicoId: string
  nomeArquivo: string | null
  resumo: DocumentoOcrResumo
}

/**
 * Revisões OCR que ainda exigem ação do usuário: documento com pelo menos uma linha de lançamento atual SEM decisão (`pendentes > 0`).
 * Lê só o que já está persistido — nunca reprocessa o documento nem cria revisão. Documento totalmente decidido (mesmo com rejeições ou
 * com divergência de total) NÃO é pendência: não há mais nada para o usuário decidir ali.
 */
export async function listarRevisoesOcrPendentes(db: Kysely<Database>): Promise<DocumentoOcrPendente[]> {
  const documentos = await db
    .selectFrom('ocr_documento as od')
    .innerJoin('documento_fisico as df', 'df.id', 'od.documento_fisico_id')
    .select(['od.documento_fisico_id as id', 'df.nome_arquivo_original as nome'])
    .orderBy('od.criado_em')
    .orderBy('od.documento_fisico_id')
    .execute()
  const pendentes: DocumentoOcrPendente[] = []
  for (const d of documentos) {
    const resumo = await obterResumoOcr(db, d.id, true)
    if (resumo.pendentes > 0) pendentes.push({ documentoFisicoId: d.id, nomeArquivo: d.nome, resumo })
  }
  return pendentes
}

export async function buscarResumoOcr(db: Kysely<Database>, documentoFisicoId: string): Promise<DocumentoOcrResumo | null> {
  const existe = await db.selectFrom('ocr_documento').select('documento_fisico_id').where('documento_fisico_id', '=', documentoFisicoId).executeTakeFirst()
  return existe ? obterResumoOcr(db, documentoFisicoId, true) : null
}

export async function listarLinhasRevisaoOcr(db: Kysely<Database>, documentoFisicoId: string): Promise<{ resumo: DocumentoOcrResumo; linhas: LinhaRevisaoOcr[] }> {
  const [resumo, linhas] = await Promise.all([
    obterResumoOcr(db, documentoFisicoId),
    db.selectFrom('ocr_linha')
      .leftJoin('ocr_decisao', 'ocr_decisao.linha_id', 'ocr_linha.id')
      .leftJoin('ocr_promocao', 'ocr_promocao.linha_id', 'ocr_linha.id')
      .select([
        'ocr_linha.id', 'ocr_linha.ordem', 'ocr_linha.pagina', 'ocr_linha.secao', 'ocr_linha.bbox_json', 'ocr_linha.classificacao',
        'ocr_linha.motivo_retencao', 'ocr_linha.sugestao_json', 'ocr_linha.evidencias_json', 'ocr_linha.recorte_png',
        'ocr_decisao.tipo', 'ocr_decisao.campos_humanos_json', 'ocr_decisao.versao', 'ocr_promocao.linha_id as promovida'
      ])
      .where('ocr_linha.documento_fisico_id', '=', documentoFisicoId)
      .orderBy('ocr_linha.ordem')
      .execute()
  ])
  return {
    resumo,
    linhas: linhas.map((linha) => ({
      id: linha.id,
      ordem: linha.ordem,
      pagina: linha.pagina,
      secao: linha.secao,
      bbox: parseJson(linha.bbox_json),
      classificacao: linha.classificacao as 'A' | 'B' | 'C',
      motivoRetencao: linha.motivo_retencao,
      sugestao: parseJson(linha.sugestao_json),
      evidencias: parseJson(linha.evidencias_json),
      recorteDataUrl: `data:image/png;base64,${Buffer.from(linha.recorte_png).toString('base64')}`,
      decisao: linha.tipo ? {
        tipo: linha.tipo as 'confirmada' | 'rejeitada',
        camposHumanos: linha.campos_humanos_json ? parseJson(linha.campos_humanos_json) : null,
        versao: linha.versao ?? 0
      } : null,
      promovida: linha.promovida !== null
    }))
  }
}

function validarCampos(campos: CamposHumanosOcr): void {
  if (!/^\d{2}\/\d{2}$/.test(campos.data)) throw new Error('data-invalida')
  const [dia, mes] = campos.data.split('/').map(Number)
  if (!dia || !mes || dia > 31 || mes > 12) throw new Error('data-invalida')
  if (campos.descricao.trim().length < 2 || campos.descricao.length > 240) throw new Error('descricao-invalida')
  if (!Number.isFinite(campos.valorReais) || Math.round(campos.valorReais * 100) === 0) throw new Error('valor-invalido')
  if ((campos.valorReais < 0 ? 'negativo' : 'positivo') !== campos.sinal) throw new Error('sinal-invalido')
  if (campos.parcela) {
    if (!Number.isInteger(campos.parcela.parcelaAtual) || !Number.isInteger(campos.parcela.totalParcelas) || campos.parcela.parcelaAtual < 1 || campos.parcela.totalParcelas < 2 || campos.parcela.parcelaAtual > campos.parcela.totalParcelas) throw new Error('parcela-invalida')
  }
}

export interface DecidirLinhaOcrInput {
  linhaId: number
  tipo: 'confirmada' | 'rejeitada'
  campos: CamposHumanosOcr | null
  versaoEsperada: number
  chaveSolicitacao: string
}

export function validarDecidirLinhaOcrInput(raw: unknown): DecidirLinhaOcrInput {
  if (typeof raw !== 'object' || raw === null) throw new Error('payload-invalido')
  const input = raw as Record<string, unknown>
  if (!Number.isInteger(input.linhaId) || (input.linhaId as number) < 1) throw new Error('linha-invalida')
  if (input.tipo !== 'confirmada' && input.tipo !== 'rejeitada') throw new Error('decisao-invalida')
  if (!Number.isInteger(input.versaoEsperada) || (input.versaoEsperada as number) < 0) throw new Error('versao-invalida')
  if (typeof input.chaveSolicitacao !== 'string' || input.chaveSolicitacao.length < 8 || input.chaveSolicitacao.length > 100) throw new Error('chave-invalida')
  if (input.tipo === 'rejeitada') {
    if (input.campos !== null) throw new Error('campos-inesperados')
    return input as unknown as DecidirLinhaOcrInput
  }
  if (typeof input.campos !== 'object' || input.campos === null) throw new Error('campos-ausentes')
  const campos = input.campos as Record<string, unknown>
  const parcela = campos.parcela
  if (typeof campos.data !== 'string' || typeof campos.descricao !== 'string' || typeof campos.valorReais !== 'number') throw new Error('campos-invalidos')
  if (campos.sinal !== 'positivo' && campos.sinal !== 'negativo') throw new Error('sinal-invalido')
  if (parcela !== null && (typeof parcela !== 'object' || parcela === null)) throw new Error('parcela-invalida')
  return input as unknown as DecidirLinhaOcrInput
}

interface LinhaParaDecisaoOcr {
  id: number
  documento_fisico_id: string
  ordem: number
  pagina: number
  bbox_json: string
  vencimento: string | null
}

/** Grava a decisão e, quando confirmada, promove a linha (registro, item e entidade) — tudo na transação recebida. Usada pela decisão humana e pela entrada automática da classe A. */
async function gravarDecisaoOcr(
  trx: Db,
  linha: LinhaParaDecisaoOcr,
  tipo: 'confirmada' | 'rejeitada',
  campos: CamposHumanosOcr | null,
  chaveSolicitacao: string,
  existente: { tipo: string; versao: number } | undefined,
  agora: string
): Promise<void> {
  const versaoNova = (existente?.versao ?? 0) + 1
  const camposJson = campos ? JSON.stringify(campos) : null
  if (existente) {
    await trx.updateTable('ocr_decisao').set({ tipo: tipo, campos_humanos_json: camposJson, chave_solicitacao: chaveSolicitacao, versao: versaoNova, atualizado_em: agora }).where('linha_id', '=', linha.id).execute()
  } else {
    await trx.insertInto('ocr_decisao').values({ linha_id: linha.id, tipo: tipo, campos_humanos_json: camposJson, chave_solicitacao: chaveSolicitacao, versao: versaoNova, criado_em: agora, atualizado_em: agora }).execute()
  }
  await trx.insertInto('ocr_decisao_historico').values({ linha_id: linha.id, tipo_anterior: existente?.tipo ?? null, tipo_novo: tipo, campos_humanos_json: camposJson, alterado_em: agora }).execute()

  if (tipo === 'confirmada' && campos) {
    await trx.insertInto('documento_processamento').values({ documento_fisico_id: linha.documento_fisico_id, formato: 'itau-fatura', capacidade: 'ocr-assistido', processamento_versao: VERSAO_PROCESSAMENTO_OCR_ITAU, criado_em: agora }).onConflict((oc) => oc.columns(['documento_fisico_id', 'formato', 'capacidade', 'processamento_versao']).doNothing()).execute()
    const processamento = await trx.selectFrom('documento_processamento').select('id').where('documento_fisico_id', '=', linha.documento_fisico_id).where('formato', '=', 'itau-fatura').where('capacidade', '=', 'ocr-assistido').where('processamento_versao', '=', VERSAO_PROCESSAMENTO_OCR_ITAU).executeTakeFirstOrThrow()
    const registroPayload = {
      portadorObservado: null,
      dataBruta: campos.data,
      estabelecimento: campos.descricao,
      linhaComplementar: null,
      valorReais: campos.valorReais,
      parcela: campos.parcela
    }
    const registro = await trx.insertInto('registro_extraido').values({
      processamento_id: processamento.id,
      tipo: 'itau-fatura-corrente',
      ordem: linha.ordem,
      provenancia_json: JSON.stringify({ pagina: linha.pagina, regiao: parseJson(linha.bbox_json), origem: 'ocr-assistido', linhaEvidenciaId: linha.id }),
      payload_json: JSON.stringify(registroPayload),
      criado_em: agora
    }).returning('id').executeTakeFirstOrThrow()
    const propostaPayload = { portadorObservado: null, data: campos.data, descricao: campos.descricao, valorReais: campos.valorReais, parcela: campos.parcela }
    const item = await trx.insertInto('item_proposto').values({ registro_extraido_id: registro.id, tipo: 'lancamento-fatura-itau', payload_json: JSON.stringify(propostaPayload), criado_em: agora }).returning('id').executeTakeFirstOrThrow()
    const periodo = linha.vencimento ? { ano: Number(linha.vencimento.slice(0, 4)), mes: Number(linha.vencimento.slice(5, 7)) } : null
    const entidade = await trx.insertInto('entidade_definitiva').values({
      item_proposto_id: item.id,
      tipo: 'transacao',
      valor_principal_centavos: Math.round(campos.valorReais * 100),
      payload_json: JSON.stringify({ portadorObservado: null, data: campos.data, descricao: campos.descricao, parcela: campos.parcela, origemExtracao: 'ocr-assistido' }),
      confirmado_em: agora,
      periodo_ano: periodo?.ano ?? null,
      periodo_mes: periodo?.mes ?? null
    }).returning('id').executeTakeFirstOrThrow()
    await trx.insertInto('ocr_promocao').values({ linha_id: linha.id, item_proposto_id: item.id, entidade_definitiva_id: entidade.id, promovido_em: agora }).execute()
  }
}

export async function decidirLinhaOcr(db: Kysely<Database>, input: DecidirLinhaOcrInput): Promise<DocumentoOcrResumo> {
  if (!input.chaveSolicitacao || input.chaveSolicitacao.length > 100) throw new Error('chave-invalida')
  const linha = await db.selectFrom('ocr_linha').innerJoin('ocr_documento', 'ocr_documento.documento_fisico_id', 'ocr_linha.documento_fisico_id')
    .select(['ocr_linha.id', 'ocr_linha.documento_fisico_id', 'ocr_linha.ordem', 'ocr_linha.pagina', 'ocr_linha.secao', 'ocr_linha.bbox_json', 'ocr_linha.sugestao_json', 'ocr_documento.vencimento'])
    .where('ocr_linha.id', '=', input.linhaId).executeTakeFirst()
  if (!linha) throw new Error('linha-nao-encontrada')
  const idempotente = await db.selectFrom('ocr_decisao').select(['linha_id']).where('chave_solicitacao', '=', input.chaveSolicitacao).executeTakeFirst()
  if (idempotente) return obterResumoOcr(db, linha.documento_fisico_id)
  const existente = await db.selectFrom('ocr_decisao').select(['tipo', 'versao']).where('linha_id', '=', input.linhaId).executeTakeFirst()
  if ((existente?.versao ?? 0) !== input.versaoEsperada) throw new Error('conflito-versao')
  const jaPromovida = await db.selectFrom('ocr_promocao').select('linha_id').where('linha_id', '=', input.linhaId).executeTakeFirst()
  if (jaPromovida) throw new Error('linha-ja-promovida')
  if (input.tipo === 'confirmada') {
    if (linha.secao !== 'lancamentos-atuais' || input.campos === null) throw new Error('linha-nao-promovivel')
    validarCampos(input.campos)
  }
  const agora = new Date().toISOString()
  await db.transaction().execute(async (trx) => {
    await gravarDecisaoOcr(trx, linha, input.tipo, input.campos, input.chaveSolicitacao, existente, agora)
    await recalcularEstadoDocumento(trx, linha.documento_fisico_id)
  })
  return obterResumoOcr(db, linha.documento_fisico_id)
}

/** Usado só por testes de atomicidade: nenhuma das quatro tabelas financeiras pode ficar parcial. */
export async function contagemPromocaoOcr(db: Kysely<Database>, linhaId: number): Promise<{ registro: number; item: number; entidade: number; vinculo: number }> {
  const vinculo = await db.selectFrom('ocr_promocao').select(['item_proposto_id', 'entidade_definitiva_id']).where('linha_id', '=', linhaId).executeTakeFirst()
  if (!vinculo) return { registro: 0, item: 0, entidade: 0, vinculo: 0 }
  const item = await db.selectFrom('item_proposto').select('registro_extraido_id').where('id', '=', vinculo.item_proposto_id).executeTakeFirst()
  return { registro: item ? 1 : 0, item: item ? 1 : 0, entidade: 1, vinculo: 1 }
}
