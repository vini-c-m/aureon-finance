import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { extrairMapeamentoAtivos, extrairTaxonomiaPatrimonial } from '../ingestion/taxonomia-investimentos/extrair.js'
import {
  importarTaxonomiaPatrimonialEmTransacao,
  type ResultadoImportacaoTaxonomiaPatrimonial
} from '../persistence/repositorio-taxonomia-patrimonial.js'
import {
  importarMapeamentoAtivosEmTransacao,
  type ResultadoImportacaoMapeamentoAtivo
} from '../persistence/repositorio-mapeamento-ativo.js'

export interface ResultadoReferenciaInvestimentos {
  taxonomiaLida: number
  mapeamentosLidos: number
  taxonomia: ResultadoImportacaoTaxonomiaPatrimonial
  mapeamentos: ResultadoImportacaoMapeamentoAtivo
  reaproveitado: boolean
}

/**
 * Importa somente Tipo/Subtipo e as chaves Código Ativo/nome. Quantidade,
 * preços, saldos, resultados, proventos, instituição e Carteira sequer
 * chegam à persistência. As duas referências são atualizadas numa única
 * transação para impedir estado parcial.
 */
export async function importarReferenciaInvestimentos(
  db: Kysely<Database>,
  bytes: Uint8Array
): Promise<ResultadoReferenciaInvestimentos> {
  const [taxonomia, mapeamentos] = await Promise.all([
    extrairTaxonomiaPatrimonial(bytes),
    extrairMapeamentoAtivos(bytes)
  ])

  return db.transaction().execute(async (trx) => {
    const resultadoTaxonomia = await importarTaxonomiaPatrimonialEmTransacao(trx, taxonomia)
    const resultadoMapeamentos = await importarMapeamentoAtivosEmTransacao(trx, mapeamentos, taxonomia)
    const reaproveitado =
      resultadoTaxonomia.inseridas === 0 &&
      resultadoMapeamentos.inseridas === 0 &&
      resultadoMapeamentos.atualizadas === 0

    return {
      taxonomiaLida: taxonomia.length,
      mapeamentosLidos: mapeamentos.length,
      taxonomia: resultadoTaxonomia,
      mapeamentos: resultadoMapeamentos,
      reaproveitado
    }
  })
}
