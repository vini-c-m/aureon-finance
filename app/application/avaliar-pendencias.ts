import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import {
  avaliarConjunto,
  type ItemParaAvaliar,
  type TipoDecisao
} from '../domain/avaliacao-proposta.js'
import { lerPayloadValidado, VALIDADORES_PROPOSTA } from '../persistence/validadores-payload.js'
import {
  aplicarDecisao,
  buscarDecisoesResolvidasPorItem,
  buscarItensPropostos,
  type ItemPropostoPersistido
} from '../persistence/repositorio-decisao.js'
import { buscarItensJaConfirmados } from '../persistence/repositorio-promocao.js'
import type {
  AplicarDecisaoInput as AplicarDecisaoInputIpc,
  AplicarDecisaoResult,
  GrupoDecisaoNecessaria,
  ResumoPendencias
} from './ipc-contract.js'

/** Payload de IPC malformado para aplicarDecisao — validação de fronteira defensiva, mesmo padrão de `processar-documento.ts`. */
export class PayloadDecisaoInvalidoError extends Error {}

export function validarAplicarDecisaoInput(input: unknown): AplicarDecisaoInputIpc {
  if (typeof input !== 'object' || input === null) {
    throw new PayloadDecisaoInvalidoError('payload ausente')
  }
  const { tipo, itensPropostoIds, resposta } = input as Record<string, unknown>

  if (typeof tipo !== 'string' || tipo.trim() === '') {
    throw new PayloadDecisaoInvalidoError('tipo inválido')
  }
  if (!Array.isArray(itensPropostoIds) || itensPropostoIds.length === 0 || !itensPropostoIds.every((id) => typeof id === 'number' && Number.isInteger(id))) {
    throw new PayloadDecisaoInvalidoError('itensPropostoIds inválido')
  }
  if (typeof resposta !== 'object' || resposta === null) {
    throw new PayloadDecisaoInvalidoError('resposta inválida')
  }

  return { tipo, itensPropostoIds: itensPropostoIds as number[], resposta: resposta as AplicarDecisaoInputIpc['resposta'] }
}

/**
 * Orquestração do motor de avaliação: carrega itens já persistidos
 * pela F2-A, monta o estado plano que a regra pura de domínio precisa
 * (`app/domain/avaliacao-proposta.ts`) e traduz o resultado para o
 * contrato seguro de IPC — nunca payload bruto, hash ou id técnico
 * desnecessário. A regra de domínio em si nunca toca o banco.
 */

async function montarItensParaAvaliar(
  db: Kysely<Database>,
  itensPersistidos: readonly ItemPropostoPersistido[]
): Promise<ItemParaAvaliar[]> {
  const ids = itensPersistidos.map((i) => i.itemPropostoId)
  const decisoesResolvidasPorItem = await buscarDecisoesResolvidasPorItem(db, ids)

  return itensPersistidos.map((item) => ({
    itemPropostoId: item.itemPropostoId,
    tipo: item.tipo,
    payload: lerPayloadValidado(item.payloadJson, item.tipo, VALIDADORES_PROPOSTA),
    decisoesResolvidas: (decisoesResolvidasPorItem.get(item.itemPropostoId) ?? []) as TipoDecisao[]
  }))
}

/** Evidência mínima e segura por tipo de decisão — nunca o payload inteiro, nunca copy de UI. */
function extrairEvidencia(tipo: TipoDecisao, payload: unknown): { descricao: string; valor: number } {
  if (tipo === 'btg-receita-data-liquidacao-ausente') {
    const p = payload as { descricao: string; valor: number }
    return { descricao: p.descricao, valor: p.valor }
  }
  // Defensivo: nenhum outro tipo existe hoje (app/domain/avaliacao-proposta.ts só produz este).
  return { descricao: '', valor: 0 }
}

/**
 * Descrição textual mínima por item, sem valor financeiro (F2-C: "renderer
 * nunca recebe valor financeiro confiável" fora da entidade definitiva).
 */
function extrairDescricaoItem(tipo: string, payload: unknown): string {
  const p = payload as Record<string, unknown>
  switch (tipo) {
    case 'lancamento-banco-a':
    case 'lancamento-manual':
      return String(p['descricaoLancamento'] ?? '')
    case 'lancamento-c6':
      return String(p['titulo'] ?? '')
    case 'lancamento-fatura-c6':
    case 'lancamento-fatura-itau':
    case 'lancamento-fatura-santander':
    case 'receita-btg':
      return String(p['descricao'] ?? '')
    case 'posicao-btg':
      return String(p['nomeAtivo'] ?? '')
    default:
      return ''
  }
}

