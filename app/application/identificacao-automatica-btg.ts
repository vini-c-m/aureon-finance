import { sql, type Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { decidirTitularBtgPelaCapa, type DecisaoTitularBtg } from '../domain/identificacao-titular-btg.js'
import { hmacDeNome } from '../domain/prova-transferencia-propria.js'
import { listarContasDosDocumentosBtg } from '../persistence/repositorio-conta-documento-btg.js'
import { listarFontesVinculaveis, vincularTitularidade } from '../persistence/repositorio-titularidade.js'

/**
 * Orquestra a identificação automática do titular de cada CONTA BTG pela Capa do extrato (regra pura em `domain/identificacao-titular-btg.ts`,
 * , que corrige o §6). Usa o mesmo caminho da decisão humana (`vincularTitularidade`, escopo conta-btg): histórico, versão e leitura
 * idênticos, sem caso especial. A origem fica em `identificacao_automatica_btg`; o nome da Capa nunca é gravado (só fingerprints HMAC dos prefixos por palavras).
 *
 * Nunca sobrescreve a pessoa: conta com vínculo tocado por uma pessoa (inclusive removido depois) não é mexida; conflito entre o declarado e a evidência não decide nada;
 * conta já identificada automaticamente uma vez não é reidentificada. Idempotente e independente da ordem de importação (roda depois de cada documento; o XP pode chegar
 * depois do BTG). Sem a chave da instalação não há fingerprint comparável e nada é decidido.
 */
export const REGRA_VERSAO_TITULAR_BTG = 1

export type SituacaoTitularBtg = 'identificado' | 'ja-identificado' | 'decisao-humana-preservada' | 'conflito-com-declaracao' | DecisaoTitularBtg['tipo']

export interface ResultadoTitularBtg {
  contasAvaliadas: number
  identificadas: number
  situacoes: Array<{ contaId: string; situacao: SituacaoTitularBtg }>
}

async function rotulosXp(db: Kysely<Database>): Promise<Map<string, string>> {
  const linhas = (
    await sql<{ doc: string; payload: string }>`
      SELECT dp.documento_fisico_id AS doc, ip.payload_json AS payload
      FROM item_proposto ip
      JOIN registro_extraido re ON re.id = ip.registro_extraido_id
      JOIN documento_processamento dp ON dp.id = re.processamento_id
      WHERE ip.tipo = 'posicao-xp' AND dp.excluido_em IS NULL
    `.execute(db)
  ).rows
  const rotuloParaDocumento = new Map<string, string>()
  for (const l of linhas) {
    const p = JSON.parse(l.payload) as { titularObservado?: unknown }
    if (typeof p.titularObservado !== 'string' || p.titularObservado.trim() === '') continue
    const rotulo = p.titularObservado.trim().replace(/\s+/g, ' ')
    if (!rotuloParaDocumento.has(rotulo)) rotuloParaDocumento.set(rotulo, l.doc)
  }
  return rotuloParaDocumento
}

export async function identificarTitularBtgPelaCapa(db: Kysely<Database>, chaveIdentidadeConta: Uint8Array): Promise<ResultadoTitularBtg> {
  const resultado: ResultadoTitularBtg = { contasAvaliadas: 0, identificadas: 0, situacoes: [] }
  const fontes = (await listarFontesVinculaveis(db)).filter((f) => f.escopo === 'conta-btg')
  if (fontes.length === 0) return resultado
  const rotulos = await rotulosXp(db)
  if (rotulos.size === 0) return resultado

  const contaDoDocumento = await listarContasDosDocumentosBtg(db, fontes.flatMap((f) => f.documentos.map((d) => d.id)))
  const variantes = new Map<string, Set<string>>()
  for (const v of await db.selectFrom('titular_documental_variante').select(['conta_id', 'variante_hmac']).execute()) {
    const s = variantes.get(v.conta_id) ?? new Set<string>()
    s.add(v.variante_hmac)
    variantes.set(v.conta_id, s)
  }
  const jaFeitas = new Set((await db.selectFrom('identificacao_automatica_btg').select('conta_id').execute()).map((r) => r.conta_id))

  for (const fonte of fontes) {
    const contaId = contaDoDocumento.get(fonte.referenciaDocumentoId)
    if (contaId === undefined) continue
    resultado.contasAvaliadas++
    const registrar = (situacao: SituacaoTitularBtg) => resultado.situacoes.push({ contaId, situacao })
    if (jaFeitas.has(contaId)) {
      registrar('ja-identificado')
      continue
    }
    const decisao = decidirTitularBtgPelaCapa(variantes.get(contaId) ?? new Set<string>(), [...rotulos.keys()], (texto) => hmacDeNome(chaveIdentidadeConta, texto))
    if (decisao.tipo !== 'identificado') {
      registrar(decisao.tipo)
      continue
    }
    // A pessoa prevalece: vínculo já tocado por ela (versão > 0, inclusive removido) nunca é reimposto nem sobrescrito.
    if (fonte.versao > 0) {
      registrar(fonte.titular === null || fonte.titular === decisao.titular ? 'decisao-humana-preservada' : 'conflito-com-declaracao')
      continue
    }
    const vinculo = await vincularTitularidade(db, { itens: [{ documentoFisicoId: fonte.referenciaDocumentoId, versaoEsperada: 0 }], titular: decisao.titular, confirmado: true })
    if (!vinculo.sucesso) {
      registrar('decisao-humana-preservada')
      continue
    }
    await db
      .insertInto('identificacao_automatica_btg')
      .values({
        conta_id: contaId,
        titular: decisao.titular,
        documento_fisico_id: fonte.referenciaDocumentoId,
        xp_documento_id: rotulos.get(decisao.titular) ?? null,
        regra_versao: REGRA_VERSAO_TITULAR_BTG,
        identificado_em: new Date().toISOString()
      })
      .onConflict((oc) => oc.column('conta_id').doNothing())
      .execute()
    resultado.identificadas++
    registrar('identificado')
  }
  return resultado
}
