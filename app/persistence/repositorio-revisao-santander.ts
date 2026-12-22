import type { Kysely, Transaction } from 'kysely'
import type { Database } from './schema.js'
import {
  avaliarRevisao,
  cartoesDoDocumento,
  ehNaturezaProposta,
  exigeDecisaoDeCartao,
  exigeDecisaoDeValor,
  linhaFinal,
  linhaFinalCompleta,
  payloadPropostaDaLinhaFinal,
  validarCamposDecisao,
  type CamposDecisaoSantander,
  type ConferenciaSantander,
  type DecisaoSantander,
  type EstadoRevisaoSantander,
  type LinhaBaseSantander,
  type LinhaFinalSantander,
  type NaturezaPropostaSantander,
  type ResumoDeclaradoSantander
} from '../domain/revisao-fatura-santander.js'
import { casarPropostasComDocumentosConhecidos } from './repositorio-equivalencia.js'
import { avaliarGuardaSantander, documentoJaRepresentadoPorOutro } from './guarda-reapresentacao-santander.js'
import type { DocumentoSantanderParaImpressao } from '../domain/reapresentacao-santander.js'

type Db = Kysely<Database> | Transaction<Database>

/**
 * Revisão humana de fatura Santander retida. Persistência da CAMADA de decisão sobre o registro extraído (imutável) e da incorporação
 * explícita do documento. Nada aqui altera registro extraído, entidade definitiva ou classificação existentes; só a incorporação cria itens propostos
 * (que a promoção automática de sempre confirma), e só depois que toda linha tem decisão e a conferência com o resumo impresso fecha exatamente.
 */

export interface DocumentoRevisavelSantander {
  documentoFisicoId: string
  nomeArquivo: string | null
  resumo: ResumoDeclaradoSantander
  vencimentoOriginal: string | null
  /** Cabeçalho e resumo impresso do documento: a impressão documental usada contra a reapresentação de fatura já incorporada. */
  impressao: DocumentoSantanderParaImpressao
  linhas: LinhaBaseSantander[]
  /** Recorte PNG (base64) da linha na fatura, por registro; só existe para linha não confirmada pelas três fontes. */
  recortes: Map<number, string>
}

export type EstadoDocumentoSantander = 'em-revisao' | 'pronto-para-incorporar' | 'incorporado' | 'equivalente-existente'

export interface PromocaoSantander {
  resultado: 'incorporada' | 'equivalente-existente'
  itensCriados: number
  equivalenteRegistroId: number | null
  conferencia: ConferenciaSantander
  promovidoEm: string
}

interface RegistroBruto {
  id: number
  tipo: string
  ordem: number
  provenancia_json: string
  payload_json: string
  nome: string | null
}

function parse<T>(json: string): T {
  return JSON.parse(json) as T
}

async function registrosDoDocumento(db: Kysely<Database>, documentoFisicoId: string): Promise<RegistroBruto[]> {
  return db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .innerJoin('documento_fisico as df', 'df.id', 'dp.documento_fisico_id')
    .select(['re.id as id', 're.tipo as tipo', 're.ordem as ordem', 're.provenancia_json', 're.payload_json', 'df.nome_arquivo_original as nome'])
    .where('dp.documento_fisico_id', '=', documentoFisicoId)
    .where('dp.formato', '=', 'santander-fatura')
    .where('re.tipo', 'in', ['santander-fatura-documento', 'santander-fatura-lancamento'])
    .orderBy('re.tipo')
    .orderBy('re.ordem')
    .execute()
}

/**
 * Carrega o documento para revisão. `null` quando não é elegível: não é fatura Santander retida por divergência com resumo impresso lido, ou foi
 * processada sem a evidência de revisão (sugestão de cartão por ordem de leitura) — esses documentos permanecem como estavam, sem reprocessamento.
 */
