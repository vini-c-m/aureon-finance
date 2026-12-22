import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { chaveDoFato } from '../domain/equivalencia-fatos.js'
import {
  avaliarReapresentacaoSantander,
  chaveDoFatoSemCartao,
  impressaoDaFaturaSantander,
  impressaoDocumentalSantander,
  parearMesmaFatura,
  parearSemCartao,
  type LancamentoParaPareamento,
  type DocumentoSantanderParaImpressao,
  type MotivoRetencaoReapresentacao
} from '../domain/reapresentacao-santander.js'

/**
 * Guarda de reapresentação de fatura Santander já incorporada por revisão humana (ver `app/domain/reapresentacao-santander.ts`). Só LÊ: nenhum fato
 * existente é alterado. Devolve o veredito para quem vai persistir (importação) ou incorporar (revisão).
 */
interface FatoRevisado {
  registroId: number
  chaveCompleta: string
  chaveSemCartao: string
}

interface DocumentoRevisado {
  documentoFisicoId: string
  impressao: string | null
  vencimento: string | null
  fatos: FatoRevisado[]
}

async function carregarDocumentosRevisados(db: Kysely<Database>, excluirDocumentoFisicoId: string): Promise<DocumentoRevisado[]> {
  const promovidos = await db
    .selectFrom('santander_revisao_promocao')
    .select('documento_fisico_id')
    .where('resultado', '=', 'incorporada')
    .where('documento_fisico_id', '!=', excluirDocumentoFisicoId)
    .orderBy('promovido_em')
    .orderBy('documento_fisico_id')
    .execute()
  // Fatura divergente já PARCIALMENTE incorporada (linhas de leitura provada entraram sozinhas) também é conhecida: uma nova apresentação dela
  // com conteúdo parcialmente igual nunca vira fato novo por palpite.
  const parciais = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .where('dp.formato', '=', 'santander-fatura')
    .where('re.tipo', '=', 'santander-fatura-documento')
    .where('re.payload_json', 'like', '%"reconciliacaoLancamentos":"divergente"%')
    .where('dp.documento_fisico_id', '!=', excluirDocumentoFisicoId)
    .select('dp.documento_fisico_id')
    .distinct()
    .orderBy('dp.documento_fisico_id')
    .execute()
  const vistos = new Set(promovidos.map((p) => p.documento_fisico_id))
  const conhecidos = [...promovidos, ...parciais.filter((p) => !vistos.has(p.documento_fisico_id))]
  const documentos: DocumentoRevisado[] = []
  for (const p of conhecidos) {
    const itens = await db
      .selectFrom('item_proposto as ip')
      .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
      .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
      .where('dp.excluido_em', 'is', null)
      .select(['ip.payload_json as payload', 're.id as registroId'])
      .where('dp.documento_fisico_id', '=', p.documento_fisico_id)
      .where('ip.tipo', '=', 'lancamento-fatura-santander')
      .orderBy('re.id')
      .execute()
    if (itens.length === 0) continue
    const documento = await db
      .selectFrom('registro_extraido as re')
      .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
      .where('dp.excluido_em', 'is', null)
      .select('re.payload_json as payload')
      .where('dp.documento_fisico_id', '=', p.documento_fisico_id)
      .where('re.tipo', '=', 'santander-fatura-documento')
      .executeTakeFirst()
    documentos.push({
      documentoFisicoId: p.documento_fisico_id,
      impressao: documento ? impressaoDocumentalSantander(JSON.parse(documento.payload) as DocumentoSantanderParaImpressao) : null,
      vencimento: documento ? (JSON.parse(documento.payload) as DocumentoSantanderParaImpressao).vencimentoOriginal : null,
      fatos: itens.map((i) => {
        const payload = JSON.parse(i.payload) as unknown
        return { registroId: i.registroId, chaveCompleta: chaveDoFato(payload), chaveSemCartao: chaveDoFatoSemCartao(payload) }
      })
    })
  }
  return documentos
}

export type ResultadoGuardaSantander =
  | { tipo: 'sem-relacao' }
  | {
      tipo: 'equivalente'
      documentoReferenciaId: string
      /** índice do fato novo → fato ORIGINAL (registro e chave completa) do documento já incorporado */
      pares: Map<number, { registroId: number; chaveCompleta: string }>
    }
  | { tipo: 'reter'; motivo: MotivoRetencaoReapresentacao; documentoReferenciaId: string }

/**
 * `payloadsNovos`: payloads das PROPOSTAS (já com o cartão que a extração ou a revisão atribuiu) do documento novo. `documentoNovo`: cabeçalho e
 * resumo impresso do documento novo (o que forma a impressão documental).
 */
