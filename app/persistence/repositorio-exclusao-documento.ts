import { sql, type Kysely, type Transaction } from 'kysely'
import { atualizarRegraTerceiros, obterRegraTerceirosPorId } from './repositorio-regra-terceiros.js'
import type { Database } from './schema.js'

/**
 * Exclusão LÓGICA de um documento de fatura — a fatura deixa de participar de TODA leitura e cálculo, nada é apagado
 * - `documento_processamento.excluido_em` e `entidade_definitiva.excluida_em` marcam a cadeia do documento (as leituras filtram por isso);
 * - a chave de processamento (doc, formato, capacidade, versão) é liberada com versão negativa, então reimportar o MESMO arquivo cria um
 *   processamento novo, limpo (não reaproveita o excluído);
 * - estado derivado por documento (escopo, promoção da revisão Santander, competência declarada) é ARQUIVADO em `arq_*` e removido do estado ativo;
 * - decisões de vigência e vínculos de pagamento que citam o documento são INVALIDADOS/REVOGADOS com histórico (nunca reaplicados);
 * - evidências de regras aprendidas vindas só deste documento deixam de valer e a regra fica `desativada`, com histórico.
 * - Fatura Itaú lida por OCR assistido: além da cadeia acima (lançamentos já confirmados), a REVISÃO (documento, linhas com recorte, decisões, histórico e promoções) é
 *   ARQUIVADA em `arq_ocr_*` e sai do estado ativo — assim a mesma fatura reimportada recomeça do zero (OCR novo, sem herdar decisões nem totais) e a exclusão pode ser desfeita.
 * Valor, data, titularidade e classificação das entidades ficam intactos (só deixam de ser lidos). Reverter só é seguro enquanto o documento não
 * foi reimportado e a cópia retida não foi removida.
 */
export const FORMATOS_EXCLUIVEIS = ['santander-fatura', 'c6-fatura', 'itau-fatura'] as const
export type ModoExclusao = 'reimportar' | 'definitiva'
export type BloqueioExclusao = 'documento-inexistente' | 'ja-excluido' | 'formato-nao-suportado' | 'equivalente-dependente'

export interface PreviaExclusaoDocumento {
  documentoFisicoId: string
  nomeArquivo: string | null
  formato: string | null
  lancamentos: number
  valorComprasCentavos: number
  decisoesManuais: number
  classificacoesAutomaticas: number
  lotesAfetados: number
  pagamentosVinculados: number
  decisoesVigenciaAfetadas: number
  regrasDesativadas: number
  regrasComMenosEvidencia: number
  equivalentesDependentes: Array<{ documentoFisicoId: string; nomeArquivo: string | null }>
  /** Revisão por imagem (OCR) do documento, quando é uma fatura lida por OCR assistido. */
  leituraImagem: { linhas: number; decididas: number; pendentes: number } | null
  temCopiaRetida: boolean
  /** A cópia retida pode ser removida no modo "definitiva" (não é necessária a provas de continuidade/inventário). */
  copiaRemovivel: boolean
  bloqueio: BloqueioExclusao | null
}

export class ExclusaoDocumentoRecusadaError extends Error {
  constructor(readonly motivo: BloqueioExclusao | 'chave-reutilizada' | 'exclusao-inexistente' | 'nao-reversivel' | 'reimportado') {
    super(motivo)
  }
}

type Db = Kysely<Database> | Transaction<Database>

const agora = () => new Date().toISOString()

/** Marca, na trilha de uma exclusão encerrada, que ela foi SUBSTITUÍDA por uma exclusão posterior da mesma fatura reimportada (e não desfeita pela pessoa). */
const MOTIVO_SUBSTITUIDA = 'substituida-por-nova-exclusao'

async function processamentosAtivos(db: Db, documentoFisicoId: string) {
  return db.selectFrom('documento_processamento').select(['id', 'formato', 'capacidade', 'processamento_versao']).where('documento_fisico_id', '=', documentoFisicoId).where('excluido_em', 'is', null).execute()
}

async function entidadesDosProcessamentos(db: Db, processamentoIds: readonly number[]) {
  if (processamentoIds.length === 0) return []
  return db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .select(['ed.id as id', 'ed.valor_principal_centavos as centavos', 'ip.tipo as origemTipo'])
    .where('re.processamento_id', 'in', processamentoIds as number[])
    .execute()
}

async function documentoNome(db: Db, id: string): Promise<string | null> {
  const l = await db.selectFrom('documento_fisico').select('nome_arquivo_original').where('id', '=', id).executeTakeFirst()
  return l?.nome_arquivo_original ?? null
}

