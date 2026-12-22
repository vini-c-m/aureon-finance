import type { FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { formatarMesAno, formatarMoedaExibicao } from '../format'
import { motivosMensais } from '../financeiro/leituras-mensais'
import { textoParcial } from '../financeiro/texto-parcial'
import { marcarParciais } from './marcar-parciais'
import { categoriaQueMaisMudou, concentracaoTopN, numeroDelta, numeroInt, numeroMoeda, numeroPct, variacaoPercentualCategoria } from './calculos'
import type { InsightVisual, Mascarar, SelecaoInsights } from './tipos'

/**
 * Insights de Despesas (Resumo do mês). Função pura sobre o `FinanceiroMensalIpc` do mês escolhido: nada é calculado de novo no backend nem
 * reclassificado. O portão é o do próprio backend: `insights` vazio = promoção incompleta, vigência/Itaú/C6 não confirmados ou mês sem
 * movimentos — nesses casos os destaques que dependem dos totais são SUSPENSOS (nunca zero, nunca conclusão sobre total parcial); só o que
 * é fato independente do total (contagens/valores declarados à parte) continua, com a cobertura indicada.
 */

export interface EvidenciaRecorrencia {
  /** Estabelecimentos (nome normalizado do backend) presentes entre os maiores gastos em TODOS os meses lidos, do maior para o menor no mês atual. */
  nomes: string[]
  /** Meses distintos lidos (do mais antigo ao mais novo). */
  meses: PeriodoIpc[]
}

/** Meses lidos: um por vez, sempre o resumo do mês com `insights` liberados (cobertura integral); qualquer lacuna → sem evidência (nunca "recorrente" por palpite). */
export function evidenciaDeRecorrencia(leituras: ReadonlyArray<{ periodo: PeriodoIpc; resumo: FinanceiroMensalIpc }>, minimoMeses = 3): EvidenciaRecorrencia | null {
  if (leituras.length < minimoMeses) return null
  if (leituras.some((l) => !l.resumo.temCobertura || (l.resumo.insights ?? []).length === 0 || l.resumo.insightsParciais || !l.resumo.gastosPorEstabelecimento)) return null // recorrência nunca sobre mês parcial
  const atual = leituras[leituras.length - 1]!.resumo.gastosPorEstabelecimento!.itens
  const nomes = atual
    .map((i) => i.nome)
    .filter((nome) => nome !== 'Sem nome legível' && leituras.every((l) => l.resumo.gastosPorEstabelecimento!.itens.some((i) => i.nome === nome)))
  return nomes.length === 0 ? null : { nomes, meses: leituras.map((l) => l.periodo) }
}

const MES_CURTO = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
function listaMeses(meses: PeriodoIpc[]): string {
  const nomes = meses.map((m) => MES_CURTO[m.mes - 1]!)
  return nomes.length <= 1 ? (nomes[0] ?? '') : `${nomes.slice(0, -1).join(', ')} e ${nomes[nomes.length - 1]}`
}

export function selecionarInsightsDespesas(entrada: { resumo: FinanceiroMensalIpc; recorrencia: EvidenciaRecorrencia | null; recorrenciaIndisponivel?: string | null; mascarar: Mascarar }): SelecaoInsights {
  const { resumo, recorrencia, mascarar } = entrada
  const periodo = resumo.periodo
  const itens: InsightVisual[] = []
  const indisponiveis: string[] = []
  const moeda = (v: string) => mascarar(formatarMoedaExibicao(v))
  const mesAtual = formatarMesAno(periodo)

  if (!resumo.temCobertura) return { itens, indisponiveis, suspenso: null }
  const liberado = (resumo.insights ?? []).length > 0
  let suspenso: string | null = null

  if (liberado) {
    const comp = resumo.comparativo
    const anterior = comp.disponivel ? formatarMesAno(comp.periodoAnterior).toLowerCase() : null
    const parcialComp = comp.disponivel && comp.parcial ? `Comparação parcial: ${textoParcial(comp.parcial.motivos)}.` : undefined

    if (comp.disponivel) {
      const alta = categoriaQueMaisMudou(comp, 'mais')
      const queda = categoriaQueMaisMudou(comp, 'menos')
      for (const [c, id, rotulo, sinal] of [[alta, 'despesas-alta', 'Categoria em alta', ''], [queda, 'despesas-queda', 'Categoria em queda', '-']] as const) {
        if (!c) continue
        const pct = variacaoPercentualCategoria(c)
        itens.push({
          id,
          icone: sinal === '' ? '↑' : '↓',
          rotulo,
          numero: numeroDelta(sinal === '' ? c.variacao : `-${c.variacao}`, mascarar),
          frase: `${c.categoria}: ${moeda(c.anterior)} → ${moeda(c.atual)} em relação a ${anterior}${pct !== null ? ` (${pct > 0 ? '+' : ''}${pct}%)` : ''}.`,
          ressalva: parcialComp,
          cta: 'Ver o que mudou',
          destino: { tela: 'financeiro', periodo, alvo: 'despesas-mudancas' }
        })
      }
    } else {
      indisponiveis.push('comparação com o mês anterior: sem cobertura comparável')
    }

    const top = (resumo.insights ?? []).find((i) => i.tipo === 'concentracaoCategoria')
    if (top && top.tipo === 'concentracaoCategoria') {
      const top3 = concentracaoTopN(resumo.despesasPorCategoria, 3)
      itens.push({
        id: 'despesas-concentracao',
        icone: '◔',
        rotulo: 'Concentração',
        numero: numeroPct(top.percentual),
        frase: `das despesas categorizadas estão em ${top.categoria}${top3 ? `; as 3 maiores categorias somam ${top3.percentual}%` : ''}.`,
        ressalva: 'Percentual sobre o total categorizado, não sobre todas as saídas.',
        cta: 'Ver categorias',
        destino: { tela: 'financeiro', periodo, categoriaFixada: top.categoria, alvo: 'despesas-categorias' }
      })
    }

    const est = resumo.gastosPorEstabelecimento?.itens[0]
    if (est) {
      itens.push({
        id: 'despesas-estabelecimento',
        icone: '⌂',
        rotulo: 'Onde mais gastei',
        numero: numeroMoeda(est.valor, mascarar),
        frase: `${est.nome} lidera os estabelecimentos do mês (${est.quantidade} ${est.quantidade === 1 ? 'compra' : 'compras'}).`,
        cta: 'Ver estabelecimentos',
        destino: { tela: 'financeiro', periodo, alvo: 'despesas-estabelecimentos' }
      })
    }

    const maior = resumo.maiorDespesa
    if (maior) {
      itens.push({
        id: 'despesas-maior',
        icone: '▲',
        rotulo: 'Maior despesa individual',
        numero: numeroMoeda(maior.valor, mascarar),
        frase: `${maior.descricao}, a maior despesa de consumo de ${mesAtual.toLowerCase()}.`,
        ressalva: 'Fato do mês, não um alerta: inclui gastos fixos.',
        cta: 'Ver a movimentação',
        destino: { tela: 'movimentacoes', periodo, busca: maior.descricao }
      })
    }

    if (recorrencia) {
      itens.push({
        id: 'despesas-recorrentes',
        icone: '↻',
        rotulo: 'Presentes mês a mês',
        numero: numeroInt(recorrencia.nomes.length),
        frase: `${recorrencia.nomes.length === 1 ? 'estabelecimento aparece' : 'estabelecimentos aparecem'} entre os maiores gastos em ${recorrencia.meses.length} meses distintos (${listaMeses(recorrencia.meses)}): ${recorrencia.nomes.slice(0, 2).join(', ')}${recorrencia.nomes.length > 2 ? '…' : ''}.`,
        ressalva: 'Mesmo nome em meses distintos; não indica contrato, assinatura nem valor fixo.',
        cta: 'Ver estabelecimentos',
        destino: { tela: 'financeiro', periodo, alvo: 'despesas-estabelecimentos' }
      })
    } else if (entrada.recorrenciaIndisponivel) {
      indisponiveis.push(entrada.recorrenciaIndisponivel)
    }
    if (resumo.insightsParciais) marcarParciais(itens, resumo.insightsParciais.motivos)
  } else {
    const motivos = motivosMensais(resumo)
    suspenso = `Destaques sobre os totais suspensos: ${motivos.length > 0 ? motivos.join('; ') : 'os totais deste mês ainda não podem ser apresentados como confirmados'}.`
  }

  // Fatos independentes do total do mês (declarados à parte): continuam com a cobertura indicada.
  const sem = resumo.saidasSemFinalidade
  if (sem && sem.quantidade > 0) {
    itens.push({
      id: 'despesas-sem-finalidade',
      tom: 'atencao',
      icone: '?',
      rotulo: 'Sem finalidade',
      numero: numeroInt(sem.quantidade),
      frase: `PIX/TED (${moeda(sem.valor)}) ficam nas saídas, mas não viram despesa.`,
      cta: 'Identificar',
      destino: { tela: 'movimentacoes', periodo, sub: 'sem-finalidade' }
    })
  }
  const cartoes = resumo.cartoesForaDosTotais
  if (cartoes && !cartoes.indisponivel && cartoes.itens.length > 0) {
    itens.push({
      id: 'despesas-cartoes-fora',
      tom: 'atencao',
      icone: '!',
      rotulo: 'Cartão fora dos totais',
      numero: numeroInt(cartoes.itens.length),
      frase: `${cartoes.itens.length === 1 ? 'gasto de cartão ainda fora dos totais' : 'gastos de cartão ainda fora dos totais'} (de qualquer mês).`,
      cta: 'Ver cartões',
      destino: { tela: 'financeiro', periodo, gaveta: 'cartoes' }
    })
  }

  return { itens, indisponiveis, suspenso }
}