export async function avaliarGuardaSantander(
  db: Kysely<Database>,
  documentoFisicoId: string,
  documentoNovo: DocumentoSantanderParaImpressao | null,
  payloadsNovos: readonly unknown[]
): Promise<ResultadoGuardaSantander> {
  if (payloadsNovos.length === 0) return { tipo: 'sem-relacao' }
  const conhecidos = await carregarDocumentosRevisados(db, documentoFisicoId)
  if (conhecidos.length === 0) return { tipo: 'sem-relacao' }
  const chavesNovas = payloadsNovos.map(chaveDoFatoSemCartao)
  const veredito = avaliarReapresentacaoSantander(
    { impressao: documentoNovo ? impressaoDocumentalSantander(documentoNovo) : null, chavesSemCartao: chavesNovas, vencimento: documentoNovo?.vencimentoOriginal ?? null },
    conhecidos.map((c) => ({ impressao: c.impressao, vencimento: c.vencimento, chavesSemCartao: c.fatos.map((f) => f.chaveSemCartao) }))
  )
  if (veredito.tipo === 'sem-relacao') return veredito
  const referencia = conhecidos[veredito.conhecido]!
  if (veredito.tipo === 'reter') return { tipo: 'reter', motivo: veredito.motivo, documentoReferenciaId: referencia.documentoFisicoId }
  const pares = parearSemCartao(chavesNovas, referencia.fatos.map((f) => f.chaveSemCartao))
  const mapa = new Map<number, { registroId: number; chaveCompleta: string }>()
  for (const [indiceNovo, posicao] of pares) {
    const original = referencia.fatos[posicao]!
    mapa.set(indiceNovo, { registroId: original.registroId, chaveCompleta: original.chaveCompleta })
  }
  return { tipo: 'equivalente', documentoReferenciaId: referencia.documentoFisicoId, pares: mapa }
}

/**
 * A MESMA fatura (impressão documental igual: vencimento, cobertura, resumo impresso, produto e titular) já está representada por outro documento com
 * lançamentos nos totais. Este documento é só evidência da reapresentação: a revisão dele não é oferecida, para nunca duplicar o que o outro já trouxe.
 */
export async function documentoJaRepresentadoPorOutro(
  db: Kysely<Database>,
  documentoFisicoId: string,
  documentoNovo: DocumentoSantanderParaImpressao | null
): Promise<boolean> {
  if (documentoNovo === null) return false
  const impressaoNova = impressaoDocumentalSantander(documentoNovo)
  const conhecidos = await carregarDocumentosRevisados(db, documentoFisicoId)
  return conhecidos.some((c) => c.impressao !== null && c.impressao === impressaoNova && c.fatos.length > 0)
}

/**
 * MESMA fatura impressa já representada por outro(s) documento(s) com lançamentos NA MÁQUINA (nenhum incorporado por revisão humana — esse caso continua com a guarda
 * acima, onde a decisão da pessoa manda): cada lançamento novo que pareia com um fato existente (`parearMesmaFatura`) é a mesma linha da mesma fatura e não vira
 * fato novo; o que não pareia é lançamento novo de verdade e entra. Só LÊ.
 */
export async function parearComMesmaFaturaDeMaquina(
  db: Kysely<Database>,
  documentoFisicoId: string,
  documentoNovo: DocumentoSantanderParaImpressao | null,
  payloadsNovos: readonly unknown[]
): Promise<{ pares: Map<number, { registroId: number; chaveCompleta: string }>; documentoReferenciaId: string } | null> {
  const impressaoNova = documentoNovo ? impressaoDaFaturaSantander(documentoNovo) : null
  if (impressaoNova === null || payloadsNovos.length === 0) return null
  const docs = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .where('dp.formato', '=', 'santander-fatura')
    .where('re.tipo', '=', 'santander-fatura-documento')
    .where('dp.documento_fisico_id', '!=', documentoFisicoId)
    .select(['dp.documento_fisico_id as id', 're.payload_json as payload'])
    .orderBy('dp.id')
    .execute()
  const humanos = new Set((await db.selectFrom('santander_revisao_promocao').select('documento_fisico_id').execute()).map((h) => h.documento_fisico_id))
  const mesmos = docs.filter((d) => !humanos.has(d.id) && impressaoDaFaturaSantander(JSON.parse(d.payload) as DocumentoSantanderParaImpressao) === impressaoNova)
  if (mesmos.length === 0) return null
  const fatos: Array<{ registroId: number; payload: LancamentoParaPareamento & Record<string, unknown> }> = []
  for (const d of mesmos) {
    const itens = await db
      .selectFrom('item_proposto as ip')
      .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
      .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
      .where('dp.excluido_em', 'is', null)
      .where('dp.documento_fisico_id', '=', d.id)
      .where('ip.tipo', '=', 'lancamento-fatura-santander')
      .select(['ip.payload_json as payload', 're.id as registroId'])
      .orderBy('re.id')
      .execute()
    for (const i of itens) fatos.push({ registroId: i.registroId, payload: JSON.parse(i.payload) as LancamentoParaPareamento & Record<string, unknown> })
  }
  if (fatos.length === 0) return null
  const pares = parearMesmaFatura(payloadsNovos as LancamentoParaPareamento[], fatos.map((f) => f.payload))
  if (pares.size === 0) return null
  const mapa = new Map<number, { registroId: number; chaveCompleta: string }>()
  for (const [novo, posicao] of pares) mapa.set(novo, { registroId: fatos[posicao]!.registroId, chaveCompleta: chaveDoFato(fatos[posicao]!.payload) })
  return { pares: mapa, documentoReferenciaId: mesmos[0]!.id }
}