export async function obterResumoPendencias(db: Kysely<Database>): Promise<ResumoPendencias> {
  const todosOsItens = await buscarItensPropostos(db)
  const jaConfirmados = await buscarItensJaConfirmados(db)
  // Item já promovido a entidade definitiva não é mais "proposta" a avaliar — nunca reaparece
  // como pronto/pendente (F2-C: confirmação é definitiva, a UI reflete isso desaparecendo o item).
  const itensPersistidos = todosOsItens.filter((i) => !jaConfirmados.has(i.itemPropostoId))
  const itensParaAvaliar = await montarItensParaAvaliar(db, itensPersistidos)
  const payloadPorItem = new Map(itensParaAvaliar.map((i) => [i.itemPropostoId, i.payload]))

  const { prontos, grupos } = avaliarConjunto(itensParaAvaliar)

  const gruposIpc: GrupoDecisaoNecessaria[] = grupos.map((grupo) => ({
    tipo: grupo.tipo,
    itensAfetados: grupo.itensPropostoIds.length,
    opcoes: grupo.opcoes,
    itens: grupo.itensPropostoIds.map((id) => ({
      itemPropostoId: id,
      ...extrairEvidencia(grupo.tipo, payloadPorItem.get(id))
    }))
  }))

  const necessitaDecisao = grupos.reduce((soma, g) => soma + g.itensPropostoIds.length, 0)

  const itensProntos = prontos.map((id) => {
    const tipoItem = itensPersistidos.find((i) => i.itemPropostoId === id)!.tipo
    return { itemPropostoId: id, tipo: tipoItem, descricao: extrairDescricaoItem(tipoItem, payloadPorItem.get(id)) }
  })

  return { prontas: prontos.length, necessitaDecisao, grupos: gruposIpc, itensProntos }
}

const MENSAGEM_DECISAO_INVALIDA = 'Não foi possível aplicar esta decisão. Os itens podem já ter sido resolvidos ou o conjunto mudou — reabra Pendências e tente novamente.'

/**
 * Reavalia o conjunto informado ANTES de aplicar (nunca confia num grupo
 * computado por uma chamada anterior) — garante que `chaveSemantica` usada
 * na persistência é sempre derivada da mesma forma que a avaliação, e que
 * o conjunto de itens realmente corresponde a uma decisão pendente atual
 * (product-spec §28: "o conjunto não cresce entre prévia e aplicação").
 */
export async function aplicarDecisaoEReavaliar(
  db: Kysely<Database>,
  input: AplicarDecisaoInputIpc
): Promise<AplicarDecisaoResult> {
  if (input.itensPropostoIds.length === 0) {
    return { aplicado: false, reaproveitado: false, mensagem: MENSAGEM_DECISAO_INVALIDA }
  }

  const itensPersistidos = await buscarItensPropostos(db)
  const relevantes = itensPersistidos.filter((i) => input.itensPropostoIds.includes(i.itemPropostoId))
  if (relevantes.length !== input.itensPropostoIds.length) {
    return { aplicado: false, reaproveitado: false, mensagem: MENSAGEM_DECISAO_INVALIDA }
  }

  const itensParaAvaliar = await montarItensParaAvaliar(db, relevantes)
  const { grupos } = avaliarConjunto(itensParaAvaliar)

  const idsAlvoOrdenados = [...input.itensPropostoIds].sort((a, b) => a - b)
  const grupoAlvo = grupos.find((g) => {
    if (g.tipo !== input.tipo) return false
    const idsGrupoOrdenados = [...g.itensPropostoIds].sort((a, b) => a - b)
    return (
      idsGrupoOrdenados.length === idsAlvoOrdenados.length &&
      idsGrupoOrdenados.every((id, indice) => id === idsAlvoOrdenados[indice])
    )
  })

  if (!grupoAlvo) {
    return { aplicado: false, reaproveitado: false, mensagem: MENSAGEM_DECISAO_INVALIDA }
  }

  try {
    const resultado = await aplicarDecisao(db, {
      tipo: input.tipo,
      chaveSemantica: grupoAlvo.chaveSemantica,
      itensPropostoIds: input.itensPropostoIds,
      resposta: input.resposta
    })
    return { aplicado: true, reaproveitado: resultado.reaproveitado }
  } catch {
    return { aplicado: false, reaproveitado: false, mensagem: MENSAGEM_DECISAO_INVALIDA }
  }
}
