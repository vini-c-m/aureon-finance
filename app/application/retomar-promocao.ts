import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { obterResumoPendencias } from './avaliar-pendencias.js'
import { confirmarItemEReavaliar } from './confirmar-item.js'

/**
 * Retomada idempotente da promoção interrompida (importação que terminou com itens PRONTOS ainda
 * não promovidos — ver `integridade-promocao.ts`). Roda SOB DEMANDA: nenhuma rotina de
 * inicialização a chama (nem no banco real) — quem decide quando retomar é o chamador.
 *
 * Só toca em itens que o motor considera prontos (`itensProntos`): itens que exigem decisão humana
 * nunca são tentados, seguem em Pendências. Reaproveita `confirmarItemEReavaliar` (idempotente:
 * confirmar de novo devolve a linha existente; UNIQUE(item_proposto_id) impede duplicar). Uma falha
 * num item não interrompe os demais — é contada e o item continua pronto para uma nova retomada.
 * Repetir a retomada sem nada pendente não faz nada.
 */
export interface ResultadoRetomadaPromocao {
  prontasAntes: number
  promovidos: number
  /** Itens cuja promoção falhou de novo nesta retomada (continuam prontos). */
  falhas: number
  prontasDepois: number
  /** Itens que exigem decisão humana — intocados por esta retomada. */
  necessitaDecisao: number
}

export async function retomarPromocaoPendente(db: Kysely<Database>): Promise<ResultadoRetomadaPromocao> {
  const antes = await obterResumoPendencias(db)
  let promovidos = 0
  let falhas = 0
  for (const item of antes.itensProntos) {
    try {
      const r = await confirmarItemEReavaliar(db, { itemPropostoId: item.itemPropostoId })
      if (r.confirmado && !r.reaproveitado) promovidos++
      else if (!r.confirmado) falhas++
    } catch {
      falhas++
    }
  }
  const depois = await obterResumoPendencias(db)
  return {
    prontasAntes: antes.prontas,
    promovidos,
    falhas,
    prontasDepois: depois.prontas,
    necessitaDecisao: depois.necessitaDecisao
  }
}
