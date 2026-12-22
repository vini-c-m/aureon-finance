import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import type { CartoesNovosSantanderIpc, DecidirCartaoNovoSantanderIpc, ResultadoDecisaoCartaoNovoIpc } from './ipc-contract.js'
import { aplicarRegrasDeCartaoAoHistorico, DecisaoCartaoNovoError, listarCartoesNovosSantander, registrarDecisaoCartaoNovo, type DecisaoCartaoNovo } from './regras-cartao.js'
import { executarReavaliacaoClassificacoes } from './reavaliar-classificacoes.js'

/**
 * Cartão novo na fatura Santander, no mesmo produto do cartão com regra especial (aporte). As compras dele ficam pendentes até a pessoa dizer
 * se ele SUBSTITUI um cartão conhecido (herda o tratamento) ou se é de CONSUMO. Nunca presumido. Depois da decisão: as regras de cartão são reaplicadas ao histórico
 * (aporte) e a classificação automática é reavaliada (consumo: regras de loja de sempre). Decisão manual por compra nunca é tocada.
 * Por IPC só saem os quatro últimos dígitos (o que o documento imprime), o produto do cartão, contagens e totais — nenhum nome.
 */
export async function cartoesNovosSantanderIpc(db: Kysely<Database>): Promise<CartoesNovosSantanderIpc> {
  try {
    const { cartoes, cartoesComRegra } = await listarCartoesNovosSantander(db)
    return {
      estado: 'ok',
      cartoes: cartoes.map((c) => ({ cartao: c.cartao, produto: c.produto, compras: c.compras, totalCentavos: c.totalCentavos })),
      substituiveis: cartoesComRegra.map((r) => ({ cartao: r.cartao, tratamento: r.tratamento }))
    }
  } catch {
    return { estado: 'erro' }
  }
}

function validar(raw: unknown): DecisaoCartaoNovo | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  const quatro = (v: unknown) => typeof v === 'string' && /^\d{4}$/.test(v)
  if (!quatro(r['cartao'])) return null
  if (r['decisao'] === 'consumo') return { cartao: r['cartao'] as string, decisao: 'consumo' }
  if (r['decisao'] === 'substitui' && quatro(r['cartaoAnterior']) && r['cartaoAnterior'] !== r['cartao']) return { cartao: r['cartao'] as string, decisao: 'substitui', cartaoAnterior: r['cartaoAnterior'] as string }
  return null
}

export async function decidirCartaoNovoSantanderIpc(db: Kysely<Database>, raw: unknown): Promise<ResultadoDecisaoCartaoNovoIpc> {
  const d = validar(raw as DecidirCartaoNovoSantanderIpc)
  if (d === null) return { resultado: 'invalida' }
  try {
    const regra = await registrarDecisaoCartaoNovo(db, d)
    const aplicacao = await aplicarRegrasDeCartaoAoHistorico(db, { aplicar: true })
    await executarReavaliacaoClassificacoes(db)
    return { resultado: 'registrada', cartao: regra.cartao, tratamento: regra.tratamento, reclassificadasPeloCartao: aplicacao.reclassificadas }
  } catch (erro) {
    if (erro instanceof DecisaoCartaoNovoError) return { resultado: erro.codigo }
    throw erro
  }
}
