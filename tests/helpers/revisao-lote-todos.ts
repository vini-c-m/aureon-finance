import type { Kysely } from 'kysely'
import type { Database } from '../../app/persistence/schema.js'
import { obterRevisaoLote as obterReal } from '../../app/application/revisao-lote-classificacao.js'

/**
 * Visão de TODOS os grupos (obrigatórios + "sem finalidade") com a ordenação e o resumo de antes do pacote v6. Os testes de mecânica do lote (prévia, exceções, desfazer, aprendizado) usam PIX de
 * valor baixo, que agora ficam no escopo "sem finalidade"; a mecânica é a MESMA nos dois escopos (mesma prévia, mesma aplicação).
 */
export async function obterRevisaoLote(db: Kysely<Database>, ...resto: unknown[]) {
  const r = await (obterReal as (db: Kysely<Database>, ...a: unknown[]) => ReturnType<typeof obterReal>)(db, ...resto)
  if (r.estado !== 'ok') return r
  const grupos = [...r.grupos, ...(r.semFinalidade ?? [])].sort((a, b) => b.quantidade - a.quantidade)
  return { ...r, grupos, resumo: { ...r.resumo, pendentes: r.resumo.pendentes + (r.resumo.semFinalidade ?? 0), soPeloTipo: r.resumo.soPeloTipo + (r.resumo.semFinalidade ?? 0), semFinalidade: 0 } }
}
