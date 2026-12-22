import { sql, type Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { lerPdfSemSenha } from '../ingestion/pdf-texto.js'
import { extrairFaturaSantander } from '../ingestion/santander-fatura/extrair.js'
import { chaveDeProvenancia } from '../ingestion/santander-fatura/prova-cartao.js'
import type { RegistroExtraidoFaturaSantander } from '../domain/registro-extraido.js'

/**
 * Correção AUDITADA e ESTREITA do cartão/titular de lançamentos de fatura Santander que já estão gravados (e podem estar promovidos e classificados) com a
 * atribuição antiga, por coluna. A atribuição certa é a ordem de leitura, provada pelo "VALOR TOTAL" impresso de cada cartão (`prova-cartao.ts`).
 *
 * Por que ESTA forma e não um reprocessamento: reprocessar criaria um 2º processamento do mesmo documento (revisão e promoção leriam os dois) e, como o cartão
 * entra na identidade financeira (`chaveDoFato`), o fato corrigido pareceria outro fato. Aqui NÃO nasce registro, item, entidade nem classificação: o que já
 * existe é corrigido no lugar, só em `cartaoObservado`/`titularObservado`, e cada correção fica registrada (antes, depois, evidência, data).
 *
 * Só corrige quando TODAS as provas coincidem:
 *  - a nova extração (dos bytes retidos) tem o MESMO lançamento naquela posição do documento (página, coluna, linha, data, descrição, valor e parcela);
 *  - o bloco do cartão fecha com o VALOR TOTAL impresso (`subtotalDoCartao = conferido`) e a prova mudou o cartão em relação à coluna;
 *  - o item gravado tem exatamente o cartão/titular que a regra por coluna atribuía (nunca sobrescreve um valor que outra coisa tenha definido).
 *
 * Nunca toca: valor, data, descrição, parcela, natureza, classificação, decisão manual, aprendizado, competência, documento retido ou original. Fatura
 * incorporada por revisão humana (o cartão foi DECIDIDO pela pessoa) e linha com decisão de revisão ficam como estão. Idempotente: depois de corrigido, o item
 * já tem o cartão provado e deixa de ser candidato.
 */
export type MotivoNaoCorrigido = 'revisao-humana' | 'bytes-indisponiveis' | 'documento-ilegivel' | 'extracao-falhou' | 'sem-prova'

export interface DocumentoSemCorrecao {
  documentoFisicoId: string
  motivo: MotivoNaoCorrigido
}

export interface ItemACorrigir {
  documentoFisicoId: string
  registroExtraidoId: number
  itemPropostoId: number
  entidadeDefinitivaId: number | null
  cartaoAntes: string | null
  titularAntes: string | null
  cartaoDepois: string
  titularDepois: string | null
}

export interface ResultadoCorrecaoCartaoSantander {
  aplicada: boolean
  documentosAvaliados: number
  documentosSemCorrecao: DocumentoSemCorrecao[]
  /** Itens cujo cartão a prova corrige (prévia) ou corrigiu (aplicada). */
  itens: ItemACorrigir[]
  /** Itens com cartão/titular diferente do que a coluna atribuía (outra origem): preservados, nunca corrigidos. */
  itensPreservadosPorDivergenciaDeOrigem: number
  /** Regras de terceiros cuja evidência inclui um item corrigido: nada é reescrito; a regra é re-ensinada pela pessoa se precisar (chave inclui o cartão). */
  regrasDeTerceirosComEvidenciaCorrigida: number
}

export interface OpcoesCorrecaoCartaoSantander {
  /** Bytes originais retidos do documento (decifrados pelo chamador). `null` quando indisponíveis. */
  lerBytes: (documentoFisicoId: string) => Uint8Array | null | Promise<Uint8Array | null>
  /** `false` (padrão): só a prévia, nada é gravado. */
  aplicar?: boolean
  agora?: () => Date
}

interface LinhaGravada {
  registroId: number
  provenanciaJson: string
  payloadRegistro: string
  itemId: number
  payloadItem: string
  entidadeId: number | null
  temDecisao: number
}

function parse<T>(json: string): T {
  return JSON.parse(json) as T
}

const mesmoLancamento = (gravado: Record<string, unknown>, novo: RegistroExtraidoFaturaSantander): boolean =>
  gravado['dataOriginal'] === novo.dataOriginal &&
  gravado['descricaoOriginal'] === novo.descricaoOriginal &&
  gravado['valorReais'] === novo.valorReais &&
  JSON.stringify(gravado['parcela'] ?? null) === JSON.stringify(novo.parcela)

export async function corrigirAtribuicaoCartaoSantanderHistorica(db: Kysely<Database>, opcoes: OpcoesCorrecaoCartaoSantander): Promise<ResultadoCorrecaoCartaoSantander> {
  const aplicar = opcoes.aplicar === true
  const documentos = (
    await db
      .selectFrom('documento_processamento')
      .select('documento_fisico_id as id')
      .where('formato', '=', 'santander-fatura')
      .where('capacidade', '=', 'unica')
      .where('excluido_em', 'is', null)
      .groupBy('documento_fisico_id')
      .orderBy('documento_fisico_id')
      .execute()
  ).map((d) => d.id)
  const incorporados = new Set((await db.selectFrom('santander_revisao_promocao').select('documento_fisico_id').execute()).map((d) => d.documento_fisico_id))

  const resultado: ResultadoCorrecaoCartaoSantander = {
    aplicada: aplicar,
    documentosAvaliados: documentos.length,
    documentosSemCorrecao: [],
    itens: [],
    itensPreservadosPorDivergenciaDeOrigem: 0,
    regrasDeTerceirosComEvidenciaCorrigida: 0
  }

  for (const documentoFisicoId of documentos) {
    if (incorporados.has(documentoFisicoId)) {
      resultado.documentosSemCorrecao.push({ documentoFisicoId, motivo: 'revisao-humana' })
      continue
    }
    const bytes = await opcoes.lerBytes(documentoFisicoId)
    if (bytes === null) {
      resultado.documentosSemCorrecao.push({ documentoFisicoId, motivo: 'bytes-indisponiveis' })
      continue
    }
    const leitura = await lerPdfSemSenha(bytes)
    if (!leitura.aberto) {
      resultado.documentosSemCorrecao.push({ documentoFisicoId, motivo: 'documento-ilegivel' })
      continue
    }
    let novos: RegistroExtraidoFaturaSantander[]
    try {
      novos = extrairFaturaSantander(bytes, leitura.paginas).registros
    } catch {
      resultado.documentosSemCorrecao.push({ documentoFisicoId, motivo: 'extracao-falhou' })
      continue
    }
    const porPosicao = new Map(novos.map((r) => [chaveDeProvenancia(r.provenancia), r]))

    const gravadas = (await sql<{ registroId: number; provenanciaJson: string; payloadRegistro: string; itemId: number; payloadItem: string; entidadeId: number | null; temDecisao: number }>`
      SELECT re.id AS registroId, re.provenancia_json AS provenanciaJson, re.payload_json AS payloadRegistro,
             ip.id AS itemId, ip.payload_json AS payloadItem, ed.id AS entidadeId,
             EXISTS (SELECT 1 FROM santander_revisao_decisao d WHERE d.registro_extraido_id = re.id) AS temDecisao
      FROM registro_extraido re
      JOIN documento_processamento dp ON dp.id = re.processamento_id
      JOIN item_proposto ip ON ip.registro_extraido_id = re.id AND ip.tipo = 'lancamento-fatura-santander'
      LEFT JOIN entidade_definitiva ed ON ed.item_proposto_id = ip.id
      WHERE dp.documento_fisico_id = ${documentoFisicoId} AND dp.formato = 'santander-fatura' AND dp.excluido_em IS NULL
        AND re.tipo = 'santander-fatura-lancamento'
      ORDER BY re.id
    `.execute(db)).rows as LinhaGravada[]

    let corrigiuAlgo = false
    for (const g of gravadas) {
      const prov = parse<{ pagina: number; coluna: 'esquerda' | 'direita'; indiceLinha: number; regiaoImagem?: unknown }>(g.provenanciaJson)
      if (prov.regiaoImagem !== undefined) continue // linha vista só na imagem: nunca é a posição de uma linha de texto
      const novo = porPosicao.get(chaveDeProvenancia(prov))
      if (!novo || novo.subtotalDoCartao !== 'conferido' || novo.cartaoPorColuna === undefined) continue
      if (!mesmoLancamento(parse<Record<string, unknown>>(g.payloadRegistro), novo)) continue
      if (g.temDecisao === 1) continue // decisão humana sobre a linha: preservada
      const item = parse<Record<string, unknown>>(g.payloadItem)
      if (item['cartaoObservado'] === novo.cartaoObservado) continue // já está corrigido
      if (item['cartaoObservado'] !== novo.cartaoPorColuna || (item['titularObservado'] ?? null) !== (novo.titularPorColuna ?? null)) {
        resultado.itensPreservadosPorDivergenciaDeOrigem++
        continue
      }
      corrigiuAlgo = true
      resultado.itens.push({
        documentoFisicoId,
        registroExtraidoId: g.registroId,
        itemPropostoId: g.itemId,
        entidadeDefinitivaId: g.entidadeId,
        cartaoAntes: (item['cartaoObservado'] as string | null) ?? null,
        titularAntes: (item['titularObservado'] as string | null) ?? null,
        cartaoDepois: novo.cartaoObservado!,
        titularDepois: novo.titularObservado
      })
    }
    if (!corrigiuAlgo) resultado.documentosSemCorrecao.push({ documentoFisicoId, motivo: 'sem-prova' })
  }

  resultado.regrasDeTerceirosComEvidenciaCorrigida = await contarRegrasComEvidencia(db, resultado.itens)
  if (!aplicar || resultado.itens.length === 0) return resultado

  const agora = (opcoes.agora?.() ?? new Date()).toISOString()
  await db.transaction().execute(async (trx) => {
    for (const i of resultado.itens) {
      const campos = sql`json_set(payload_json, '$.cartaoObservado', ${i.cartaoDepois}, '$.titularObservado', ${i.titularDepois})`
      await trx.updateTable('item_proposto').set({ payload_json: campos as unknown as string }).where('id', '=', i.itemPropostoId).execute()
      if (i.entidadeDefinitivaId !== null) {
        await trx.updateTable('entidade_definitiva').set({ payload_json: campos as unknown as string }).where('id', '=', i.entidadeDefinitivaId).execute()
      }
      await trx
        .insertInto('santander_cartao_correcao')
        .values({
          documento_fisico_id: i.documentoFisicoId,
          registro_extraido_id: i.registroExtraidoId,
          item_proposto_id: i.itemPropostoId,
          entidade_definitiva_id: i.entidadeDefinitivaId,
          cartao_antes: i.cartaoAntes,
          titular_antes: i.titularAntes,
          cartao_depois: i.cartaoDepois,
          titular_depois: i.titularDepois,
          evidencia: 'valor-total-do-cartao',
          corrigido_em: agora
        })
        .execute()
    }
  })
  return resultado
}

async function contarRegrasComEvidencia(db: Kysely<Database>, itens: readonly ItemACorrigir[]): Promise<number> {
  const entidades = itens.map((i) => i.entidadeDefinitivaId).filter((id): id is number => id !== null)
  if (entidades.length === 0) return 0
  try {
    const linha = await sql<{ n: number }>`SELECT COUNT(DISTINCT regra_id) AS n FROM regra_terceiros_evidencia WHERE entidade_definitiva_id IN (${sql.join(entidades)})`.execute(db)
    return Number(linha.rows[0]?.n ?? 0)
  } catch {
    return 0
  }
}