export async function carregarDocumentoRevisavel(db: Kysely<Database>, documentoFisicoId: string): Promise<DocumentoRevisavelSantander | null> {
  const brutos = await registrosDoDocumento(db, documentoFisicoId)
  const documentoBruto = brutos.find((r) => r.tipo === 'santander-fatura-documento')
  if (!documentoBruto) return null
  const documento = parse<{ reconciliacaoLancamentos?: string; resumoDeclarado?: ResumoDeclaradoSantander | null; vencimentoOriginal?: string | null; cobertura?: { inicioOriginal: string; fimOriginal: string } | null; produtoObservado?: string | null; titularObservado?: string | null }>(documentoBruto.payload_json)
  if (documento.reconciliacaoLancamentos !== 'divergente' || !documento.resumoDeclarado) return null

  const linhas: LinhaBaseSantander[] = []
  const recortes = new Map<number, string>()
  for (const r of brutos.filter((x) => x.tipo === 'santander-fatura-lancamento')) {
    const p = parse<Record<string, unknown>>(r.payload_json)
    const prov = parse<{ pagina: number; coluna: 'esquerda' | 'direita' }>(r.provenancia_json)
    const leitura = p['leituraImagem'] as LinhaBaseSantander['leituraImagem'] | undefined
    linhas.push({
      registroId: r.id,
      ordem: r.ordem,
      pagina: prov.pagina,
      coluna: prov.coluna,
      natureza: p['natureza'] as LinhaBaseSantander['natureza'],
      secaoOriginal: p['secaoOriginal'] as LinhaBaseSantander['secaoOriginal'],
      titularObservado: (p['titularObservado'] as string | null) ?? null,
      cartaoObservado: (p['cartaoObservado'] as string | null) ?? null,
      produtoObservado: (p['produtoObservado'] as string | null) ?? null,
      ...(p['cartaoPorOrdemDeLeitura'] !== undefined ? { cartaoPorOrdemDeLeitura: p['cartaoPorOrdemDeLeitura'] as string | null } : {}),
      ...(p['titularPorOrdemDeLeitura'] !== undefined ? { titularPorOrdemDeLeitura: p['titularPorOrdemDeLeitura'] as string | null } : {}),
      dataOriginal: String(p['dataOriginal'] ?? ''),
      descricaoOriginal: String(p['descricaoOriginal'] ?? ''),
      parcela: (p['parcela'] as LinhaBaseSantander['parcela']) ?? null,
      valorReais: Number(p['valorReais']),
      valorDolares: typeof p['valorDolares'] === 'number' ? p['valorDolares'] : null,
      internacional: p['internacional'] === true,
      ...(leitura ? { leituraImagem: leitura } : {}),
      ...(typeof p['subtotalDoCartao'] === 'string' ? { subtotalDoCartao: p['subtotalDoCartao'] as 'conferido' | 'divergente' | 'ausente' } : {})
    })
    if (leitura?.recortePngBase64) recortes.set(r.id, leitura.recortePngBase64)
  }
  if (linhas.length === 0 || !linhas.some((l) => l.cartaoPorOrdemDeLeitura !== undefined)) return null
  return {
    documentoFisicoId,
    nomeArquivo: documentoBruto.nome,
    resumo: documento.resumoDeclarado,
    vencimentoOriginal: documento.vencimentoOriginal ?? null,
    impressao: {
      vencimentoOriginal: documento.vencimentoOriginal ?? null,
      cobertura: documento.cobertura ?? null,
      resumoDeclarado: documento.resumoDeclarado,
      produtoObservado: documento.produtoObservado ?? null,
      titularObservado: documento.titularObservado ?? null
    },
    linhas,
    recortes
  }
}

export async function carregarDecisoes(db: Kysely<Database>, registroIds: readonly number[]): Promise<Map<number, DecisaoSantander>> {
  const mapa = new Map<number, DecisaoSantander>()
  if (registroIds.length === 0) return mapa
  const linhas = await db.selectFrom('santander_revisao_decisao').selectAll().where('registro_extraido_id', 'in', [...registroIds]).execute()
  for (const l of linhas) {
    mapa.set(l.registro_extraido_id, {
      tipo: l.tipo as DecisaoSantander['tipo'],
      campos: l.campos_json ? parse<CamposDecisaoSantander>(l.campos_json) : null,
      versao: l.versao
    })
  }
  return mapa
}