async function equivalentesDependentes(db: Db, documentoFisicoId: string, processamentoIds: readonly number[]) {
  if (processamentoIds.length === 0) return []
  const meus = new Set(
    (await db.selectFrom('registro_extraido').select('id').where('processamento_id', 'in', processamentoIds as number[]).execute()).map((r) => r.id)
  )
  const candidatos = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .select(['re.provenancia_json as prov', 'dp.documento_fisico_id as doc'])
    .where('dp.excluido_em', 'is', null)
    .where('dp.documento_fisico_id', '!=', documentoFisicoId)
    .where('re.provenancia_json', 'like', '%"equivalencia"%')
    .execute()
  const docs = new Set<string>()
  for (const c of candidatos) {
    try {
      const alvo = (JSON.parse(c.prov) as { equivalencia?: { registroEquivalenteId?: number } }).equivalencia?.registroEquivalenteId
      if (typeof alvo === 'number' && meus.has(alvo)) docs.add(c.doc)
    } catch {
      /* proveniência ilegível: não é prova de dependência */
    }
  }
  const saida: Array<{ documentoFisicoId: string; nomeArquivo: string | null }> = []
  for (const d of docs) saida.push({ documentoFisicoId: d, nomeArquivo: await documentoNome(db, d) })
  return saida
}

async function copiaRemovivel(db: Db, documentoFisicoId: string): Promise<boolean> {
  const prova = await db.selectFrom('continuidade_documental_chave').select('documento_prova_id').where('documento_prova_id', '=', documentoFisicoId).executeTakeFirst()
  if (prova) return false
  const btg = await db.selectFrom('btg_continuidade_chave' as never).select('documento_prova_id' as never).where('documento_prova_id' as never, '=', documentoFisicoId as never).executeTakeFirst().catch(() => undefined)
  if (btg) return false
  const inv = await db.selectFrom('rotacao_inventario_documental').select('documentos_json').executeTakeFirst()
  return !(inv?.documentos_json ?? '').includes(documentoFisicoId)
}

/** Contagem da revisão por imagem (OCR) de um documento; `null` se o documento não tem revisão ativa. Só leitura. */
async function resumoLeituraImagem(db: Db, documentoFisicoId: string): Promise<{ linhas: number; decididas: number; pendentes: number } | null> {
  const od = await db.selectFrom('ocr_documento').select('documento_fisico_id').where('documento_fisico_id', '=', documentoFisicoId).executeTakeFirst()
  if (!od) return null
  const linhas = await db
    .selectFrom('ocr_linha')
    .leftJoin('ocr_decisao', 'ocr_decisao.linha_id', 'ocr_linha.id')
    .select(['ocr_linha.secao as secao', 'ocr_decisao.tipo as tipo'])
    .where('ocr_linha.documento_fisico_id', '=', documentoFisicoId)
    .execute()
  const atuais = linhas.filter((l) => l.secao === 'lancamentos-atuais')
  const decididas = atuais.filter((l) => l.tipo !== null).length
  return { linhas: atuais.length, decididas, pendentes: atuais.length - decididas }
}

/** Prévia SOMENTE LEITURA do que a exclusão faria. Nada é alterado. */
export async function previaExclusaoDocumento(db: Db, documentoFisicoId: string): Promise<PreviaExclusaoDocumento> {
  const vazia: PreviaExclusaoDocumento = {
    documentoFisicoId, nomeArquivo: null, formato: null, lancamentos: 0, valorComprasCentavos: 0, decisoesManuais: 0, classificacoesAutomaticas: 0, lotesAfetados: 0,
    pagamentosVinculados: 0, decisoesVigenciaAfetadas: 0, regrasDesativadas: 0, regrasComMenosEvidencia: 0, equivalentesDependentes: [], leituraImagem: null, temCopiaRetida: false, copiaRemovivel: false, bloqueio: null
  }
  const doc = await db.selectFrom('documento_fisico').select(['id', 'nome_arquivo_original']).where('id', '=', documentoFisicoId).executeTakeFirst()
  if (!doc) return { ...vazia, bloqueio: 'documento-inexistente' }
  const ativos = await processamentosAtivos(db, documentoFisicoId)
  const ocr = await resumoLeituraImagem(db, documentoFisicoId)
  // "Já excluída" só vale enquanto o documento está de fato fora: se foi reimportado depois da exclusão (processamento ou revisão ativos), é uma geração nova e pode ser excluída de novo.
  const ja = ativos.length === 0 && !ocr ? await db.selectFrom('documento_exclusao').select('id').where('documento_fisico_id', '=', documentoFisicoId).where('estado', '=', 'ativa').executeTakeFirst() : undefined
  const base = { ...vazia, nomeArquivo: doc.nome_arquivo_original, formato: ativos[0]?.formato ?? (ocr ? 'itau-fatura' : null), leituraImagem: ocr }
  // Fatura lida por OCR ainda sem nenhuma linha confirmada não tem processamento financeiro, mas tem revisão a descartar: também pode ser excluída.
  if (ja || (ativos.length === 0 && !ocr)) return { ...base, bloqueio: ja ? 'ja-excluido' : 'documento-inexistente' }
  if (ativos.length > 0 && !(FORMATOS_EXCLUIVEIS as readonly string[]).includes(ativos[0]!.formato)) return { ...base, bloqueio: 'formato-nao-suportado' }

  const ids = ativos.map((p) => p.id)
  const entidades = await entidadesDosProcessamentos(db, ids)
  const entidadeIds = entidades.map((e) => e.id)
  const cls = entidadeIds.length === 0 ? [] : await db.selectFrom('classificacao_financeira').select(['origem', 'tipo_economico', 'categoria']).where('entidade_definitiva_id', 'in', entidadeIds).execute()
  const lotes = entidadeIds.length === 0 ? [] : await db.selectFrom('classificacao_lote_item').select('lote_id').distinct().where('entidade_definitiva_id', 'in', entidadeIds).execute()
  const pag = await db.selectFrom('pagamento_fatura_vinculo').select('entidade_definitiva_id').where('fatura_documento_id', '=', documentoFisicoId).where('estado', '=', 'ativa').execute()
  const viges = await decisoesDeVigenciaQueCitam(db, documentoFisicoId)
  const regras = [...(await regrasAfetadas(db, entidadeIds)), ...(await regrasTerceirosAfetadas(db, entidadeIds))]
  const dependentes = await equivalentesDependentes(db, documentoFisicoId, ids)
  const retido = await db.selectFrom('documento_retido').select('documento_fisico_id').where('documento_fisico_id', '=', documentoFisicoId).executeTakeFirst()
  return {
    ...base,
    lancamentos: entidades.length,
    valorComprasCentavos: entidades.filter((e) => e.centavos > 0).reduce((s, e) => s + e.centavos, 0),
    decisoesManuais: cls.filter((c) => c.origem === 'manual').length,
    classificacoesAutomaticas: cls.filter((c) => c.origem !== 'manual' && (c.categoria !== null || c.tipo_economico !== null)).length,
    lotesAfetados: lotes.length,
    pagamentosVinculados: pag.length,
    decisoesVigenciaAfetadas: viges.length,
    regrasDesativadas: regras.filter((r) => r.restantes === 0).length,
    regrasComMenosEvidencia: regras.filter((r) => r.restantes > 0).length,
    equivalentesDependentes: dependentes,
    temCopiaRetida: retido !== undefined,
    copiaRemovivel: retido !== undefined && (await copiaRemovivel(db, documentoFisicoId)),
    bloqueio: dependentes.length > 0 ? 'equivalente-dependente' : null
  }
}

