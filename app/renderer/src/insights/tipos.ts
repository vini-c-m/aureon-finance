import type { PeriodoIpc } from '../../../application/ipc-contract'
import type { SubAbaMovimentacoes } from '../despesas/DespesasContexto'

/**
 * Aureon Insights — vocabulário visual. Um insight é só APRESENTAÇÃO de um número que o backend já entregou (ou de uma
 * razão exata entre números do backend, em centavos inteiros): nunca decide regra financeira, nunca julga "bom/ruim".
 * Cada tela monta a sua lista com um seletor puro (`selecionar-*.ts`); os componentes visuais não conhecem regra nenhuma.
 */
export type TipoNumeroInsight = 'moeda' | 'delta' | 'pct' | 'pp' | 'int' | 'texto'

export interface NumeroInsight {
  /** Texto final EXATO exibido (já formatado e, com "Ocultar valores", já mascarado). */
  texto: string
  tipo: TipoNumeroInsight
  /** Valor numérico só para a trajetória da animação (nunca o que fica no DOM). Ausente = sem animação. */
  valor?: number
  /** `true` quando `texto` foi mascarado: nada anima nem vaza. */
  mascarado?: boolean
}

/** Para onde o clique leva: sempre a tela, o mês e o recorte exatos do dado que originou o destaque. */
export type DestinoInsight =
  | { tela: 'financeiro'; periodo: PeriodoIpc; categoriaFixada?: string; alvo?: AlvoInsight; gaveta?: 'cartoes' | 'pendencias' }
  | { tela: 'movimentacoes'; periodo: PeriodoIpc; categoria?: string; sub?: SubAbaMovimentacoes; busca?: string }
  | { tela: 'patrimonio'; periodo: PeriodoIpc; categoriaFixada?: string; alvo?: AlvoInsight; gaveta?: 'semclass' | 'btg' | 'jcp' | 'competencia' | 'pendencias' | 'fontes' }
  | { tela: 'patrimonio-carteira'; periodo: PeriodoIpc; categoria?: string }
  | { tela: 'patrimonio-proventos'; periodo: PeriodoIpc }
  | { tela: 'performance'; periodo: PeriodoIpc }
  | { tela: 'pendencias' }

/** Elementos que recebem o pulso de "é aqui" depois do clique (`data-insight-alvo`). */
export type AlvoInsight = 'despesas-resultado' | 'despesas-categorias' | 'despesas-mudancas' | 'despesas-estabelecimentos' | 'patrimonio-composicao' | 'patrimonio-evolucao'

export type TomInsight = 'padrao' | 'atencao'

export interface InsightVisual {
  /** Estável entre meses (permite animar do valor anterior para o novo). */
  id: string
  tom?: TomInsight
  /** Glifo decorativo (aria-hidden). */
  icone: string
  rotulo: string
  numero?: NumeroInsight
  frase: string
  ressalva?: string
  /** Os MESMOS dados da frase e da ressalva em linhas curtas, para o cartão do letreiro de Patrimônio. Ausente = usa frase e ressalva. */
  cartao?: { apoio: string[]; nota?: string }
  cta?: string
  destino?: DestinoInsight
}

/** Resultado de um seletor: o que aparece, o que ficou de fora (com o motivo) e a suspensão por dado incompleto, se houver. */
export interface SelecaoInsights {
  itens: InsightVisual[]
  /** Destaques que não puderam ser calculados neste recorte, cada um com o motivo (cobertura declarada, nunca zero). */
  indisponiveis: string[]
  /** Dado do mês incompleto: os destaques que dependem dele foram suspensos. `null` = nada suspenso. */
  suspenso: string | null
}

export type Mascarar = (texto: string) => string
