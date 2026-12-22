import { sql, type Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { decidirIdentificacaoAtivos, lerNomeAtivos, sugerirTitularAtivos, type DecisaoIdentificacaoAtivos, type EvidenciaXp } from '../domain/identificacao-ativos.js'
import { declararCompetencia, obterCompetenciaDeclarada } from '../persistence/repositorio-competencia.js'
import { listarFontesVinculaveis, removerTitularidade, vincularTitularidade } from '../persistence/repositorio-titularidade.js'
import type { AtivoDivergenteIpc, AtivosSemTitularIpc } from './ipc-contract.js'

/**
 * Orquestra a identificação automática de titular e mês das planilhas "Ativos" (regra pura em `domain/identificacao-ativos.ts`).
 *
 * Usa os MESMOS caminhos da decisão humana (`declararCompetencia`, `vincularTitularidade`): histórico, versão e reavaliação das posições idênticos, e tudo o que lê
 * titular/mês enxerga a identificação sem caso especial. A origem fica registrada em `identificacao_automatica_ativos` (evidência XP, ano/mês, data).
 *
 * Nunca sobrescreve a pessoa: o campo que ela decidiu (inclusive titular removido) não é tocado, e o outro campo só é preenchido quando a evidência concorda com o decidido
 * documento já identificado automaticamente uma vez não é reidentificado (se a pessoa remover ou trocar depois, a escolha dela vale). Conflito entre o declarado e a evidência não decide nada. Idempotente e
 * independente da ordem de importação: roda depois de cada documento e reavalia os Ativos que ainda esperam um XP correspondente.
 */
export type SituacaoIdentificacao =
  | 'identificado'
  | 'ja-identificado'
  | 'decisao-humana-preservada'
  | 'conflito-com-declaracao'
  | DecisaoIdentificacaoAtivos['tipo']

export interface ResultadoIdentificacaoAtivos {
  documentosAvaliados: number
  identificados: number
  situacoes: Array<{ documentoFisicoId: string; situacao: SituacaoIdentificacao }>
}

async function evidenciasXp(db: Kysely<Database>): Promise<{ evidencias: EvidenciaXp[]; documentoPorTitularData: Map<string, string> }> {
  const linhas = (
    await sql<{ doc: string; payload: string }>`
      SELECT dp.documento_fisico_id AS doc, ip.payload_json AS payload
      FROM item_proposto ip
      JOIN registro_extraido re ON re.id = ip.registro_extraido_id
      JOIN documento_processamento dp ON dp.id = re.processamento_id
      WHERE ip.tipo = 'posicao-xp' AND dp.excluido_em IS NULL
    `.execute(db)
  ).rows
  const evidencias: EvidenciaXp[] = []
  const documentoPorTitularData = new Map<string, string>()
  for (const l of linhas) {
    const p = JSON.parse(l.payload) as { titularObservado?: unknown; dataPosicao?: unknown }
    if (typeof p.titularObservado !== 'string' || typeof p.dataPosicao !== 'string' || p.titularObservado.trim() === '') continue
    evidencias.push({ titularObservado: p.titularObservado, dataPosicao: p.dataPosicao })
    documentoPorTitularData.set(`${p.titularObservado.trim().replace(/\s+/g, ' ')}|${p.dataPosicao}`, l.doc)
  }
  return { evidencias, documentoPorTitularData }
}

async function documentosAtivos(db: Kysely<Database>): Promise<Array<{ id: string; nome: string | null }>> {
  return (
    await sql<{ id: string; nome: string | null }>`
      SELECT DISTINCT df.id AS id, df.nome_arquivo_original AS nome
      FROM item_proposto ip
      JOIN registro_extraido re ON re.id = ip.registro_extraido_id
      JOIN documento_processamento dp ON dp.id = re.processamento_id
      JOIN documento_fisico df ON df.id = dp.documento_fisico_id
      WHERE ip.tipo = 'posicao-ativos' AND dp.excluido_em IS NULL
      ORDER BY df.id
    `.execute(db)
  ).rows
}

/**
 * O que a pessoa informou contradiz a posição XP. Nada é corrigido sozinho: a divergência fica visível, com os dois valores, até a pessoa usar o mês do XP ou
 * manter o que informou. "Manter" vale para ESTES valores; se o informado ou a evidência mudar, a divergência volta a aparecer.
 */
export async function listarDivergenciasAtivos(db: Kysely<Database>): Promise<AtivoDivergenteIpc[]> {
  const ativos = await documentosAtivos(db)
  if (ativos.length === 0) return []
  const automaticos = new Set((await sql<{ id: string }>`SELECT documento_fisico_id AS id FROM identificacao_automatica_ativos`.execute(db)).rows.map((r) => r.id))
  const aceitos = new Map((await db.selectFrom('ativos_conflito_aceito').selectAll().execute()).map((a) => [a.documento_fisico_id, a]))
  const { evidencias } = await evidenciasXp(db)
  const fontes = await listarFontesVinculaveis(db)
  const lista: AtivoDivergenteIpc[] = []
  for (const doc of ativos) {
    if (automaticos.has(doc.id)) continue
    const decisao = decidirIdentificacaoAtivos(lerNomeAtivos(doc.nome), evidencias)
    if (decisao.tipo !== 'identificado') continue
    const fonte = fontes.find((f) => f.referenciaDocumentoId === doc.id && f.escopo === 'documento')
    if (!fonte) continue
    const competencia = await obterCompetenciaDeclarada(db, doc.id)
    const titularDiverge = fonte.versao > 0 && fonte.titular !== null && fonte.titular !== decisao.titular
    const mesDiverge = competencia !== null && (competencia.ano !== decisao.ano || competencia.mes !== decisao.mes)
    if (!titularDiverge && !mesDiverge) continue
    const aceito = aceitos.get(doc.id)
    if (aceito && aceito.ano_informado === (competencia?.ano ?? null) && aceito.mes_informado === (competencia?.mes ?? null) && aceito.titular_informado === fonte.titular && aceito.ano_evidencia === decisao.ano && aceito.mes_evidencia === decisao.mes && aceito.titular_evidencia === decisao.titular) continue
    lista.push({
      documentoFisicoId: doc.id,
      nomeArquivo: doc.nome,
      mesInformado: competencia ? { ano: competencia.ano, mes: competencia.mes } : null,
      titularInformado: fonte.titular,
      mesEvidencia: { ano: decisao.ano, mes: decisao.mes },
      titularEvidencia: decisao.titular,
      podeUsarEvidencia: mesDiverge && !titularDiverge
    })
  }
  return lista
}

/** Carteira Ativos com mês conhecido e sem titular. O valor fica fora do patrimônio do titular e isso precisa aparecer como pendência. */
export async function obterAtivosSemTitular(db: Kysely<Database>): Promise<AtivosSemTitularIpc> {
  try {
    const fontes = (await listarFontesVinculaveis(db)).filter((f) => f.origem === 'Ativos' && f.escopo === 'documento' && f.titular === null)
    const documentos: Extract<AtivosSemTitularIpc, { estado: 'ok' }>['documentos'] = []
    const conhecidos = fontes.length === 0 ? [] : [...(await listarFontesVinculaveis(db)).flatMap((f) => (f.titular === null ? [] : [f.titular])), ...(await evidenciasXp(db)).evidencias.map((e) => e.titularObservado)]
    for (const f of fontes) {
      const c = await obterCompetenciaDeclarada(db, f.referenciaDocumentoId)
      if (!c) continue
      const nomeArquivo = f.documentos[0]?.nome ?? null
      // Titular removido pela pessoa (versão > 0) nunca é sugerido de volta.
      const sugestao = f.versao === 0 ? sugerirTitularAtivos(lerNomeAtivos(nomeArquivo), conhecidos) : null
      documentos.push({ documentoFisicoId: f.referenciaDocumentoId, nomeArquivo, mes: { ano: c.ano, mes: c.mes }, posicoes: f.quantidadePosicoes, ...(sugestao ? { sugestaoTitular: sugestao } : {}) })
    }
    return { estado: 'ok', documentos }
  } catch {
    console.error('[aureon] não foi possível listar as carteiras sem titular.')
    return { estado: 'erro' }
  }
}

/** Decisão humana sobre a divergência. Só age sobre uma divergência ainda vigente; qualquer outro caso não muda nada. */
export async function resolverDivergenciaAtivos(db: Kysely<Database>, documentoFisicoId: string, resolucao: 'usar-evidencia' | 'manter', agora: Date = new Date()): Promise<{ aplicado: boolean }> {
  const d = (await listarDivergenciasAtivos(db)).find((x) => x.documentoFisicoId === documentoFisicoId)
  if (!d) return { aplicado: false }
  if (resolucao === 'manter') {
    const valores = { ano_informado: d.mesInformado?.ano ?? null, mes_informado: d.mesInformado?.mes ?? null, titular_informado: d.titularInformado, ano_evidencia: d.mesEvidencia.ano, mes_evidencia: d.mesEvidencia.mes, titular_evidencia: d.titularEvidencia, aceito_em: agora.toISOString() }
    await db.insertInto('ativos_conflito_aceito').values({ documento_fisico_id: documentoFisicoId, ...valores }).onConflict((oc) => oc.column('documento_fisico_id').doUpdateSet(valores)).execute()
    return { aplicado: true }
  }
  if (!d.podeUsarEvidencia) return { aplicado: false }
  const atual = await obterCompetenciaDeclarada(db, documentoFisicoId)
  if (!atual) return { aplicado: false }
  const r = await declararCompetencia(db, documentoFisicoId, atual.versao, d.mesEvidencia)
  if (!r.sucesso) return { aplicado: false }
  await identificarAtivosAutomaticamente(db) // com o mês igual ao do XP, o titular ainda livre é vinculado pelo caminho normal
  return { aplicado: true }
}

export async function identificarAtivosAutomaticamente(db: Kysely<Database>): Promise<ResultadoIdentificacaoAtivos> {
  const resultado: ResultadoIdentificacaoAtivos = { documentosAvaliados: 0, identificados: 0, situacoes: [] }
  const ativos = await documentosAtivos(db)
  if (ativos.length === 0) return resultado
  const jaFeitos = new Set((await sql<{ id: string }>`SELECT documento_fisico_id AS id FROM identificacao_automatica_ativos`.execute(db)).rows.map((r) => r.id))
  const { evidencias, documentoPorTitularData } = await evidenciasXp(db)
  const fontes = await listarFontesVinculaveis(db)

  for (const doc of ativos) {
    resultado.documentosAvaliados++
    const registrar = (situacao: SituacaoIdentificacao) => resultado.situacoes.push({ documentoFisicoId: doc.id, situacao })
    if (jaFeitos.has(doc.id)) {
      registrar('ja-identificado')
      continue
    }
    const decisao = decidirIdentificacaoAtivos(lerNomeAtivos(doc.nome), evidencias)
    if (decisao.tipo !== 'identificado') {
      registrar(decisao.tipo)
      continue
    }
    const fonte = fontes.find((f) => f.referenciaDocumentoId === doc.id && f.escopo === 'documento')
    const competencia = await obterCompetenciaDeclarada(db, doc.id)
    if (!fonte) {
      registrar('decisao-humana-preservada')
      continue
    }
    // A decisão da pessoa vale no CAMPO decidido. Evidência que contradiz qualquer campo decidido não preenche o outro.
    const titularTocado = fonte.versao > 0
    const mesTocado = competencia !== null
    if (titularTocado && fonte.titular === null) {
      registrar('decisao-humana-preservada') // a pessoa removeu o titular: a evidência desse titular não vale mais para este documento
      continue
    }
    if ((titularTocado && fonte.titular !== decisao.titular) || (mesTocado && (competencia.ano !== decisao.ano || competencia.mes !== decisao.mes))) {
      registrar('conflito-com-declaracao')
      continue
    }
    if (titularTocado && mesTocado) {
      registrar('decisao-humana-preservada')
      continue
    }
    if (!titularTocado) {
      const vinculo = await vincularTitularidade(db, { itens: [{ documentoFisicoId: doc.id, versaoEsperada: 0 }], titular: decisao.titular, confirmado: true })
      if (!vinculo.sucesso) {
        registrar('decisao-humana-preservada')
        continue
      }
    }
    if (mesTocado) {
      // O mês é da pessoa: sem registro de identificação automática, para ele continuar aparecendo como "informado por você".
      resultado.identificados++
      registrar('identificado')
      continue
    }
    const periodo = await declararCompetencia(db, doc.id, 0, { ano: decisao.ano, mes: decisao.mes })
    if (!periodo.sucesso) {
      // Nada de metade: sem o mês, o titular vinculado AGORA é desfeito (o documento volta a esperar a pessoa). Titular escolhido pela pessoa nunca é tocado.
      if (!titularTocado) {
        const fonteAtual = (await listarFontesVinculaveis(db)).find((f) => f.referenciaDocumentoId === doc.id && f.escopo === 'documento')
        if (fonteAtual) await removerTitularidade(db, { itens: [{ documentoFisicoId: doc.id, versaoEsperada: fonteAtual.versao }], confirmado: true })
      }
      registrar('decisao-humana-preservada')
      continue
    }
    const xpDoc = [...documentoPorTitularData].find(([k]) => k === `${decisao.titular}|${decisao.ano}-${String(decisao.mes).padStart(2, '0')}-${String(lerNomeAtivos(doc.nome)!.dia).padStart(2, '0')}`)?.[1] ?? null
    await db
      .insertInto('identificacao_automatica_ativos')
      .values({ documento_fisico_id: doc.id, titular: decisao.titular, ano: decisao.ano, mes: decisao.mes, xp_documento_id: xpDoc, regra_versao: 1, identificado_em: new Date().toISOString() })
      .onConflict((oc) => oc.column('documento_fisico_id').doNothing())
      .execute()
    resultado.identificados++
    registrar('identificado')
  }
  return resultado
}