interface DecisaoVigenciaRef { tabela: 'fatura_vigencia_decisao' | 'c6_fatura_competencia_decisao' | 'fatura_ocr_correspondencia_decisao'; id: number }

async function decisoesDeVigenciaQueCitam(db: Db, documentoFisicoId: string): Promise<DecisaoVigenciaRef[]> {
  const saida: DecisaoVigenciaRef[] = []
  const itau = await db.selectFrom('fatura_vigencia_decisao').select(['id', 'conjunto_json', 'documento_escolhido_id']).where('estado', '=', 'ativa').execute()
  for (const d of itau) if (d.documento_escolhido_id === documentoFisicoId || (d.conjunto_json ?? '').includes(documentoFisicoId)) saida.push({ tabela: 'fatura_vigencia_decisao', id: d.id })
  const c6 = await db.selectFrom('c6_fatura_competencia_decisao').select(['id', 'documentos_json', 'documento_escolhido_id']).where('estado', '=', 'ativa').execute()
  for (const d of c6) if (d.documento_escolhido_id === documentoFisicoId || (d.documentos_json ?? '').includes(documentoFisicoId)) saida.push({ tabela: 'c6_fatura_competencia_decisao', id: d.id })
  const ocr = await db.selectFrom('fatura_ocr_correspondencia_decisao').select('id').where('estado', '=', 'ativa').where((eb) => eb.or([eb('documento_ocr_id', '=', documentoFisicoId), eb('documento_par_id', '=', documentoFisicoId)])).execute()
  for (const d of ocr) saida.push({ tabela: 'fatura_ocr_correspondencia_decisao', id: d.id })
  return saida
}

async function regrasAfetadas(db: Db, entidadeIds: readonly number[]): Promise<Array<{ regraId: number; restantes: number }>> {
  if (entidadeIds.length === 0) return []
  const evid = await db.selectFrom('regra_aprendida_classificacao_transacao_evidencia').select(['id', 'regra_id', 'entidade_definitiva_id']).where('vigente', '=', 1).where('entidade_definitiva_id', 'in', entidadeIds as number[]).execute()
  const regras = [...new Set(evid.map((e) => e.regra_id))]
  const saida: Array<{ regraId: number; restantes: number }> = []
  const meus = new Set(entidadeIds)
  for (const r of regras) {
    const todas = await db.selectFrom('regra_aprendida_classificacao_transacao_evidencia').select('entidade_definitiva_id').where('regra_id', '=', r).where('vigente', '=', 1).execute()
    saida.push({ regraId: r, restantes: todas.filter((t) => !meus.has(t.entidade_definitiva_id)).length })
  }
  return saida
}

