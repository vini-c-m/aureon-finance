import { textoProventosIndisponivel } from './texto-proventos'
import type { EvolucaoPatrimonialIpc, FinanceiroMensalIpc, PeriodoIpc, RendasRecebidasMensalIpc } from '../../../application/ipc-contract'
import { formatarMesAno, formatarMoedaExibicao } from '../format'
import { motivosMensais } from '../financeiro/leituras-mensais'
import { textoParcial } from '../financeiro/texto-parcial'
import { marcarParciais } from './marcar-parciais'
import { categoriaQueMaisMudou, numeroDelta, numeroInt, numeroMoeda, pontoEvolucao, textoPercentualUmaCasa, variacaoPercentualCategoria } from './calculos'
import type { InsightVisual, Mascarar, SelecaoInsights } from './tipos'

export type Leitura<T> = T | 'erro' | null

/**
 * Insights da Home para o mês escolhido no gráfico de Fluxo. Cada bloco depende da SUA fonte e só dela
 *  - fluxo (resultado, comparativo, categorias): `financeiro.resumoMensal`, com o portão do backend (`insights` vazio = totais parciais → suspensos);
 *  - saldo do patrimônio: `patrimonio.evolucao` (fonte Ativos), independente do fluxo; variação do SALDO, nunca rentabilidade;
 *  - proventos: `rendasRecebidas.mensal`, com a cobertura própria;
 *  - decisões: os mesmos contratos de Pendências (fonte não lida ≠ zero).
 * Fonte ainda carregando (`null`) simplesmente não entra; fonte com erro entra como "indisponível", nunca como zero.
 */
