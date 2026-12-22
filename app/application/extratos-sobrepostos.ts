import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarSobreposicoesAbertas, resolverSobreposicao } from '../persistence/repositorio-sobreposicao-extrato.js'
import { promoverItensElegiveis } from './promover-pendentes.js'
import type { ExtratosSobrepostosIpc, ResolucaoExtratoSobrepostoIpc } from './ipc-contract.js'

/** Pendência de extrato sobreposto. Falha de leitura vira `erro`, nunca "nenhuma pendência". */
export async function obterExtratosSobrepostos(db: Kysely<Database>): Promise<ExtratosSobrepostosIpc> {
  try {
    return { estado: 'ok', extratos: await listarSobreposicoesAbertas(db) }
  } catch {
    console.error('[aureon] não foi possível listar os extratos sobrepostos.')
    return { estado: 'erro' }
  }
}

/** Só a pessoa decide. `incluir` leva as linhas retidas pelo caminho normal de promoção; `manter` deixa os totais como estão. */
export async function decidirExtratoSobreposto(db: Kysely<Database>, id: number, resolucao: ResolucaoExtratoSobrepostoIpc, agora: Date = new Date()): Promise<{ aplicado: boolean }> {
  if (!Number.isSafeInteger(id) || id < 1 || (resolucao !== 'incluir' && resolucao !== 'manter')) return { aplicado: false }
  const aplicado = await resolverSobreposicao(db, id, resolucao, agora.toISOString())
  if (aplicado && resolucao === 'incluir') await promoverItensElegiveis(db)
  return { aplicado }
}