/** Regras de compras de terceiros que têm evidência neste documento — mesma lógica das regras de categoria. */
async function regrasTerceirosAfetadas(db: Db, entidadeIds: readonly number[]): Promise<Array<{ regraId: number; restantes: number }>> {
  if (entidadeIds.length === 0) return []
  const tab = db as unknown as Kysely<Record<string, Record<string, unknown>>>
  const evid = await tab.selectFrom('regra_terceiros_evidencia').select(['regra_id', 'entidade_definitiva_id']).where('vigente', '=', 1).where('entidade_definitiva_id', 'in', entidadeIds as number[]).execute()
  const meus = new Set(entidadeIds)
  const saida: Array<{ regraId: number; restantes: number }> = []
  for (const r of new Set(evid.map((e) => e['regra_id'] as number))) {
    const todas = await tab.selectFrom('regra_terceiros_evidencia').select('entidade_definitiva_id').where('regra_id', '=', r).where('vigente', '=', 1).execute()
    saida.push({ regraId: r, restantes: todas.filter((t) => !meus.has(t['entidade_definitiva_id'] as number)).length })
  }
  return saida
}

const TABELAS_DE_ESTADO_POR_DOCUMENTO: ReadonlyArray<{ tabela: string; coluna: string }> = [
  { tabela: 'fatura_escopo', coluna: 'documento_fisico_id' },
  { tabela: 'santander_revisao_promocao', coluna: 'documento_fisico_id' },
  { tabela: 'competencia_declarada', coluna: 'documento_fisico_id' }
]

async function garantirTabelaArquivo(trx: Transaction<Database>, tabela: string): Promise<string[]> {
  const arq = `arq_${tabela}`
  await sql.raw(`CREATE TABLE IF NOT EXISTS "${arq}" AS SELECT * FROM "${tabela}" WHERE 0`).execute(trx)
  const colunas = (await sql<{ name: string }>`SELECT name FROM pragma_table_info(${tabela})`.execute(trx)).rows.map((r) => r.name)
  const colsArq = new Set((await sql<{ name: string }>`SELECT name FROM pragma_table_info(${arq})`.execute(trx)).rows.map((r) => r.name))
  if (!colsArq.has('arq_exclusao_id')) await sql.raw(`ALTER TABLE "${arq}" ADD COLUMN arq_exclusao_id INTEGER`).execute(trx)
  for (const c of colunas) if (!colsArq.has(c)) await sql.raw(`ALTER TABLE "${arq}" ADD COLUMN "${c}"`).execute(trx)
  return colunas
}

async function arquivarEstado(trx: Transaction<Database>, exclusaoId: number, documentoFisicoId: string): Promise<Record<string, number>> {
  const contagem: Record<string, number> = {}
  for (const { tabela, coluna } of TABELAS_DE_ESTADO_POR_DOCUMENTO) {
    const colunas = await garantirTabelaArquivo(trx, tabela)
    const lista = colunas.map((c) => `"${c}"`).join(', ')
    const antes = (await sql<{ n: number }>`SELECT COUNT(*) n FROM ${sql.table(tabela)} WHERE ${sql.ref(coluna)} = ${documentoFisicoId}`.execute(trx)).rows[0]!.n
    if (antes === 0) continue
    await sql.raw(`INSERT INTO "arq_${tabela}" (${lista}, arq_exclusao_id) SELECT ${lista}, ${exclusaoId} FROM "${tabela}" WHERE "${coluna}" = '${documentoFisicoId.replace(/'/g, "''")}'`).execute(trx)
    await sql`DELETE FROM ${sql.table(tabela)} WHERE ${sql.ref(coluna)} = ${documentoFisicoId}`.execute(trx)
    contagem[tabela] = antes
  }
  return contagem
}

async function restaurarEstado(trx: Transaction<Database>, exclusaoId: number): Promise<void> {
  for (const { tabela } of TABELAS_DE_ESTADO_POR_DOCUMENTO) {
    const existe = (await sql<{ n: number }>`SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name=${`arq_${tabela}`}`.execute(trx)).rows[0]!.n
    if (existe === 0) continue
    const colunas = (await sql<{ name: string }>`SELECT name FROM pragma_table_info(${tabela})`.execute(trx)).rows.map((r) => r.name)
    const lista = colunas.map((c) => `"${c}"`).join(', ')
    await sql.raw(`INSERT OR IGNORE INTO "${tabela}" (${lista}) SELECT ${lista} FROM "arq_${tabela}" WHERE arq_exclusao_id = ${exclusaoId}`).execute(trx)
    await sql.raw(`DELETE FROM "arq_${tabela}" WHERE arq_exclusao_id = ${exclusaoId}`).execute(trx)
  }
}


/**
 * Revisão por imagem (OCR) do documento: tabelas na ordem em que podem sair sem violar chaves estrangeiras (filhas primeiro) e a seleção das linhas de cada uma.
 * Tudo é COPIADO para `arq_*` (com o id da exclusão) antes de sair do estado ativo; reverter devolve na ordem inversa, com os mesmos ids.
 */
