/**
 * Motor de avaliação: RegistroExtraido → Proposta → avaliação
 * determinística → ProntaParaConfirmacao OU NecessitaDecisao. Puro,
 * determinístico, sem acesso a SQLite/IPC/UI — recebe dados já carregados
 * pela camada de aplicação e devolve um resultado igualmente estruturado.
 *
 * "Pronta" aqui significa só que o motor não identifica decisão humana
 * restante dentro das regras atualmente implementadas — nunca promove
 * nada para Transacao/PosicaoObservada/ReceitaInvestimento (isso é
 * incremento futuro, explicitamente transacional).
 *
 * Catálogo de tipos deliberadamente pequeno (F2-B ponto 6): cada tipo
 * existe porque há uma pergunta real, um efeito real e opções reais no
 * domínio como ele existe hoje — não uma lacuna preenchida por
 * conveniência. Hoje nenhum item gera decisão: o BTG Receita sem `dataLiquidacao`
 * (único tipo que já gerou) virou "a receber" — ver `ResultadoAvaliacaoItem`. Histórico:
 * o product-spec (§23) exige ao
 * menos uma data para Revenue e permite perguntar quando titular A pode
 * esclarecer uma alternativa real; nenhum outro campo ausente hoje (
 * categoriaEmissor do C6, portadorObservado do Itaú, precoMedio do BTG)
 * bloqueia algo que este domínio efetivamente implementa ainda — Categoria
 * Aureon, titularidade e Conta/Cartão canônicos não existem como entidades
 * neste projeto, então não há opções reais para oferecer (F2-B ponto 6:
 * "se não conseguir responder [quais opções válidas existem], não crie o
 * tipo").
 */

export type TipoDecisao = 'btg-receita-data-liquidacao-ausente'

/** Estrutura da resposta esperada — nunca copy de UI. A aplicação traduz para texto humano. */
export type OpcaoResposta = { tipoResposta: 'data_iso' }

export interface DecisaoNecessaria {
  tipo: TipoDecisao
  /**
   * Chave estável quando a MESMA resposta resolve provadamente vários
   * itens (F2-B ponto 4/13) — nunca inferida por similaridade textual,
   * substring ou proximidade de valor. `null` quando não há identidade
   * semântica segura: a decisão vale só para os itens explicitamente
   * associados a ela.
   */
  chaveSemantica: string | null
  itensPropostoIds: number[]
  opcoes: OpcaoResposta
}

export type ResultadoAvaliacaoItem =
  | { estado: 'pronta' }
  /**
   * Provento provisionado SEM data (BTG "Valores em Trânsito", data "N/D"): não é decisão humana (spec 03 §19: liquidação futura não é pergunta;
   * campo obrigatório só gera decisão com alternativas fundamentadas) e não é receita (exige ao menos uma data). Fica como "a receber": nunca
   * promovido, nunca somado a recebido. O recebimento real chega pelo crédito na Conta Corrente.
   */
  | { estado: 'a_receber' }
  | { estado: 'necessita_decisao'; decisoes: DecisaoNecessaria[] }

/**
 * Item já carregado da persistência F2-A (`item_proposto`), pronto para
 * avaliação. `decisoesResolvidas` são os tipos de decisão já aplicados a
 * este item (F2-B ponto 14: reavaliação) — dado simples fornecido pelo
 * chamador, nunca uma consulta feita dentro desta função.
 */
export interface ItemParaAvaliar {
  itemPropostoId: number
  /** `item_proposto.tipo` (ex.: 'receita-btg', 'lancamento-fatura-itau'). */
  tipo: string
  payload: unknown
  decisoesResolvidas: readonly TipoDecisao[]
}

function identificarCausas(item: ItemParaAvaliar): DecisaoNecessaria[] {
  // Todos os demais tipos hoje (lancamento-banco-a, posicao-btg, lancamento-c6,
  // lancamento-fatura-c6, lancamento-fatura-itau) não têm nenhum tipo de decisão
  // sustentado pelas regras atualmente implementadas — sempre prontos.
  return []
}

/** Pura e determinística: mesmo item + mesmas decisões conhecidas → mesmo resultado, sempre. */
export function avaliarItem(item: ItemParaAvaliar): ResultadoAvaliacaoItem {
  if (item.tipo === 'receita-btg' && (item.payload as { dataLiquidacao: string | null }).dataLiquidacao === null) {
    // Data informada por uma pessoa ANTES desta regra continua valendo (decisão resolvida → segue o caminho de sempre, pronta).
    return item.decisoesResolvidas.includes('btg-receita-data-liquidacao-ausente') ? { estado: 'pronta' } : { estado: 'a_receber' }
  }
  const causas = identificarCausas(item).filter((decisao) => !item.decisoesResolvidas.includes(decisao.tipo))
  if (causas.length === 0) return { estado: 'pronta' }
  return { estado: 'necessita_decisao', decisoes: causas }
}

export interface GrupoDecisao {
  tipo: TipoDecisao
  chaveSemantica: string | null
  itensPropostoIds: number[]
  opcoes: OpcaoResposta
}

/**
 * Avalia um conjunto e agrupa decisões que comprovadamente compartilham
 * `chaveSemantica` (mesmo `tipo` + mesma chave não nula) em um único
 * grupo — nunca por heurística. Itens sem chave semântica nunca se
 * agrupam entre si, mesmo que o `tipo` da decisão seja o mesmo.
 */
export function avaliarConjunto(itens: readonly ItemParaAvaliar[]): {
  prontos: number[]
  aReceber: number[]
  grupos: GrupoDecisao[]
} {
  const prontos: number[] = []
  const aReceber: number[] = []
  const grupos = new Map<string, GrupoDecisao>()

  for (const item of itens) {
    const resultado = avaliarItem(item)
    if (resultado.estado === 'pronta') {
      prontos.push(item.itemPropostoId)
      continue
    }
    if (resultado.estado === 'a_receber') {
      aReceber.push(item.itemPropostoId)
      continue
    }
    for (const decisao of resultado.decisoes) {
      const chaveAgrupamento =
        decisao.chaveSemantica !== null
          ? `${decisao.tipo}:chave:${decisao.chaveSemantica}`
          : `${decisao.tipo}:item:${item.itemPropostoId}`
      const existente = grupos.get(chaveAgrupamento)
      if (existente) {
        existente.itensPropostoIds.push(...decisao.itensPropostoIds)
      } else {
        grupos.set(chaveAgrupamento, { ...decisao, itensPropostoIds: [...decisao.itensPropostoIds] })
      }
    }
  }

  return { prontos, aReceber, grupos: [...grupos.values()] }
}
