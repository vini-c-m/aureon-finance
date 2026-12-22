import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import {
  listarFontesVinculaveis,
  listarHistoricoTitularidade,
  normalizarTitular,
  removerTitularidade,
  vincularTitularidade
} from '../persistence/repositorio-titularidade.js'
import { listarTitularesDisponiveis } from './resumo-carteira.js'
import type {
  FonteVinculavelIpc,
  HistoricoTitularidadeIpc,
  RemoverTitularidadeInput,
  ResultadoTitularidadeIpc,
  VincularTitularidadeInput
} from './ipc-contract.js'

export class PayloadTitularidadeInvalidoError extends Error {}

function validarItens(raw: unknown): { documentoFisicoId: string; versaoEsperada: number }[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 200) throw new PayloadTitularidadeInvalidoError('itens inválidos')
  return raw.map((r) => {
    if (typeof r !== 'object' || r === null) throw new PayloadTitularidadeInvalidoError('item inválido')
    const { documentoFisicoId, versaoEsperada } = r as Record<string, unknown>
    if (typeof documentoFisicoId !== 'string' || !/^[a-f0-9]{64}$/.test(documentoFisicoId)) throw new PayloadTitularidadeInvalidoError('documentoFisicoId inválido')
    if (typeof versaoEsperada !== 'number' || !Number.isInteger(versaoEsperada) || versaoEsperada < 0) throw new PayloadTitularidadeInvalidoError('versaoEsperada inválida')
    return { documentoFisicoId, versaoEsperada }
  })
}

export function validarVincularTitularidadeInput(raw: unknown): VincularTitularidadeInput {
  if (typeof raw !== 'object' || raw === null) throw new PayloadTitularidadeInvalidoError('payload ausente')
  const r = raw as Record<string, unknown>
  if (typeof r['titular'] !== 'string') throw new PayloadTitularidadeInvalidoError('titular inválido')
  return { itens: validarItens(r['itens']), titular: r['titular'], confirmado: r['confirmado'] === true }
}

export function validarRemoverTitularidadeInput(raw: unknown): RemoverTitularidadeInput {
  if (typeof raw !== 'object' || raw === null) throw new PayloadTitularidadeInvalidoError('payload ausente')
  const r = raw as Record<string, unknown>
  return { itens: validarItens(r['itens']), confirmado: r['confirmado'] === true }
}

/** Fontes sem titular comprovado (e as já vinculadas), mais os nomes de titular conhecidos para escolher — nunca sugeridos por inferência. */
export async function listarTitularidadeIpc(db: Kysely<Database>): Promise<{ fontes: FonteVinculavelIpc[]; titularesConhecidos: string[] }> {
  const [fontes, titulares] = await Promise.all([listarFontesVinculaveis(db), listarTitularesDisponiveis(db)])
  return {
    fontes: fontes.map((f) => ({
      referenciaDocumentoId: f.referenciaDocumentoId,
      origem: f.origem,
      rotulo: f.rotulo,
      documentos: f.documentos.map((d) => ({ documentoFisicoId: d.id, nomeArquivoOriginal: d.nome })),
      quantidadePosicoes: f.quantidadePosicoes,
      titular: f.titular,
      titularOrigem: f.titularOrigem,
      versao: f.versao
    })),
    titularesConhecidos: titulares
  }
}

export async function vincularTitularidadeIpc(db: Kysely<Database>, input: VincularTitularidadeInput): Promise<ResultadoTitularidadeIpc> {
  try {
    normalizarTitular(input.titular)
  } catch {
    return { sucesso: false, motivo: 'titular_invalido' }
  }
  return vincularTitularidade(db, input)
}

export async function removerTitularidadeIpc(db: Kysely<Database>, input: RemoverTitularidadeInput): Promise<ResultadoTitularidadeIpc> {
  return removerTitularidade(db, input)
}

export async function historicoTitularidadeIpc(db: Kysely<Database>): Promise<HistoricoTitularidadeIpc[]> {
  return listarHistoricoTitularidade(db)
}