const TABELAS_OCR: ReadonlyArray<{ tabela: string; filtro: (doc: string) => string }> = [
  { tabela: 'ocr_promocao', filtro: (d) => `linha_id IN (SELECT id FROM ocr_linha WHERE documento_fisico_id = '${d}')` },
  { tabela: 'ocr_decisao_historico', filtro: (d) => `linha_id IN (SELECT id FROM ocr_linha WHERE documento_fisico_id = '${d}')` },
  { tabela: 'ocr_decisao', filtro: (d) => `linha_id IN (SELECT id FROM ocr_linha WHERE documento_fisico_id = '${d}')` },
  { tabela: 'ocr_linha', filtro: (d) => `documento_fisico_id = '${d}'` },
  { tabela: 'ocr_documento', filtro: (d) => `documento_fisico_id = '${d}'` }
]

async function arquivarOcr(trx: Transaction<Database>, exclusaoId: number, documentoFisicoId: string): Promise<Record<string, number>> {
  const doc = documentoFisicoId.replace(/'/g, "''")
  const contagem: Record<string, number> = {}
  for (const { tabela, filtro } of TABELAS_OCR) {
    const colunas = await garantirTabelaArquivo(trx, tabela)
    const lista = colunas.map((c) => `"${c}"`).join(', ')
    const antes = (await sql.raw<{ n: number }>(`SELECT COUNT(*) n FROM "${tabela}" WHERE ${filtro(doc)}`).execute(trx)).rows[0]!.n
    if (antes === 0) continue
    await sql.raw(`INSERT INTO "arq_${tabela}" (${lista}, arq_exclusao_id) SELECT ${lista}, ${exclusaoId} FROM "${tabela}" WHERE ${filtro(doc)}`).execute(trx)
    await sql.raw(`DELETE FROM "${tabela}" WHERE ${filtro(doc)}`).execute(trx)
    contagem[tabela] = antes
  }
  return contagem
}

async function restaurarOcr(trx: Transaction<Database>, exclusaoId: number): Promise<void> {
  for (const { tabela } of [...TABELAS_OCR].reverse()) {
    const existe = (await sql<{ n: number }>`SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name=${`arq_${tabela}`}`.execute(trx)).rows[0]!.n
    if (existe === 0) continue
    const colunas = (await sql<{ name: string }>`SELECT name FROM pragma_table_info(${tabela})`.execute(trx)).rows.map((r) => r.name)
    const lista = colunas.map((c) => `"${c}"`).join(', ')
    await sql.raw(`INSERT INTO "${tabela}" (${lista}) SELECT ${lista} FROM "arq_${tabela}" WHERE arq_exclusao_id = ${exclusaoId}`).execute(trx)
    await sql.raw(`DELETE FROM "arq_${tabela}" WHERE arq_exclusao_id = ${exclusaoId}`).execute(trx)
  }
}

async function registrarHistorico(trx: Transaction<Database>, exclusaoId: number, acao: string, detalhe: unknown, quando: string): Promise<void> {
  await trx.insertInto('documento_exclusao_historico').values({ exclusao_id: exclusaoId, acao, detalhe_json: JSON.stringify(detalhe), alterado_em: quando }).execute()
}

export interface ResultadoExclusaoDocumento {
  exclusaoId: number
  modo: ModoExclusao
  previa: PreviaExclusaoDocumento
  /** Pedido de remoção da cópia cifrada (modo definitiva, cópia removível) — quem tem o diretório de retenção executa DEPOIS do commit. */
  removerCopia: boolean
}

export async function excluirDocumento(db: Kysely<Database>, args: { documentoFisicoId: string; modo: ModoExclusao; chaveSolicitacao: string }): Promise<ResultadoExclusaoDocumento> {
  return db.transaction().execute(async (trx) => {
    const reutilizada = await trx.selectFrom('documento_exclusao').select('id').where('chave_solicitacao', '=', args.chaveSolicitacao).executeTakeFirst()
    if (reutilizada) throw new ExclusaoDocumentoRecusadaError('chave-reutilizada')
    const previa = await previaExclusaoDocumento(trx, args.documentoFisicoId)
    if (previa.bloqueio) throw new ExclusaoDocumentoRecusadaError(previa.bloqueio)

    const quando = agora()
    // Documento reimportado depois de uma exclusão anterior: a geração antiga já foi substituída. O índice permite uma única exclusão 'ativa' por documento, então a anterior
    // é encerrada como 'revertida' com o motivo explícito na trilha (não pode mais ser desfeita: o documento voltou a existir como uma geração nova) e some da lista.
    for (const antiga of await trx.selectFrom('documento_exclusao').select('id').where('documento_fisico_id', '=', args.documentoFisicoId).where('estado', '=', 'ativa').execute()) {
      await trx.updateTable('documento_exclusao').set({ estado: 'revertida', revertido_em: quando }).where('id', '=', antiga.id).execute()
      await registrarHistorico(trx, antiga.id, 'reverter', { motivo: MOTIVO_SUBSTITUIDA }, quando)
    }
    const ativos = await processamentosAtivos(trx, args.documentoFisicoId)
    const entidades = await entidadesDosProcessamentos(trx, ativos.map((p) => p.id))
    const entidadeIds = entidades.map((e) => e.id)
    const removerCopia = args.modo === 'definitiva' && previa.copiaRemovivel
    const inserida = await trx
      .insertInto('documento_exclusao')
      .values({
        documento_fisico_id: args.documentoFisicoId,
        modo: args.modo,
        estado: 'ativa',
        previa_json: JSON.stringify(previa),
        processamentos_json: JSON.stringify(ativos.map((p) => ({ id: p.id, versao: p.processamento_versao }))),
        copia_removida: removerCopia ? 1 : 0,
        chave_solicitacao: args.chaveSolicitacao,
        criado_em: quando
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    const exclusaoId = inserida.id
    await registrarHistorico(trx, exclusaoId, 'excluir', { modo: args.modo, lancamentos: previa.lancamentos }, quando)

    // 1) cadeia do documento: processamentos (chave liberada) e entidades
    for (const p of ativos) {
      await trx.updateTable('documento_processamento').set({ excluido_em: quando, processamento_versao: -p.id }).where('id', '=', p.id).execute()
    }
    if (entidadeIds.length > 0) await trx.updateTable('entidade_definitiva').set({ excluida_em: quando }).where('id', 'in', entidadeIds).execute()

    // 2) regras aprendidas: a evidência deste documento deixa de valer; sem outra evidência, a regra fica desativada (com histórico)
    if (entidadeIds.length > 0) {
      const evid = await trx.selectFrom('regra_aprendida_classificacao_transacao_evidencia').select(['id', 'regra_id']).where('vigente', '=', 1).where('entidade_definitiva_id', 'in', entidadeIds).execute()
      const porRegra = new Map<number, number[]>()
      for (const e of evid) porRegra.set(e.regra_id, [...(porRegra.get(e.regra_id) ?? []), e.id])
      for (const [regraId, evidenciaIds] of porRegra) {
        await trx.updateTable('regra_aprendida_classificacao_transacao_evidencia').set({ vigente: 0, superada_em: quando }).where('id', 'in', evidenciaIds).execute()
        const restantes = await trx.selectFrom('regra_aprendida_classificacao_transacao_evidencia').select('id').where('regra_id', '=', regraId).where('vigente', '=', 1).execute()
        let statusAnterior: string | null = null
        if (restantes.length === 0) {
          const regra = await trx.selectFrom('regra_aprendida_classificacao_transacao').selectAll().where('id', '=', regraId).executeTakeFirstOrThrow()
          if (regra.status !== 'desativada') {
            statusAnterior = regra.status
            await trx.updateTable('regra_aprendida_classificacao_transacao').set({ status: 'desativada', motivo_suspensao: null, versao: regra.versao + 1, atualizado_em: quando }).where('id', '=', regraId).execute()
            await trx
              .insertInto('regra_aprendida_classificacao_transacao_historico')
              .values({
                regra_id: regraId, efeito: 'exclusao-documento', status_anterior: regra.status, status_novo: 'desativada',
                categoria_anterior: regra.categoria, subcategoria_anterior: regra.subcategoria, tipo_economico_anterior: regra.tipo_economico,
                categoria_novo: regra.categoria, subcategoria_novo: regra.subcategoria, tipo_economico_novo: regra.tipo_economico,
                correcoes_anterior: regra.correcoes, correcoes_novo: regra.correcoes, origem_entidade_definitiva_id: null, alterado_em: quando
              })
              .execute()
          }
        }
        await registrarHistorico(trx, exclusaoId, 'desativar-regra', { regraId, evidenciaIds, statusAnterior, restantes: restantes.length }, quando)
      }
    }

    // 2b) regras de compras de terceiros: mesma política (evidência deste documento deixa de valer; sem outra, a regra é desativada com histórico)
    if (entidadeIds.length > 0) {
      const tab = trx as unknown as Kysely<Record<string, Record<string, unknown>>>
      const evidT = await tab.selectFrom('regra_terceiros_evidencia').select(['id', 'regra_id']).where('vigente', '=', 1).where('entidade_definitiva_id', 'in', entidadeIds).execute()
      const porRegraT = new Map<number, number[]>()
      for (const e of evidT) porRegraT.set(e['regra_id'] as number, [...(porRegraT.get(e['regra_id'] as number) ?? []), e['id'] as number])
      for (const [regraId, evidenciaIds] of porRegraT) {
        await tab.updateTable('regra_terceiros_evidencia').set({ vigente: 0, superada_em: quando }).where('id', 'in', evidenciaIds).execute()
        const restantes = await tab.selectFrom('regra_terceiros_evidencia').select('id').where('regra_id', '=', regraId).where('vigente', '=', 1).execute()
        let statusAnterior: string | null = null
        if (restantes.length === 0) {
          const regra = await obterRegraTerceirosPorId(trx, regraId)
          if (regra !== null && regra.status !== 'desativada') {
            statusAnterior = regra.status
            await atualizarRegraTerceiros(trx, regraId, { status: 'desativada' }, { efeito: 'exclusao-documento', origemEntidadeId: null })
          }
        }
        await registrarHistorico(trx, exclusaoId, 'desativar-regra-terceiros', { regraId, evidenciaIds, statusAnterior, restantes: restantes.length }, quando)
      }
    }

    // 3) estado derivado por documento: arquivado (não é apagado) e fora do estado ativo
    const arquivado = await arquivarEstado(trx, exclusaoId, args.documentoFisicoId)
    if (Object.keys(arquivado).length > 0) await registrarHistorico(trx, exclusaoId, 'arquivar-estado', arquivado, quando)
    // 3b) revisão por imagem (OCR): arquivada junto, para que reimportar o mesmo arquivo recomece do zero e a exclusão possa ser desfeita
    const arquivadoOcr = await arquivarOcr(trx, exclusaoId, args.documentoFisicoId)
    // a trilha só aceita as ações já previstas (CHECK da tabela, sem migration nova): o OCR entra como 'arquivar-estado' com a marca `ocr`
    if (Object.keys(arquivadoOcr).length > 0) await registrarHistorico(trx, exclusaoId, 'arquivar-estado', { ocr: arquivadoOcr }, quando)

    // 4) decisões de vigência/correspondência que citam o documento: invalidadas (a pessoa decide de novo, se quiser)
    for (const d of await decisoesDeVigenciaQueCitam(trx, args.documentoFisicoId)) {
      await sql`UPDATE ${sql.table(d.tabela)} SET estado = 'invalidada', motivo_estado = 'documento-excluido', atualizado_em = ${quando} WHERE id = ${d.id}`.execute(trx)
      if (d.tabela === 'fatura_vigencia_decisao') {
        await trx.insertInto('fatura_vigencia_decisao_historico' as never).values({ decisao_id: d.id, estado_anterior: 'ativa', estado_novo: 'invalidada', motivo: 'documento-excluido', alterado_em: quando } as never).execute()
      }
      await registrarHistorico(trx, exclusaoId, 'invalidar-decisao', d, quando)
    }

    // 5) conciliações de pagamento que apontavam para esta fatura: revogadas (o pagamento permanece no extrato)
    const vinculos = await trx.selectFrom('pagamento_fatura_vinculo').selectAll().where('fatura_documento_id', '=', args.documentoFisicoId).where('estado', '=', 'ativa').execute()
    for (const v of vinculos) {
      await trx.updateTable('pagamento_fatura_vinculo').set({ estado: 'revogada', versao: v.versao + 1, atualizado_em: quando }).where('entidade_definitiva_id', '=', v.entidade_definitiva_id).execute()
      await trx
        .insertInto('pagamento_fatura_vinculo_historico')
        .values({
          entidade_definitiva_id: v.entidade_definitiva_id, decisao_anterior: v.decisao, fatura_anterior: v.fatura_documento_id, estado_anterior: v.estado,
          decisao_nova: v.decisao, fatura_nova: v.fatura_documento_id, estado_novo: 'revogada', chave_solicitacao: `exclusao-${exclusaoId}-pag-${v.entidade_definitiva_id}`, alterado_em: quando
        })
        .execute()
      await registrarHistorico(trx, exclusaoId, 'revogar-vinculo', { pagamento: v.entidade_definitiva_id }, quando)
    }
    return { exclusaoId, modo: args.modo, previa, removerCopia }
  })
}

export async function listarExclusoes(db: Db): Promise<Array<{ id: number; documentoFisicoId: string; nomeArquivo: string | null; modo: ModoExclusao; estado: 'ativa' | 'revertida'; criadoEm: string; podeReverter: boolean; lancamentos: number }>> {
  const linhas = await db.selectFrom('documento_exclusao').selectAll().orderBy('id', 'desc').execute()
  const substituidas = new Set(
    (await db.selectFrom('documento_exclusao_historico').select(['exclusao_id', 'detalhe_json']).where('acao', '=', 'reverter').execute()).filter((h) => h.detalhe_json.includes(MOTIVO_SUBSTITUIDA)).map((h) => h.exclusao_id)
  )
  const saida = []
  for (const l of linhas) {
    if (substituidas.has(l.id)) continue // geração antiga já substituída: não é mais uma exclusão desfeita pela pessoa nem acionável
    const previa = JSON.parse(l.previa_json) as PreviaExclusaoDocumento
    saida.push({
      id: l.id, documentoFisicoId: l.documento_fisico_id, nomeArquivo: previa.nomeArquivo, modo: l.modo, estado: l.estado, criadoEm: l.criado_em,
      podeReverter: l.estado === 'ativa' && l.modo === 'reimportar' && l.copia_removida === 0 && (await processamentosAtivos(db, l.documento_fisico_id)).length === 0 && (await resumoLeituraImagem(db, l.documento_fisico_id)) === null,
      lancamentos: previa.lancamentos
    })
  }
  return saida
}

/** Desfaz a exclusão — só no modo "reimportar", sem cópia removida e enquanto o documento NÃO foi reimportado (reverter depois duplicaria a fatura). */
export async function reverterExclusao(db: Kysely<Database>, exclusaoId: number): Promise<{ restauradas: number }> {
  return db.transaction().execute(async (trx) => {
    const ex = await trx.selectFrom('documento_exclusao').selectAll().where('id', '=', exclusaoId).executeTakeFirst()
    if (!ex || ex.estado !== 'ativa') throw new ExclusaoDocumentoRecusadaError('exclusao-inexistente')
    if (ex.modo !== 'reimportar' || ex.copia_removida === 1) throw new ExclusaoDocumentoRecusadaError('nao-reversivel')
    if ((await processamentosAtivos(trx, ex.documento_fisico_id)).length > 0 || (await resumoLeituraImagem(trx, ex.documento_fisico_id)) !== null) throw new ExclusaoDocumentoRecusadaError('reimportado')

    const quando = agora()
    const processamentos = JSON.parse(ex.processamentos_json) as Array<{ id: number; versao: number }>
    for (const p of processamentos) await trx.updateTable('documento_processamento').set({ excluido_em: null, processamento_versao: p.versao }).where('id', '=', p.id).execute()
    const entidades = await entidadesDosProcessamentos(trx, processamentos.map((p) => p.id))
    if (entidades.length > 0) await trx.updateTable('entidade_definitiva').set({ excluida_em: null }).where('id', 'in', entidades.map((e) => e.id)).execute()
    await restaurarEstado(trx, exclusaoId)
    await restaurarOcr(trx, exclusaoId)

    // regras: devolve a evidência e o status que a exclusão tirou (só o que esta exclusão mudou)
    const desativacoes = await trx.selectFrom('documento_exclusao_historico').select('detalhe_json').where('exclusao_id', '=', exclusaoId).where('acao', '=', 'desativar-regra').execute()
    for (const h of desativacoes) {
      const d = JSON.parse(h.detalhe_json) as { regraId: number; evidenciaIds: number[]; statusAnterior: string | null }
      await trx.updateTable('regra_aprendida_classificacao_transacao_evidencia').set({ vigente: 1, superada_em: null }).where('id', 'in', d.evidenciaIds).execute()
      if (d.statusAnterior) {
        const regra = await trx.selectFrom('regra_aprendida_classificacao_transacao').selectAll().where('id', '=', d.regraId).executeTakeFirstOrThrow()
        if (regra.status === 'desativada') {
          await trx.updateTable('regra_aprendida_classificacao_transacao').set({ status: d.statusAnterior as 'candidata' | 'ativa' | 'suspensa', versao: regra.versao + 1, atualizado_em: quando }).where('id', '=', d.regraId).execute()
          await trx
            .insertInto('regra_aprendida_classificacao_transacao_historico')
            .values({
              regra_id: d.regraId, efeito: 'reversao-exclusao-documento', status_anterior: 'desativada', status_novo: d.statusAnterior,
              categoria_anterior: regra.categoria, subcategoria_anterior: regra.subcategoria, tipo_economico_anterior: regra.tipo_economico,
              categoria_novo: regra.categoria, subcategoria_novo: regra.subcategoria, tipo_economico_novo: regra.tipo_economico,
              correcoes_anterior: regra.correcoes, correcoes_novo: regra.correcoes, origem_entidade_definitiva_id: null, alterado_em: quando
            })
            .execute()
        }
      }
    }
    const desativacoesT = await trx.selectFrom('documento_exclusao_historico').select('detalhe_json').where('exclusao_id', '=', exclusaoId).where('acao', '=', 'desativar-regra-terceiros').execute()
    for (const h of desativacoesT) {
      const d = JSON.parse(h.detalhe_json) as { regraId: number; evidenciaIds: number[]; statusAnterior: string | null }
      await (trx as unknown as Kysely<Record<string, Record<string, unknown>>>).updateTable('regra_terceiros_evidencia').set({ vigente: 1, superada_em: null }).where('id', 'in', d.evidenciaIds).execute()
      if (d.statusAnterior) {
        const regra = await obterRegraTerceirosPorId(trx, d.regraId)
        if (regra !== null && regra.status === 'desativada') await atualizarRegraTerceiros(trx, d.regraId, { status: d.statusAnterior as 'ativa' | 'candidata' | 'suspensa' }, { efeito: 'reversao-exclusao-documento', origemEntidadeId: null })
      }
    }
    await trx.updateTable('documento_exclusao').set({ estado: 'revertida', revertido_em: quando }).where('id', '=', exclusaoId).execute()
    await registrarHistorico(trx, exclusaoId, 'reverter', { restauradas: entidades.length }, quando)
    return { restauradas: entidades.length }
  })
}
