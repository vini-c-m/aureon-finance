import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { calcularNaturezasProvadas } from '../domain/prova-natureza-lancamento.js'
import { listarLinhasParaNatureza, substituirNaturezasProvadas } from '../persistence/repositorio-natureza-provada.js'
import { aplicarClassificacaoPorRegra } from './classificar-por-regra.js'

export interface ResultadoReconhecimentoNaturezas {
  provadas: number
  desfeitas: number
  mantidas: number
  /** Lançamentos reclassificados por a prova ter mudado (decisão manual nunca é tocada pelo motor). */
  reclassificadas: number
}

/**
 * Reconhece, por pareamento documental exato, devolução de PIX × envio, PIX recusado × estornado (C6) e débito ao emissor × "Pag Fatura" da fatura C6.
 * Recalcula o conjunto inteiro a cada rodada (idempotente e independente da ordem de importação) e só reclassifica os lançamentos cuja prova mudou. Uma falha nunca bloqueia a
 * importação: o chamador trata como "sem prova nesta rodada".
 */
export async function reconhecerNaturezasProvadas(db: Kysely<Database>): Promise<ResultadoReconhecimentoNaturezas> {
  const calculadas = calcularNaturezasProvadas(await listarLinhasParaNatureza(db))
  const troca = await substituirNaturezasProvadas(db, calculadas)
  let reclassificadas = 0
  for (const id of new Set([...troca.adicionadas, ...troca.removidas])) {
    try {
      await aplicarClassificacaoPorRegra(db, id, { usarAprendidas: true, limparSemSuporte: true })
      reclassificadas += 1
    } catch (erro) {
      console.error('[aureon] falha ao reclassificar lançamento após mudança de natureza provada:', erro instanceof Error ? erro.name : 'erro')
    }
  }
  return { provadas: troca.adicionadas.length, desfeitas: troca.removidas.length, mantidas: troca.mantidas, reclassificadas }
}
