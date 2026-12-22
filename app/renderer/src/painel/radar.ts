import type { FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { DOMINIO_DA_FONTE, type DecisaoPendente, type DecisoesPendentes, type FonteDecisao } from '../home/useDecisoesPendentes'
import { formatarMoedaExibicao } from '../format'
import type { DestinoInsight, Mascarar } from '../insights/tipos'

/**
 * Radar financeiro: PRIORIZAÇÃO e NAVEGAÇÃO sobre o que o app já sabe. Nada é calculado nem criado aqui: cada linha repete uma contagem que já existe (os mesmos contratos de
 * Pendências via `useDecisoesPendentes` e campos do resumo do mês já lidos) e leva ao lugar onde ela é resolvida. Ordem fixa: "Precisa de você" → "Para conferir" → informativos.
 * Fonte que não pôde ser lida nunca vira "nada pendente".
 */
export type NivelRadar = 'precisa' | 'conferir' | 'info'
export type DominioRadar = 'home' | 'despesas' | 'patrimonio'

export interface ItemRadar {
  id: string
  nivel: NivelRadar
  rotulo: string
  detalhe?: string
  /** Contagem própria da linha (decisões já trazem a contagem no rótulo, então ficam sem). */
  quantidade?: number
  destino: DestinoInsight
}

export interface EntradaRadar {
  dominio: DominioRadar
  decisoes: DecisoesPendentes
  periodo: PeriodoIpc | null
  /** Resumo do mês já lido (Home e Despesas). */
  resumo?: FinanceiroMensalIpc | null
  /** "A classificar" da Home (não é decisão bloqueante). */
  aClassificar?: number | null
  /** Contas BTG suspensas (Patrimônio): só informativo. */
  contasBtgSuspensas?: number
  mascarar: Mascarar
}

const GAVETA_PATRIMONIO: Partial<Record<FonteDecisao, 'semclass' | 'btg' | 'jcp' | 'competencia'>> = {
  ativosSemClassificacao: 'semclass',
  fluxosContaBtg: 'btg',
  rendaPendenteQualificacao: 'jcp',
  competencia: 'competencia'
}

function destinoDaDecisao(dominio: DominioRadar, periodo: PeriodoIpc | null, d: DecisaoPendente): DestinoInsight {
  if (dominio === 'home' || !periodo) return { tela: 'pendencias' }
  if (dominio === 'patrimonio') return { tela: 'patrimonio', periodo, gaveta: GAVETA_PATRIMONIO[d.fonte] ?? 'pendencias' }
  return { tela: 'financeiro', periodo, gaveta: 'pendencias' }
}

export function montarRadar(e: EntradaRadar): { itens: ItemRadar[]; incompleto: boolean; lido: boolean } {
  const { dominio, decisoes, periodo, resumo, mascarar } = e
  const itens: ItemRadar[] = []
  const doDominio = decisoes.decisoes.filter((d) => dominio === 'home' || DOMINIO_DA_FONTE[d.fonte] === dominio)

  for (const d of doDominio) {
    itens.push({ id: `decisao-${d.fonte}`, nivel: d.nivel === 'precisa-de-voce' ? 'precisa' : 'conferir', rotulo: d.titulo, detalhe: d.detalhe, destino: destinoDaDecisao(dominio, periodo, d) })
  }

  // Contagens já lidas do mês (nunca recalculadas): ficam em "Para conferir".
  if (resumo && periodo && dominio !== 'patrimonio') {
    const sem = resumo.saidasSemFinalidade
    if (sem && sem.quantidade > 0) {
      itens.push({ id: 'sem-finalidade', nivel: 'conferir', rotulo: 'PIX/TED sem finalidade', detalhe: `${mascarar(formatarMoedaExibicao(sem.valor))} ficam nas saídas, mas não viram despesa`, quantidade: sem.quantidade, destino: { tela: 'movimentacoes', periodo, sub: 'sem-finalidade' } })
    }
    const amb = resumo.fluxo.ambiguosQuantidade
    // O mesmo conjunto já aparece como decisão (créditos de fatura a decidir): não repete a linha nem a contagem.
    if (amb > 0 && !doDominio.some((d) => d.fonte === 'creditosFaturaAmbiguos')) itens.push({ id: 'ambiguos', nivel: 'conferir', rotulo: 'Sem direção confirmada', detalhe: `${mascarar(formatarMoedaExibicao(resumo.fluxo.ambiguosValor))} fora de Entradas e Saídas`, quantidade: amb, destino: { tela: 'movimentacoes', periodo } })
    const cartoes = resumo.cartoesForaDosTotais
    if (cartoes && !cartoes.indisponivel && cartoes.itens.length > 0) {
      itens.push({ id: 'cartoes-fora', nivel: 'conferir', rotulo: 'Cartão fora dos totais', detalhe: 'gasto de cartão ainda fora dos totais (de qualquer mês)', quantidade: cartoes.itens.length, destino: { tela: 'financeiro', periodo, gaveta: 'cartoes' } })
    }
  }
  if (dominio === 'home' && e.aClassificar && e.aClassificar > 0 && periodo) {
    itens.push({ id: 'a-classificar', nivel: 'conferir', rotulo: 'A classificar', detalhe: 'movimentações sem finalidade específica (não bloqueia nada)', quantidade: e.aClassificar, destino: { tela: 'movimentacoes', periodo, sub: 'a-classificar' } })
  }
  if (dominio === 'patrimonio' && e.contasBtgSuspensas && e.contasBtgSuspensas > 0 && periodo) {
    itens.push({ id: 'btg-suspensa', nivel: 'info', rotulo: 'Conta BTG suspensa', detalhe: 'a cobertura do mês é parcial; o valor é o identificado', quantidade: e.contasBtgSuspensas, destino: { tela: 'patrimonio', periodo, gaveta: 'fontes' } })
  }
  if (decisoes.incompleto) {
    itens.push({ id: 'leitura-incompleta', nivel: 'info', rotulo: 'Alguma fonte não pôde ser lida', detalhe: 'pode haver outras pendências além das listadas', destino: dominio === 'home' || !periodo ? { tela: 'pendencias' } : dominio === 'patrimonio' ? { tela: 'patrimonio', periodo, gaveta: 'pendencias' } : { tela: 'financeiro', periodo, gaveta: 'pendencias' } })
  }

  const ordem: Record<NivelRadar, number> = { precisa: 0, conferir: 1, info: 2 }
  itens.sort((a, b) => ordem[a.nivel] - ordem[b.nivel])
  return { itens, incompleto: decisoes.incompleto, lido: decisoes.estado === 'pronto' }
}