export function selecionarInsightsHome(entrada: {
  periodo: PeriodoIpc
  resumo: Leitura<FinanceiroMensalIpc>
  evolucao: Leitura<EvolucaoPatrimonialIpc>
  rendas: Leitura<RendasRecebidasMensalIpc>
  decisoes: number | null
  mascarar: Mascarar
}): SelecaoInsights {
  const { periodo, resumo, evolucao, rendas, decisoes, mascarar } = entrada
  const itens: InsightVisual[] = []
  const indisponiveis: string[] = []
  const mes = formatarMesAno(periodo)
  const moeda = (v: string) => mascarar(formatarMoedaExibicao(v))
  let suspenso: string | null = null

  // ----- fluxo -----
  if (resumo === 'erro') {
    indisponiveis.push('fluxo do mês: leitura indisponível (isto não é zero)')
  } else if (resumo !== null && resumo.temCobertura) {
    if ((resumo.insights ?? []).length > 0) {
      const res = (resumo.insights ?? []).find((i) => i.tipo === 'resultadoMes')
      if (res && res.tipo === 'resultadoMes') {
        itens.push({
          id: 'home-resultado',
          icone: '=',
          rotulo: 'Resultado do mês',
          numero: numeroDelta(res.valor, mascarar),
          frase: `Entradas − Saídas do fluxo observado em ${mes.toLowerCase()}.`,
          ressalva: 'Fluxo de caixa observado, não é lucro: exclui fatura, transferência própria e aportes.',
          cta: 'Ver o resumo do mês',
          destino: { tela: 'financeiro', periodo, alvo: 'despesas-resultado' }
        })
      }
      const comp = resumo.comparativo
      if (comp.disponivel) {
        const anterior = formatarMesAno(comp.periodoAnterior).toLowerCase()
        itens.push({
          id: 'home-variacao-resultado',
          icone: '↕',
          rotulo: `Em relação a ${anterior}`,
          numero: numeroDelta(comp.resultadoDeltaValor, mascarar),
          frase: `Variação do resultado entre ${anterior} e ${mes.toLowerCase()}.`,
          ressalva: comp.parcial ? `Comparação parcial: ${textoParcial(comp.parcial.motivos)}.` : undefined,
          cta: 'Ver o resumo do mês',
          destino: { tela: 'financeiro', periodo, alvo: 'despesas-resultado' }
        })
      } else {
        indisponiveis.push('comparação com o mês anterior: sem cobertura comparável')
      }
      const topo = (resumo.insights ?? []).find((i) => i.tipo === 'categoriaMaiorValor')
      if (topo && topo.tipo === 'categoriaMaiorValor') {
        itens.push({
          id: 'home-maior-categoria',
          icone: '◔',
          rotulo: 'Maior categoria',
          numero: numeroMoeda(topo.valor, mascarar),
          frase: `${topo.categoria} é a maior categoria de despesa do mês.`,
          cta: 'Ver as movimentações',
          destino: { tela: 'movimentacoes', periodo, categoria: topo.categoria }
        })
      }
      if (comp.disponivel) {
        const mu = categoriaQueMaisMudou(comp)
        if (mu) {
          const pct = variacaoPercentualCategoria(mu)
          itens.push({
            id: 'home-mais-mudou',
            icone: mu.sentido === 'mais' ? '↑' : '↓',
            rotulo: 'O que mais mudou',
            numero: numeroDelta(mu.sentido === 'mais' ? mu.variacao : `-${mu.variacao}`, mascarar),
            frase: `${mu.categoria}: ${mu.sentido === 'mais' ? 'gastou mais' : 'gastou menos'} que no mês anterior${pct !== null ? ` (${pct > 0 ? '+' : ''}${pct}%)` : ''}.`,
            cta: 'Ver o que mudou',
            destino: { tela: 'financeiro', periodo, alvo: 'despesas-mudancas' }
          })
        }
      }
      const amb = (resumo.insights ?? []).find((i) => i.tipo === 'ambiguosPresentes')
      if (amb && amb.tipo === 'ambiguosPresentes') {
        itens.push({
          id: 'home-ambiguos',
          tom: 'atencao',
          icone: '?',
          rotulo: 'Sem direção confirmada',
          numero: numeroInt(amb.quantidade),
          frase: `${amb.quantidade === 1 ? 'movimentação' : 'movimentações'} (${moeda(amb.valor)}) fora de Entradas e Saídas.`,
          cta: 'Ver as movimentações',
          destino: { tela: 'movimentacoes', periodo }
        })
      }
      if (resumo.insightsParciais) marcarParciais(itens, resumo.insightsParciais.motivos)
    } else {
      const motivos = motivosMensais(resumo)
      suspenso = `Destaques de fluxo suspensos: ${motivos.length > 0 ? motivos.join('; ') : 'os totais do mês ainda não podem ser apresentados como confirmados'}.`
    }
  } else if (resumo !== null) {
    indisponiveis.push(`fluxo: sem movimentações organizadas em ${mes.toLowerCase()}`)
  }

  // ----- saldo do patrimônio (fonte Ativos) -----
  if (evolucao === 'erro') {
    indisponiveis.push('saldo do patrimônio: leitura indisponível')
  } else if (evolucao !== null) {
    const ponto = pontoEvolucao(evolucao, 'Ativos', periodo)
    if (!ponto) indisponiveis.push(`saldo do patrimônio: sem posição Ativos em ${mes.toLowerCase()}`)
    else if (ponto.variacao) {
      itens.push({
        id: 'home-saldo-patrimonio',
        icone: '◇',
        rotulo: 'Saldo do patrimônio',
        numero: numeroDelta(ponto.variacao.valor, mascarar),
        frase: `Variação do saldo informado pela fonte Ativos (${mascarar(`${textoPercentualUmaCasa(ponto.variacao.percentual)}`)}).`,
        ressalva: 'Variação do saldo, não rentabilidade: inclui aportes, resgates e proventos.',
        cta: 'Ver a evolução',
        destino: { tela: 'patrimonio', periodo, alvo: 'patrimonio-evolucao' }
      })
    } else indisponiveis.push(`saldo do patrimônio: ${ponto.semVariacao?.mensagem ?? 'sem mês anterior comparável'}`)
  }

  // ----- proventos recebidos -----
  if (rendas === 'erro') {
    indisponiveis.push('proventos: leitura indisponível')
  } else if (rendas !== null) {
    if (rendas.estado === 'disponivel') {
      const completa = rendas.cobertura.estado === 'completa' && rendas.coberturaBtg === undefined
      const total = rendas.totalRecebido
      if (Number(total) === 0 && !completa) indisponiveis.push('proventos: cobertura parcial, não é possível afirmar que não houve')
      else {
        itens.push({
          id: 'home-proventos',
          icone: '✦',
          rotulo: completa ? 'Proventos recebidos' : 'Proventos identificados',
          numero: numeroMoeda(total, mascarar),
          frase: `Creditados em conta em ${mes.toLowerCase()}, pela data do crédito.`,
          ressalva: completa ? 'Só dividendos, JCP, rendimentos de FII e rendimentos de ações da conta BTG.' : 'Cobertura parcial: o valor é o identificado, não o do mês inteiro.',
          cta: 'Ver os proventos',
          destino: { tela: 'patrimonio-proventos', periodo }
        })
      }
    } else if (rendas.estado === 'ausente') {
      indisponiveis.push(textoProventosIndisponivel(rendas.motivo))
    } else {
      indisponiveis.push('proventos: conta BTG com identidade não confirmada')
    }
  }

  // ----- decisões -----
  if (decisoes !== null && decisoes > 0) {
    itens.push({
      id: 'home-decisoes',
      tom: 'atencao',
      icone: '!',
      rotulo: 'Decisões pendentes',
      numero: numeroInt(decisoes),
      frase: decisoes === 1 ? 'decisão sua pode mudar os totais.' : 'decisões suas podem mudar os totais.',
      cta: 'Abrir Pendências',
      destino: { tela: 'pendencias' }
    })
  }

  return { itens, indisponiveis, suspenso }
}
