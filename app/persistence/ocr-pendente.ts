import type BetterSqlite3 from 'better-sqlite3'
import type { Kysely } from 'kysely'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, openSync, writeSync, fsyncSync, closeSync } from 'node:fs'
import path from 'node:path'
import type { Database } from './schema.js'
import type { ResultadoChaveRetencao } from '../secrets/chave-retencao.js'
import { cifrarDocumento, decifrarDocumento } from '../secrets/cifra-retencao.js'

/**
 * OCR interrompido. Um OCR leva minutos e vive só na memória do processo: fechar o app no meio o perderia sem rastro.
 * Aqui fica (1) um marcador persistente por documento (`ocr_processamento_pendente`) e (2) uma cópia CIFRADA dos bytes originais
 * (mesma chave e cifra da retenção documental; nunca em texto puro) para retomar sem o usuário reenviar o arquivo. Nada disto é
 * fato financeiro: o resultado do OCR continua só persistindo em `ocr_documento` (revisão humana), e uma importação repetida do mesmo
 * arquivo é idempotente (identidade = sha256 dos bytes). Concluído ou cancelado, o marcador e a cópia saem.
 */
export type EstadoOcrPendente = 'em-andamento' | 'interrompido' | 'falhou'

export interface OcrPendente {
  documentoFisicoId: string
  nomeArquivoOriginal: string | null
  estado: EstadoOcrPendente
  codigoFalha: string | null
  temCopia: boolean
  tentativas: number
  iniciadoEm: string
}

export interface OpcoesCopiaOcr {
  diretorio: string
  /** Mesma política da retenção: só gera chave se ainda não existe nenhum documento retido (o chamador decide). */
  chave: () => ResultadoChaveRetencao
}

const caminhoCopia = (diretorio: string, id: string) => path.join(diretorio, `${id}.enc`)

/** Guarda a cópia cifrada (temporário + verificação + rename). Devolve `false` — sem lançar — se não foi possível (ex.: cofre indisponível). */
export function guardarCopiaOcr(opcoes: OpcoesCopiaOcr, bytes: Uint8Array, documentoFisicoId: string): boolean {
  try {
    const r = opcoes.chave()
    if (r.estado !== 'ok') return false
    mkdirSync(opcoes.diretorio, { recursive: true })
    const cifrado = cifrarDocumento(r.chave, bytes, documentoFisicoId)
    const final = caminhoCopia(opcoes.diretorio, documentoFisicoId)
    const temporario = `${final}.tmp-${process.pid}`
    const fd = openSync(temporario, 'w')
    try { writeSync(fd, cifrado, 0, cifrado.length); fsyncSync(fd) } finally { closeSync(fd) }
    try {
      decifrarDocumento(r.chave, readFileSync(temporario), documentoFisicoId)
      renameSync(temporario, final)
    } catch (erro) {
      try { unlinkSync(temporario) } catch { /* melhor esforço */ }
      throw erro
    }
    return true
  } catch {
    return false
  }
}

/** Bytes originais da cópia (decifrados e verificados contra o id) ou `null` se ausente/ilegível. */
export function lerCopiaOcr(opcoes: OpcoesCopiaOcr, documentoFisicoId: string): Uint8Array | null {
  try {
    const arquivo = caminhoCopia(opcoes.diretorio, documentoFisicoId)
    if (!existsSync(arquivo)) return null
    const r = opcoes.chave()
    if (r.estado !== 'ok') return null
    return new Uint8Array(decifrarDocumento(r.chave, readFileSync(arquivo), documentoFisicoId))
  } catch {
    return null
  }
}

export function removerCopiaOcr(diretorio: string, documentoFisicoId: string): void {
  try { unlinkSync(caminhoCopia(diretorio, documentoFisicoId)) } catch { /* já removida */ }
}

export async function registrarOcrEmAndamento(db: Kysely<Database>, entrada: { documentoFisicoId: string; nomeArquivoOriginal: string | null; temCopia: boolean }): Promise<void> {
  const agora = new Date().toISOString()
  await db
    .insertInto('ocr_processamento_pendente')
    .values({ documento_fisico_id: entrada.documentoFisicoId, nome_arquivo_original: entrada.nomeArquivoOriginal, estado: 'em-andamento', codigo_falha: null, tem_copia: entrada.temCopia ? 1 : 0, tentativas: 1, iniciado_em: agora, atualizado_em: agora })
    .onConflict((oc) => oc.column('documento_fisico_id').doUpdateSet((eb) => ({
      estado: 'em-andamento',
      codigo_falha: null,
      nome_arquivo_original: entrada.nomeArquivoOriginal,
      tem_copia: entrada.temCopia ? 1 : 0,
      tentativas: eb('ocr_processamento_pendente.tentativas', '+', 1),
      atualizado_em: agora
    })))
    .execute()
}

export async function marcarOcrFalhou(db: Kysely<Database>, documentoFisicoId: string, codigo: string): Promise<void> {
  await db.updateTable('ocr_processamento_pendente').set({ estado: 'falhou', codigo_falha: codigo.slice(0, 60), atualizado_em: new Date().toISOString() }).where('documento_fisico_id', '=', documentoFisicoId).execute()
}

export async function removerMarcadorOcr(db: Kysely<Database>, documentoFisicoId: string): Promise<void> {
  await db.deleteFrom('ocr_processamento_pendente').where('documento_fisico_id', '=', documentoFisicoId).execute()
}

/**
 * Na abertura do app nenhum job está vivo: tudo o que ficou "em andamento" foi interrompido (fechamento, queda, reinício). Também
 * limpa marcadores de documentos cujo OCR já foi persistido (resultado gravado antes do fim do processo). Síncrono e idempotente.
 */
export function reconciliarOcrNoBoot(sqlite: BetterSqlite3.Database): { interrompidos: number } {
  sqlite.prepare('DELETE FROM ocr_processamento_pendente WHERE documento_fisico_id IN (SELECT documento_fisico_id FROM ocr_documento)').run()
  const r = sqlite.prepare("UPDATE ocr_processamento_pendente SET estado = 'interrompido', atualizado_em = ? WHERE estado = 'em-andamento'").run(new Date().toISOString())
  return { interrompidos: Number(r.changes) }
}

export async function listarOcrPendentes(db: Kysely<Database>): Promise<OcrPendente[]> {
  const linhas = await db.selectFrom('ocr_processamento_pendente').selectAll().orderBy('iniciado_em').execute()
  return linhas.map((l) => ({ documentoFisicoId: l.documento_fisico_id, nomeArquivoOriginal: l.nome_arquivo_original, estado: l.estado, codigoFalha: l.codigo_falha, temCopia: l.tem_copia === 1, tentativas: l.tentativas, iniciadoEm: l.iniciado_em }))
}

export async function obterOcrPendente(db: Kysely<Database>, documentoFisicoId: string): Promise<OcrPendente | null> {
  return (await listarOcrPendentes(db)).find((p) => p.documentoFisicoId === documentoFisicoId) ?? null
}