export async function buscarPromocao(db: Kysely<Database>, documentoFisicoId: string): Promise<PromocaoSantander | null> {
  const p = await db.selectFrom('santander_revisao_promocao').selectAll().where('documento_fisico_id', '=', documentoFisicoId).executeTakeFirst()
  if (!p) return null
  return {
    resultado: p.resultado as PromocaoSantander['resultado'],
    itensCriados: p.itens_criados,
    equivalenteRegistroId: p.equivalente_registro_id,
    conferencia: parse<ConferenciaSantander>(p.conferencia_json),
    promovidoEm: p.promovido_em
  }
}

export interface RevisaoSantanderCarregada {
  documento: DocumentoRevisavelSantander
  decisoes: Map<number, DecisaoSantander>
  promocao: PromocaoSantander | null
  estado: EstadoRevisaoSantander
  estadoDocumento: EstadoDocumentoSantander
  cartoes: string[]
}

export async function carregarRevisao(db: Kysely<Database>, documentoFisicoId: string): Promise<RevisaoSantanderCarregada | null> {
  const documento = await carregarDocumentoRevisavel(db, documentoFisicoId)
  if (!documento) return null
  const promocao = await buscarPromocao(db, documentoFisicoId)
  // Mesma fatura (impressão documental igual) já representada por outro documento com lançamentos nos totais: esta apresentação é só evidência.
  if (!promocao && (await documentoJaRepresentadoPorOutro(db, documentoFisicoId, documento.impressao))) return null
  const decisoes = await carregarDecisoes(db, documento.linhas.map((l) => l.registroId))
  const estado = avaliarRevisao(documento.linhas, decisoes, documento.resumo)
  const estadoDocumento: EstadoDocumentoSantander = promocao
    ? promocao.resultado === 'incorporada' ? 'incorporado' : 'equivalente-existente'
    : estado.podeIncorporar ? 'pronto-para-incorporar' : 'em-revisao'
  return { documento, decisoes, promocao, estado, estadoDocumento, cartoes: cartoesDoDocumento(documento.linhas) }
}

/** Documentos retidos que ainda exigem ação humana (linhas sem decisão ou revisão pronta, mas não incorporada). */
export async function listarRevisoesSantanderPendentes(db: Kysely<Database>): Promise<{ documentoFisicoId: string; nomeArquivo: string | null; estadoDocumento: EstadoDocumentoSantander; pendentes: number; totalLinhas: number }[]> {
  const candidatos = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select('dp.documento_fisico_id as id')
    .distinct()
    .where('dp.formato', '=', 'santander-fatura')
    .where('re.tipo', '=', 'santander-fatura-documento')
    .where('re.payload_json', 'like', '%"reconciliacaoLancamentos":"divergente"%')
    .orderBy('dp.documento_fisico_id')
    .execute()
  const resultado: { documentoFisicoId: string; nomeArquivo: string | null; estadoDocumento: EstadoDocumentoSantander; pendentes: number; totalLinhas: number }[] = []
  for (const c of candidatos) {
    const r = await carregarRevisao(db, c.id)
    if (!r || r.promocao) continue
    resultado.push({ documentoFisicoId: c.id, nomeArquivo: r.documento.nomeArquivo, estadoDocumento: r.estadoDocumento, pendentes: r.estado.pendentes, totalLinhas: r.documento.linhas.length })
  }
  return resultado
}

export interface DecidirLinhaSantanderInput {
  registroId: number
  tipo: 'confirmada' | 'rejeitada'
  campos: CamposDecisaoSantander | null
  versaoEsperada: number
  chaveSolicitacao: string
}

