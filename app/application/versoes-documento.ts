import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { lerPosicoesConfirmadas } from '../persistence/repositorio-consulta.js'
import { avaliarVigenciaItau } from '../persistence/repositorio-vigencia-itau.js'
import { gruposVersoesPatrimonio, registrarEscolhaVersao, revogarEscolhaVersao, type GrupoVersoes, type TipoVersaoDocumento } from '../persistence/repositorio-versoes-documento.js'
import type { VersoesDocumentoIpc } from './ipc-contract.js'

/** Versões repetidas de um documento: a pessoa escolhe qual vale; nada é apagado e a escolha pode ser desfeita. */
export async function listarGruposVersoes(db: Kysely<Database>): Promise<GrupoVersoes[]> {
  const patrimonio = await gruposVersoesPatrimonio(db, await lerPosicoesConfirmadas(db))
  return [...patrimonio, ...(await avaliarVigenciaItau(db)).reemissoes]
}

export async function obterVersoesDocumento(db: Kysely<Database>): Promise<VersoesDocumentoIpc> {
  try {
    const grupos = await listarGruposVersoes(db)
    const ids = [...new Set(grupos.flatMap((g) => g.documentos))]
    const nomes = new Map(ids.length === 0 ? [] : (await db.selectFrom('documento_fisico').select(['id', 'nome_arquivo_original as nome']).where('id', 'in', ids).execute()).map((d) => [d.id, d.nome]))
    const paraIpc = (g: GrupoVersoes) => ({ tipo: g.tipo, chave: g.chave, meses: g.meses, escolhido: g.escolhido, automatico: g.automatico ?? false, documentos: g.documentos.map((id) => ({ documentoFisicoId: id, nomeArquivo: nomes.get(id) ?? null })) })
    return { estado: 'ok', abertos: grupos.filter((g) => g.escolhido === null).map(paraIpc), decididos: grupos.filter((g) => g.escolhido !== null).map(paraIpc) }
  } catch {
    console.error('[aureon] não foi possível listar as versões repetidas de documentos.')
    return { estado: 'erro' }
  }
}

export async function escolherVersaoDocumento(db: Kysely<Database>, tipo: TipoVersaoDocumento, chave: string, documentoFisicoId: string, agora: Date = new Date()): Promise<{ aplicado: boolean }> {
  const g = (await listarGruposVersoes(db)).find((x) => x.tipo === tipo && x.chave === chave)
  if (!g || !g.documentos.includes(documentoFisicoId)) return { aplicado: false }
  await registrarEscolhaVersao(db, g, documentoFisicoId, agora.toISOString())
  return { aplicado: true }
}

export async function desfazerVersaoDocumento(db: Kysely<Database>, tipo: TipoVersaoDocumento, chave: string, agora: Date = new Date()): Promise<{ aplicado: boolean }> {
  return { aplicado: await revogarEscolhaVersao(db, tipo, chave, agora.toISOString()) }
}
