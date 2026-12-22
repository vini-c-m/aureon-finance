import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { taxonomiaListarIpc } from './taxonomia.js'
import { chaveParCategoria } from '../domain/categoria-usuario.js'

/**
 * Corrigir o ALVO de uma regra aprendida de transação: a regra estava certa no padrão, mas ensinou a categoria errada. Em vez de esquecer e
 * reensinar, a pessoa escolhe a categoria certa. Vale só para o FUTURO (nada é reclassificado) e a regra mantém o status; o alvo anterior fica guardado em
 * `alvos_anteriores_json` e o histórico recebe uma linha. Só categorias que existem na taxonomia efetiva; nunca uma categoria inventada.
 */
export type ResultadoCorrecaoAlvoRegra =
  | { sucesso: true }
  | { sucesso: false; motivo: 'indisponivel' | 'categoria-invalida' | 'sem-mudanca' | 'conflito'; mensagem: string }

const MENSAGEM = {
  indisponivel: 'Esta regra não está mais disponível. Atualize a lista.',
  'categoria-invalida': 'Escolha uma categoria e subcategoria que existam na lista.',
  'sem-mudanca': 'A regra já usa esta categoria.',
  conflito: 'A regra foi alterada em outro lugar. Atualize a lista e tente novamente.'
} as const

const falha = (motivo: keyof typeof MENSAGEM): ResultadoCorrecaoAlvoRegra => ({ sucesso: false, motivo, mensagem: MENSAGEM[motivo] })

export async function corrigirAlvoRegraAprendidaTransacao(db: Kysely<Database>, regraId: number, categoria: string, subcategoria: string, versaoEsperada?: number): Promise<ResultadoCorrecaoAlvoRegra> {
  const taxonomia = await taxonomiaListarIpc(db)
  if (!taxonomia.some((t) => chaveParCategoria(t.categoria, t.subcategoria) === chaveParCategoria(categoria, subcategoria))) return falha('categoria-invalida')
  const par = taxonomia.find((t) => chaveParCategoria(t.categoria, t.subcategoria) === chaveParCategoria(categoria, subcategoria))!
  return db.transaction().execute(async (trx) => {
    const r = await trx.selectFrom('regra_aprendida_classificacao_transacao').selectAll().where('id', '=', regraId).executeTakeFirst()
    if (!r || r.status === 'desativada') return falha('indisponivel')
    if (versaoEsperada !== undefined && versaoEsperada !== r.versao) return falha('conflito')
    if (r.categoria === par.categoria && r.subcategoria === par.subcategoria) return falha('sem-mudanca')
    const quando = new Date().toISOString()
    const anteriores = JSON.parse(r.alvos_anteriores_json) as Array<{ categoria: string; subcategoria: string; tipoEconomico: string | null }>
    anteriores.push({ categoria: r.categoria, subcategoria: r.subcategoria, tipoEconomico: r.tipo_economico })
    await trx.updateTable('regra_aprendida_classificacao_transacao').set({ categoria: par.categoria, subcategoria: par.subcategoria, alvos_anteriores_json: JSON.stringify(anteriores), versao: r.versao + 1, atualizado_em: quando }).where('id', '=', regraId).execute()
    await trx
      .insertInto('regra_aprendida_classificacao_transacao_historico')
      .values({
        regra_id: regraId, efeito: 'correcao-manual-alvo', status_anterior: r.status, status_novo: r.status,
        categoria_anterior: r.categoria, subcategoria_anterior: r.subcategoria, tipo_economico_anterior: r.tipo_economico,
        categoria_novo: par.categoria, subcategoria_novo: par.subcategoria, tipo_economico_novo: r.tipo_economico,
        correcoes_anterior: r.correcoes, correcoes_novo: r.correcoes, origem_entidade_definitiva_id: null, alterado_em: quando
      })
      .execute()
    return { sucesso: true } as const
  })
}