export function validarDecidirLinhaSantanderInput(raw: unknown): DecidirLinhaSantanderInput {
  if (typeof raw !== 'object' || raw === null) throw new Error('payload-invalido')
  const i = raw as Record<string, unknown>
  if (!Number.isInteger(i['registroId']) || (i['registroId'] as number) < 1) throw new Error('linha-invalida')
  if (i['tipo'] !== 'confirmada' && i['tipo'] !== 'rejeitada') throw new Error('decisao-invalida')
  if (!Number.isInteger(i['versaoEsperada']) || (i['versaoEsperada'] as number) < 0) throw new Error('versao-invalida')
  if (typeof i['chaveSolicitacao'] !== 'string' || i['chaveSolicitacao'].length < 8 || i['chaveSolicitacao'].length > 100) throw new Error('chave-invalida')
  if (i['tipo'] === 'rejeitada') {
    if (i['campos'] !== null) throw new Error('campos-inesperados')
    return i as unknown as DecidirLinhaSantanderInput
  }
  const c = i['campos']
  if (typeof c !== 'object' || c === null) throw new Error('campos-ausentes')
  const campos = c as Record<string, unknown>
  const textoOuNulo = (v: unknown) => v === null || typeof v === 'string'
  if (!textoOuNulo(campos['dataOriginal']) || !textoOuNulo(campos['descricao']) || !textoOuNulo(campos['cartao'])) throw new Error('campos-invalidos')
  if (campos['valorReais'] !== null && typeof campos['valorReais'] !== 'number') throw new Error('campos-invalidos')
  return { ...(i as unknown as DecidirLinhaSantanderInput), campos: { dataOriginal: campos['dataOriginal'] as string | null, descricao: campos['descricao'] as string | null, valorReais: campos['valorReais'] as number | null, cartao: campos['cartao'] as string | null } }
}

async function documentoDoRegistro(db: Kysely<Database>, registroId: number): Promise<string | null> {
  const linha = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select('dp.documento_fisico_id as id')
    .where('re.id', '=', registroId)
    .where('re.tipo', '=', 'santander-fatura-lancamento')
    .executeTakeFirst()
  return linha?.id ?? null
}

async function itemJaExiste(db: Db, registroId: number): Promise<boolean> {
  return (await db.selectFrom('item_proposto').select('id').where('registro_extraido_id', '=', registroId).executeTakeFirst()) !== undefined
}

/** Cria o item proposto de UMA linha pela linha FINAL (decisão aplicada). Nada acontece para rejeitada, pagamento/crédito ou linha que já tem item. */
async function criarItemDaLinha(trx: Db, revisao: RevisaoSantanderCarregada, registroId: number, agora: string): Promise<boolean> {
  const linha = revisao.documento.linhas.find((l) => l.registroId === registroId)
  if (!linha) return false
  const final = linhaFinal(linha, revisao.decisoes.get(registroId) ?? null, revisao.documento.linhas)
  if (!final || !ehNaturezaProposta(final.natureza) || !linhaFinalCompleta(final)) return false
  if (await itemJaExiste(trx, registroId)) return false
  await trx.insertInto('item_proposto').values({ registro_extraido_id: registroId, tipo: 'lancamento-fatura-santander', payload_json: JSON.stringify(payloadPropostaDaLinhaFinal(final as LinhaFinalSantander & { natureza: NaturezaPropostaSantander })), criado_em: agora }).execute()
  return true
}

/** Cria o item de TODA linha final ainda sem item (documento processado antes do D1 não tinha nenhum; no atual só faltam as de decisão). Devolve quantos criou. */
async function completarItens(trx: Db, revisao: RevisaoSantanderCarregada, agora: string): Promise<number> {
  let criados = 0
  for (const l of revisao.documento.linhas) if (await criarItemDaLinha(trx, revisao, l.registroId, agora)) criados++
  return criados
}

/** Quantos itens propostos o documento tem (as linhas decididas viram item na hora; as de leitura provada entraram na importação). */
async function contarItensDoDocumento(trx: Db, revisao: RevisaoSantanderCarregada): Promise<number> {
  const r = await trx.selectFrom('item_proposto').select((eb) => eb.fn.countAll<number>().as('n')).where('registro_extraido_id', 'in', revisao.documento.linhas.map((l) => l.registroId)).executeTakeFirst()
  return Number(r?.n ?? 0)
}

