import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { impressoesDaIdentidade } from '../domain/impressao-compra.js'
import { buscarComprasBase, type CompraBaseAtiva } from '../persistence/repositorio-base-conhecimento.js'
import { contarComprasGemeas, obterIdentidadeCompra } from '../persistence/repositorio-identidade-compra.js'

/**
 * Decisão de COMPRA para uma linha de fatura: a decisão que o usuário já tomou sobre ESTA compra — aprovada uma a uma ou registrada na planilha dele — trazida
 * pelo pacote como impressão opaca. Nunca vale para outra compra do mesmo comerciante.
 *
 * - `aprovada`: compra aprovada uma a uma (impressão `linha`) ou a compra parcelada aprovada inteira (`plano`, vale para as parcelas seguintes). Duas aprovações
 *   diferentes para a mesma impressão = conflito.
 * - `historico`: a planilha do usuário. `plano` em CONFLITO (parcelas da mesma compra com destinos diferentes) bloqueia tudo o que vem da planilha para essa
 *   compra; senão o `plano` ativo; senão a impressão `mes` — só quando UM único mês casa e a fatura não tem mais linhas iguais do que o usuário classificou.
 */
export interface DecisaoDeCompra {
  categoria: string
  subcategoria: string
  compraId: number
  versao: number
  impressaoTipo: CompraBaseAtiva['tipo']
}

export type ResultadoDecisaoCompra = { tipo: 'nenhuma' } | { tipo: 'conflito' } | ({ tipo: 'decidida'; origem: 'aprovada' | 'historico' } & DecisaoDeCompra)

const decidida = (c: CompraBaseAtiva): ResultadoDecisaoCompra => ({ tipo: 'decidida', origem: c.origem, categoria: c.categoria, subcategoria: c.subcategoria, compraId: c.id, versao: c.versao, impressaoTipo: c.tipo })

export async function resolverDecisaoDeCompra(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<{ aprovada: ResultadoDecisaoCompra; historico: ResultadoDecisaoCompra }> {
  const nenhuma = { aprovada: { tipo: 'nenhuma' } as ResultadoDecisaoCompra, historico: { tipo: 'nenhuma' } as ResultadoDecisaoCompra }
  const identidade = await obterIdentidadeCompra(db, entidadeDefinitivaId)
  if (identidade === null) return nenhuma
  const imp = impressoesDaIdentidade(identidade)
  const compras = await buscarComprasBase(db, [imp.linha, imp.plano, ...imp.meses].filter((i): i is string => i !== null))
  if (compras.length === 0) return nenhuma

  // Multiplicidade: quantas linhas da MESMA fatura são esta mesma compra (gêmeas). Só lido quando preciso.
  const gemeas = new Map<'linha' | 'mes', number>()
  const linhasIguais = async (tipo: 'linha' | 'mes') => {
    if (!gemeas.has(tipo)) gemeas.set(tipo, await contarComprasGemeas(db, identidade.processamentoId, identidade, tipo === 'linha'))
    return gemeas.get(tipo)!
  }

  const achar = (origem: 'aprovada' | 'historico', tipo: CompraBaseAtiva['tipo'], impressao: string | null) => (impressao === null ? undefined : compras.find((c) => c.origem === origem && c.tipo === tipo && c.impressao === impressao))

  let aprovada: ResultadoDecisaoCompra = { tipo: 'nenhuma' }
  const linhaAprovada = achar('aprovada', 'linha', imp.linha)
  const planoAprovado = achar('aprovada', 'plano', imp.plano)
  if (linhaAprovada !== undefined) {
    if (linhaAprovada.estado === 'conflito') aprovada = { tipo: 'conflito' }
    else if ((await linhasIguais('linha')) <= linhaAprovada.multiplicidade) aprovada = decidida(linhaAprovada)
  } else if (planoAprovado !== undefined) {
    aprovada = planoAprovado.estado === 'conflito' ? { tipo: 'conflito' } : decidida(planoAprovado)
  }

  let historico: ResultadoDecisaoCompra = { tipo: 'nenhuma' }
  const planoHistorico = achar('historico', 'plano', imp.plano)
  const meses = compras.filter((c) => c.origem === 'historico' && c.tipo === 'mes' && imp.meses.includes(c.impressao))
  const mes = meses.length === 1 && (await linhasIguais('mes')) <= meses[0]!.multiplicidade ? meses[0]! : undefined
  const mesmoDestino = (a: CompraBaseAtiva, b: CompraBaseAtiva) => a.categoria === b.categoria && a.subcategoria === b.subcategoria
  if (planoHistorico?.estado === 'conflito') historico = { tipo: 'conflito' }
  // a própria linha registrada com um destino e as outras parcelas da mesma compra com outro: o usuário decidiu diferente para a mesma compra — conflito
  else if (planoHistorico !== undefined && mes !== undefined && !mesmoDestino(planoHistorico, mes)) historico = { tipo: 'conflito' }
  else if (planoHistorico !== undefined) historico = decidida(planoHistorico)
  else if (mes !== undefined) historico = decidida(mes)
  return { aprovada, historico }
}

/** Proveniência gravada na classificação (`regra_padrao_chave`): identifica a decisão de compra da base de conhecimento, sem valor nem texto. */
export const PREFIXO_PROVENIENCIA_COMPRA = 'base-compra:'
export const PREFIXO_PROVENIENCIA_APRENDIDA_BASE = 'base-aprendida:'
export const provenienciaCompra = (d: DecisaoDeCompra) => `${PREFIXO_PROVENIENCIA_COMPRA}${d.impressaoTipo}:${d.compraId}`