/** Linhas finais que viram lançamento (não rejeitadas, de natureza própria) e ainda não têm item: lidas sem prova por imagem, esperam a incorporação explícita. */
async function contarLinhasSemItem(trx: Db, revisao: RevisaoSantanderCarregada): Promise<number> {
  let n = 0
  for (const l of revisao.documento.linhas) {
    const final = linhaFinal(l, revisao.decisoes.get(l.registroId) ?? null, revisao.documento.linhas)
    if (final && ehNaturezaProposta(final.natureza) && linhaFinalCompleta(final) && !(await itemJaExiste(trx, l.registroId))) n++
  }
  return n
}

/** Sem linha aguardando decisão e sem linha lida-sem-prova pendente de incorporação, a revisão está concluída: registra o encerramento (o documento sai de Pendências). Idempotente. */
async function encerrarSeConcluida(trx: Db, documentoFisicoId: string, agora: string): Promise<void> {
  const revisao = await carregarRevisao(trx, documentoFisicoId)
  if (!revisao || revisao.promocao || revisao.estado.pendentes > 0) return
  // Sobrou linha lida sem prova por imagem (documento sem OCR): só entra pela incorporação explícita, nunca por palpite.
  if ((await contarLinhasSemItem(trx, revisao)) > 0) return
  const criados = await contarItensDoDocumento(trx, revisao)
  await trx.insertInto('santander_revisao_promocao').values({ documento_fisico_id: documentoFisicoId, resultado: 'incorporada', itens_criados: criados, equivalente_registro_id: null, conferencia_json: JSON.stringify(revisao.estado.conferencia), promovido_em: agora }).execute()
}

/** Registra (ou substitui, com versão) a decisão humana sobre UMA linha. Idempotente pela chave de solicitação; histórico preservado. */
export async function decidirLinhaSantander(db: Kysely<Database>, input: DecidirLinhaSantanderInput): Promise<string> {
  if (!input.chaveSolicitacao || input.chaveSolicitacao.length > 100) throw new Error('chave-invalida')
  const documentoFisicoId = await documentoDoRegistro(db, input.registroId)
  if (!documentoFisicoId) throw new Error('linha-nao-encontrada')
  const idempotente = await db.selectFrom('santander_revisao_decisao').select('registro_extraido_id').where('chave_solicitacao', '=', input.chaveSolicitacao).executeTakeFirst()
  if (idempotente) return documentoFisicoId
  const revisao = await carregarRevisao(db, documentoFisicoId)
  if (!revisao) throw new Error('documento-nao-revisavel')
  if (revisao.promocao) throw new Error('documento-ja-incorporado')
  const linha = revisao.documento.linhas.find((l) => l.registroId === input.registroId)
  if (!linha) throw new Error('linha-nao-encontrada')
  const existente = revisao.decisoes.get(input.registroId) ?? null
  if ((existente?.versao ?? 0) !== input.versaoEsperada) throw new Error('conflito-versao')

  if (input.tipo === 'confirmada') {
    const erro = validarCamposDecisao(input.campos, revisao.cartoes)
    if (erro) throw new Error(erro)
    const final = linhaFinal(linha, { tipo: 'confirmada', campos: input.campos, versao: 0 }, revisao.documento.linhas)
    if (!final || !linhaFinalCompleta(final)) throw new Error('linha-incompleta')
  }
  // Linha de leitura provada já entrou nos totais sozinha; uma decisão confirmada já virou lançamento. Nenhuma das duas é reescrita em silêncio.
  if (existente?.tipo !== 'rejeitada' && (await itemJaExiste(db, input.registroId))) throw new Error('linha-ja-incorporada')
  const agora = new Date().toISOString()
  const camposJson = input.campos ? JSON.stringify(input.campos) : null
  await db.transaction().execute(async (trx) => {
    const versaoNova = (existente?.versao ?? 0) + 1
    if (existente) {
      await trx.updateTable('santander_revisao_decisao').set({ tipo: input.tipo, campos_json: camposJson, chave_solicitacao: input.chaveSolicitacao, versao: versaoNova, atualizado_em: agora }).where('registro_extraido_id', '=', input.registroId).execute()
    } else {
      await trx.insertInto('santander_revisao_decisao').values({ registro_extraido_id: input.registroId, tipo: input.tipo, campos_json: camposJson, chave_solicitacao: input.chaveSolicitacao, versao: versaoNova, criado_em: agora, atualizado_em: agora }).execute()
    }
    await trx.insertInto('santander_revisao_decisao_historico').values({ registro_extraido_id: input.registroId, tipo_anterior: existente?.tipo ?? null, tipo_novo: input.tipo, campos_json: camposJson, alterado_em: agora }).execute()
    // Decidir uma linha incorpora SÓ aquela linha (a promoção automática a confirma); a revisão se encerra quando nenhuma aguarda decisão.
    const atualizada = await carregarRevisao(trx, documentoFisicoId)
    if (atualizada && input.tipo === 'confirmada') await criarItemDaLinha(trx, atualizada, input.registroId, agora)
    await encerrarSeConcluida(trx, documentoFisicoId, agora)
  })
  return documentoFisicoId
}

/**
 * Aceita, em lote, o cartão por ordem de leitura SOMENTE nas linhas cuja leitura de valor já está provada pelas três fontes e que só divergem no
 * cartão. Linha com valor a revisar nunca entra aqui (a decisão dela é individual). Cada linha ganha a sua decisão e o seu histórico.
 */
export async function aceitarCartoesPorOrdemDeLeitura(db: Kysely<Database>, documentoFisicoId: string, chaveSolicitacao: string): Promise<{ aceitas: number }> {
  if (chaveSolicitacao.length < 8 || chaveSolicitacao.length > 80) throw new Error('chave-invalida')
  const revisao = await carregarRevisao(db, documentoFisicoId)
  if (!revisao) throw new Error('documento-nao-revisavel')
  if (revisao.promocao) throw new Error('documento-ja-incorporado')
  const alvos = revisao.documento.linhas.filter((l) => exigeDecisaoDeCartao(l) && !exigeDecisaoDeValor(l) && !revisao.decisoes.has(l.registroId))
  const agora = new Date().toISOString()
  let aceitas = 0
  await db.transaction().execute(async (trx) => {
    for (const l of alvos) {
      const chave = `${chaveSolicitacao}#${l.registroId}`
      const ja = await trx.selectFrom('santander_revisao_decisao').select('registro_extraido_id').where('chave_solicitacao', '=', chave).executeTakeFirst()
      if (ja) continue
      const campos: CamposDecisaoSantander = { dataOriginal: null, descricao: null, valorReais: null, cartao: l.cartaoPorOrdemDeLeitura ?? null }
      const camposJson = JSON.stringify(campos)
      await trx.insertInto('santander_revisao_decisao').values({ registro_extraido_id: l.registroId, tipo: 'confirmada', campos_json: camposJson, chave_solicitacao: chave, versao: 1, criado_em: agora, atualizado_em: agora }).execute()
      await trx.insertInto('santander_revisao_decisao_historico').values({ registro_extraido_id: l.registroId, tipo_anterior: null, tipo_novo: 'confirmada', campos_json: camposJson, alterado_em: agora }).execute()
      const atualizada = await carregarRevisao(trx, documentoFisicoId)
      if (atualizada) await criarItemDaLinha(trx, atualizada, l.registroId, agora)
      aceitas++
    }
    await encerrarSeConcluida(trx, documentoFisicoId, agora)
  })
  return { aceitas }
}

export interface ResultadoIncorporacaoSantander {
  resultado: 'incorporada' | 'equivalente-existente'
  itensCriados: number
  conferencia: ConferenciaSantander
}

/**
 * Incorpora a fatura revisada: SÓ com toda linha decidida E conferência exata com o resumo impresso (recalculada aqui, dentro da transação, a partir
 * das decisões gravadas — nunca de um estado enviado pelo usuário). Cria os itens propostos com a linha final (data, valor e cartão decididos). Se um
 * documento já conhecido tem exatamente os mesmos fatos (equivalência financeira de sempre), nada é criado e o documento fica como evidência.
 * Idempotente: a segunda chamada devolve o resultado já registrado.
 */
export async function incorporarRevisaoSantander(db: Kysely<Database>, documentoFisicoId: string): Promise<ResultadoIncorporacaoSantander> {
  return db.transaction().execute(async (trx) => {
    const ja = await buscarPromocao(trx, documentoFisicoId)
    if (ja) return { resultado: ja.resultado, itensCriados: ja.itensCriados, conferencia: ja.conferencia }
    const revisao = await carregarRevisao(trx, documentoFisicoId)
    if (!revisao) throw new Error('documento-nao-revisavel')
    if (revisao.estado.pendentes > 0) throw new Error('linhas-aguardam-decisao')
    if (!revisao.estado.podeIncorporar) throw new Error(revisao.estado.motivoNaoPode ?? 'reconciliacao-nao-comprovada')

    const finais = revisao.documento.linhas
      .map((l) => linhaFinal(l, revisao.decisoes.get(l.registroId) ?? null, revisao.documento.linhas))
      .filter((l): l is LinhaFinalSantander => l !== null)
    const propostas = finais.filter((l) => ehNaturezaProposta(l.natureza)).map((l) => ({ registroId: l.registroId, payload: payloadPropostaDaLinhaFinal(l as LinhaFinalSantander & { natureza: NaturezaPropostaSantander }) }))
    const agora = new Date().toISOString()
    const temItens = (await trx.selectFrom('item_proposto').select('id').where('registro_extraido_id', 'in', revisao.documento.linhas.map((l) => l.registroId)).executeTakeFirst()) !== undefined
    // Documento já com lançamentos nos totais: a equivalência foi avaliada na importação; só documento sem item algum passa pela checagem completa.
    const casados = temItens ? new Map<number, number>() : await casarPropostasComDocumentosConhecidos(trx, 'lancamento-fatura-santander', documentoFisicoId, propostas.map((p) => p.payload))
    let equivalente = !temItens && propostas.length > 0 && casados.size === propostas.length ? (casados.get(0) ?? null) : null
    let criterio: 'financeira' | 'impressao-documental-sem-cartao' = 'financeira'
    if (equivalente === null && !temItens) {
      // Sem casamento financeiro completo: a fatura já incorporada por revisão pode ter cartões decididos diferentes destes. Só a coincidência dos lançamentos
      // (sem cartão) COM a impressão documental concede equivalência; reapresentação sem prova suficiente, ou conflito de conteúdo, NÃO incorpora.
      const guarda = await avaliarGuardaSantander(trx, documentoFisicoId, revisao.documento.impressao, propostas.map((p) => p.payload))
      if (guarda.tipo === 'reter') throw new Error(guarda.motivo === 'mesma-fatura-conteudo-diferente' ? 'conflito-com-fatura-incorporada' : 'reapresentacao-sem-prova-documental')
      if (guarda.tipo === 'equivalente') {
        equivalente = guarda.pares.get(0)?.registroId ?? null
        criterio = 'impressao-documental-sem-cartao'
      }
    }
    if (equivalente === null) await completarItens(trx, revisao, agora)
    const itensCriados = equivalente === null ? await contarItensDoDocumento(trx, revisao) : 0
    const resultado = equivalente === null ? 'incorporada' : 'equivalente-existente'
    await trx.insertInto('santander_revisao_promocao').values({
      documento_fisico_id: documentoFisicoId,
      resultado,
      itens_criados: itensCriados,
      equivalente_registro_id: equivalente,
      conferencia_json: JSON.stringify(criterio === 'financeira' ? revisao.estado.conferencia : { ...revisao.estado.conferencia, criterioEquivalencia: criterio }),
      promovido_em: agora
    }).execute()
    return { resultado, itensCriados, conferencia: revisao.estado.conferencia }
  })
}

