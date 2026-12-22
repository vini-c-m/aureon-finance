import { textoProventosIndisponivel } from './texto-proventos'
import type {
  EvolucaoPatrimonialIpc,
  FonteResumoCarteiraIpc,
  MinhaRentabilidadeIpc,
  PeriodoIpc,
  RendasRecebidasMensalIpc,
  ResultadoRealizadoMensalIpc,
  ResumoCarteiraMensalIpc
} from '../../../application/ipc-contract'
import { paraCentavos } from '../charts/tema'
import { formatarMesAno, formatarMoedaExibicao } from '../format'
import { mesAnteriorCalendario, mudancasDeParticipacao, numeroDelta, numeroInt, numeroMoeda, numeroPct, textoPercentualUmaCasa, textoPontosPercentuais, ROTULO_SEM_CLASSIFICACAO } from './calculos'
import type { Leitura } from './selecionar-home'
import type { InsightVisual, Mascarar, SelecaoInsights } from './tipos'

/**
 * Insights de Patrimônio (Visão geral). Respeitam o recorte da tela (mês de data-base e visão Consolidado/titular) e as regras de cada fonte:
 *  - composição: SÓ a fonte que o backend autoriza (consolidado = "Ativos", nunca somado a BTG/XP; titular = fonte com titular comprovado), sem
 *    ambiguidade temporal, snapshot repetido ou sobreposição documental — percentuais são "dentro da fonte", como o backend os entrega;
 *  - crescimento ≠ rentabilidade: o crescimento é variação do SALDO (dez→dez); a rentabilidade só existe para Fundos BTG calculada com prova;
 *  - proventos e rentabilidade dependem do BTG: cobertura parcial é declarada (e o valor vira "identificado"), nunca zero; BTG não comprova
 *    titular, então ficam de fora da visão por titular;
 *  - a variação do saldo do mês já está no hero da tela e não é repetida aqui.
 */
const MOTIVO_TOTAL: Record<string, string> = {
  consolidacao_pendente: 'consolidação pendente',
  multiplos_snapshots_ativos_sem_data: 'mais de um documento Ativos sem data de referência',
  sem_titularidade_comprovada_nesta_visao: 'sem titularidade comprovada nesta visão',
  snapshots_ativos_repetidos: 'mais de um documento Ativos no mesmo mês'
}

export function fonteDaComposicao(resumo: ResumoCarteiraMensalIpc, titular: string | null): FonteResumoCarteiraIpc | null {
  const candidatas = resumo.fontes.filter((f) => f.temCobertura && (titular === null ? f.origem === 'Ativos' : true))
  const f = candidatas.find((c) => c.composicaoPorCategoria.length > 0 && !c.ambiguidadeTemporal && !c.snapshotsRepetidos && !c.sobreposicaoDocumental)
  return f ?? null
}

export const rotuloClasse = (c: { categoria: string | null; subcategoria: string | null }) => (c.categoria === null ? ROTULO_SEM_CLASSIFICACAO : c.subcategoria ? `${c.categoria} · ${c.subcategoria}` : c.categoria)

export function selecionarInsightsPatrimonio(entrada: {
  periodo: PeriodoIpc
  titular: string | null
  resumo: ResumoCarteiraMensalIpc | null
  evolucao: Leitura<EvolucaoPatrimonialIpc>
  rentabilidade: Leitura<MinhaRentabilidadeIpc>
  rendas: Leitura<RendasRecebidasMensalIpc>
  realizado: Leitura<ResultadoRealizadoMensalIpc>
  mascarar: Mascarar
}): SelecaoInsights {
  const { periodo, titular, resumo, evolucao, rentabilidade, rendas, realizado, mascarar } = entrada
  const itens: InsightVisual[] = []
  const indisponiveis: string[] = []
  const mes = formatarMesAno(periodo).toLowerCase()
  const moeda = (v: string) => mascarar(formatarMoedaExibicao(v))
  const consolidado = titular === null
  let suspenso: string | null = null

  // ----- composição (fonte autorizada pelo backend) -----
  if (resumo) {
    const fonte = fonteDaComposicao(resumo, titular)
    if (fonte) {
      // Só participação positiva: posição vendida (negativa) fica "fora do gráfico" na Composição e nunca é a "maior".
      const ident = fonte.composicaoPorCategoria.filter((c) => c.categoria !== null && c.percentualDentroDaFonte > 0)
      const maior = [...ident].sort((a, b) => b.percentualDentroDaFonte - a.percentualDentroDaFonte)[0]
      const semClasse = fonte.composicaoPorCategoria.filter((c) => c.categoria === null).reduce((soma, c) => soma + Math.max(0, c.percentualDentroDaFonte), 0)
      if (maior) {
        itens.push({
          id: 'patrimonio-maior-classe',
          icone: '◔',
          rotulo: 'Maior classe identificada',
          numero: numeroPct(maior.percentualDentroDaFonte, 1),
          frase: `do patrimônio ${consolidado ? 'informado' : 'da fonte'} está em ${rotuloClasse(maior)}.`,
          ressalva: `Percentual dentro da fonte ${fonte.origem}.${semClasse > maior.percentualDentroDaFonte ? ' A maior parte ainda não tem classe identificada.' : ''}`,
          cartao: { apoio: [rotuloClasse(maior)], nota: `Participação na fonte ${fonte.origem}.${semClasse > maior.percentualDentroDaFonte ? ' A maior parte ainda não tem classe identificada.' : ''}` },
          cta: 'Ver a composição',
          destino: { tela: 'patrimonio', periodo, categoriaFixada: rotuloClasse(maior), alvo: 'patrimonio-composicao' }
        })
      }
      const ativo = [...fonte.composicaoPorAtivo].filter((x) => x.percentualDentroDaFonte > 0).sort((a, b) => b.percentualDentroDaFonte - a.percentualDentroDaFonte)[0]
      if (ativo) {
        itens.push({
          id: 'patrimonio-maior-ativo',
          icone: '◎',
          rotulo: 'Maior posição',
          numero: numeroPct(ativo.percentualDentroDaFonte, 1),
          frase: `${ativo.ativo} é a maior posição individual.`,
          ressalva: `Percentual dentro da fonte ${fonte.origem}.`,
          cartao: { apoio: [ativo.ativo], nota: `Participação na fonte ${fonte.origem}.` },
          cta: 'Ver a carteira',
          destino: { tela: 'patrimonio-carteira', periodo }
        })
      }
      if (fonte.quantidadeSemClassificacao > 0) {
        itens.push({
          id: 'patrimonio-sem-classe',
          tom: 'atencao',
          icone: '?',
          rotulo: 'Sem classe identificada',
          numero: numeroInt(fonte.quantidadeSemClassificacao),
          frase: `${fonte.quantidadeSemClassificacao === 1 ? 'posição aguarda' : 'posições aguardam'} classificação.`,
          cartao: { apoio: [fonte.quantidadeSemClassificacao === 1 ? 'Posição aguarda classificação' : 'Posições aguardam classificação'] },
          cta: 'Classificar',
          destino: { tela: 'patrimonio', periodo, gaveta: 'semclass' }
        })
      }
    } else if (consolidado && !resumo.patrimonioTotal.disponivel) {
      suspenso = `Destaques de composição suspensos: ${MOTIVO_TOTAL[resumo.patrimonioTotal.motivo] ?? 'consolidação pendente'}.`
    }
  }

  // ----- mudança de participação e crescimento do ano (fonte Ativos; só no consolidado) -----
  if (consolidado) {
    if (evolucao === 'erro') {
      indisponiveis.push('evolução do patrimônio: leitura indisponível')
    } else if (evolucao !== null) {
      const mud = mudancasDeParticipacao(evolucao, 'Ativos', periodo)
      const anterior = formatarMesAno(mesAnteriorCalendario(periodo)).toLowerCase()
      if (mud && mud.length > 0) {
        const m = mud[0]!
        itens.push({
          id: 'patrimonio-participacao',
          icone: '⇅',
          rotulo: 'Participação que mais mudou',
          numero: { texto: textoPontosPercentuais(m.pontos), tipo: 'texto' },
          frase: `${m.categoria}: ${textoPercentualUmaCasa(m.anterior)} → ${textoPercentualUmaCasa(m.atual)} em relação a ${anterior}.`,
          ressalva: 'Participação na fonte Ativos, não valor de mercado.',
          cartao: { apoio: [m.categoria, `${textoPercentualUmaCasa(m.anterior)} → ${textoPercentualUmaCasa(m.atual)} desde ${anterior}`], nota: 'Participação na fonte Ativos, não valor de mercado.' },
          cta: 'Ver a composição',
          destino: { tela: 'patrimonio', periodo, alvo: 'patrimonio-composicao' }
        })
      } else indisponiveis.push('mudança de participação: sem mês anterior comparável na fonte Ativos')

      const anos = evolucao.resumoAnual.find((r) => r.fonte === 'Ativos')?.anos ?? []
      const comCrescimento = anos.filter((a) => a.ano <= periodo.ano && a.crescimento !== null).sort((a, b) => b.ano - a.ano)[0]
      if (comCrescimento?.crescimento) {
        itens.push({
          id: 'patrimonio-crescimento-ano',
          icone: '↗',
          rotulo: `Crescimento em ${comCrescimento.ano}`,
          numero: numeroDelta(comCrescimento.crescimento.valor, mascarar),
          frase: `Saldo Ativos de dezembro de ${comCrescimento.ano - 1} a dezembro de ${comCrescimento.ano} (${mascarar(textoPercentualUmaCasa(comCrescimento.crescimento.percentual))}).`,
          ressalva: 'Crescimento do saldo, não rentabilidade: inclui aportes, resgates e proventos.',
          cartao: { apoio: [mascarar(textoPercentualUmaCasa(comCrescimento.crescimento.percentual)), `Saldo Ativos de dez/${comCrescimento.ano - 1} a dez/${comCrescimento.ano}`], nota: 'Não é rentabilidade: inclui aportes, resgates e proventos.' },
          cta: 'Ver a evolução',
          destino: { tela: 'patrimonio', periodo, alvo: 'patrimonio-evolucao' }
        })
      } else indisponiveis.push('crescimento no ano: sem dezembro anterior fechado')
    }
  }

  // ----- rentabilidade (só Fundos BTG, só com prova; BTG não comprova titular) -----
  if (consolidado) {
    if (rentabilidade === 'erro') indisponiveis.push('rentabilidade: leitura indisponível')
    else if (rentabilidade !== null && rentabilidade.estado === 'disponivel') {
      const competencia = `${periodo.ano}-${String(periodo.mes).padStart(2, '0')}`
      let calculadas = 0
      for (const conta of rentabilidade.contas) {
        const m = conta.meses.find((x) => x.competencia === competencia)
        if (!m) continue
        if (m.estado === 'calculada' && m.percentual !== null) {
          calculadas += 1
          if (calculadas > 2) continue
          const ac = m.acumuladoNoAno
          itens.push({
            id: `patrimonio-rentabilidade-${calculadas}`,
            icone: '%',
            rotulo: 'Rentabilidade · Fundos BTG',
            numero: { texto: `${m.percentual > 0 ? '+' : ''}${m.percentual.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`, tipo: 'texto' },
            frase: `Conta ${conta.contaMascarada}: calculada com prova, sem aporte ou resgate no mês.${ac ? ` Acumulado desde ${ac.desde}: ${ac.percentual.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%.` : ''}`,
            ressalva: `Só Fundos BTG; não é a variação do saldo.${ac && !ac.inicioEmJaneiro ? ' O acumulado não começa em janeiro.' : ''}${rentabilidade.coberturaBtg ? ' Cobertura BTG parcial: há conta suspensa.' : ''}`,
            cartao: {
              apoio: [`Conta ${conta.contaMascarada}`, ...(ac ? [`Acumulado desde ${ac.desde}: ${ac.percentual.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`] : [])],
              nota: `Calculada com prova, sem aporte ou resgate no mês. Só Fundos BTG; não é a variação do saldo.${ac && !ac.inicioEmJaneiro ? ' O acumulado não começa em janeiro.' : ''}${rentabilidade.coberturaBtg ? ' Cobertura BTG parcial: há conta suspensa.' : ''}`
            },
            cta: 'Ver a rentabilidade',
            destino: { tela: 'performance', periodo }
          })
        } else {
          indisponiveis.push(`rentabilidade (conta ${conta.contaMascarada}): ${m.motivos[0]?.mensagem ?? 'sem prova suficiente neste mês'}`)
        }
      }
    } else if (rentabilidade !== null && rentabilidade.estado === 'ausente') indisponiveis.push('rentabilidade: nenhum fundo BTG com extrato lido')
  } else {
    indisponiveis.push('rentabilidade e proventos: o BTG não comprova titular por posição')
  }

  // ----- proventos (BTG; só consolidado) -----
  if (consolidado) {
    if (rendas === 'erro') indisponiveis.push('proventos: leitura indisponível')
    else if (rendas !== null) {
      if (rendas.estado === 'disponivel') {
        const completa = rendas.cobertura.estado === 'completa' && rendas.coberturaBtg === undefined
        if (Number(rendas.totalRecebido) === 0 && !completa) indisponiveis.push('proventos: cobertura parcial, não é possível afirmar que não houve')
        else {
          const maior = [...rendas.porAtivo].sort((a, b) => paraCentavos(b.total) - paraCentavos(a.total))[0]
          const nome = maior ? (maior.ativo.tipo === 'ticker' ? maior.ativo.ticker : maior.ativo.identificacao) : null
          itens.push({
            id: 'patrimonio-proventos',
            icone: '✦',
            rotulo: completa ? 'Proventos recebidos' : 'Proventos identificados',
            numero: numeroMoeda(rendas.totalRecebido, mascarar),
            frase: `${nome && Number(rendas.totalRecebido) > 0 ? `Maior pagador: ${nome} (${moeda(maior!.total)}). ` : ''}Pela data do crédito em ${mes}.`,
            ressalva: completa ? undefined : 'Cobertura parcial: o valor é o identificado, não o do mês inteiro.',
            cartao: {
              apoio: nome && Number(rendas.totalRecebido) > 0 ? [`Maior pagador: ${nome} · ${moeda(maior!.total)}`] : [],
              nota: `Pela data do crédito em ${mes}.${completa ? '' : ' Cobertura parcial: o valor é o identificado, não o do mês inteiro.'}`
            },
            cta: 'Ver os proventos',
            destino: { tela: 'patrimonio-proventos', periodo }
          })
        }
      } else if (rendas.estado === 'ausente') indisponiveis.push(textoProventosIndisponivel(rendas.motivo))
      else indisponiveis.push('proventos: conta BTG com identidade não confirmada')
    }

    // ----- resultado realizado (separado dos proventos, nunca somado) -----
    if (realizado === 'erro') indisponiveis.push('resultado realizado: leitura indisponível')
    else if (realizado !== null && realizado.vigente) {
      if (realizado.quantidadeTotalOperacoes === 0) indisponiveis.push('resultado realizado: nenhuma operação encerrada no mês')
      else {
        itens.push({
          id: 'patrimonio-resultado-realizado',
          icone: '⇄',
          rotulo: 'Resultado realizado',
          numero: numeroDelta(realizado.resultadoLiquido, mascarar),
          frase: `${realizado.quantidadeTotalOperacoes} ${realizado.quantidadeTotalOperacoes === 1 ? 'operação encerrada' : 'operações encerradas'} em ${mes}: ganhos ${moeda(realizado.ganhosRealizados)}, perdas ${moeda(realizado.perdasRealizadas)}.`,
          ressalva: 'Pelo dia do encerramento; nunca somado aos proventos.',
          cartao: {
            apoio: [`${realizado.quantidadeTotalOperacoes} ${realizado.quantidadeTotalOperacoes === 1 ? 'operação encerrada' : 'operações encerradas'} no mês`, `Ganhos: ${moeda(realizado.ganhosRealizados)} · Perdas: ${moeda(realizado.perdasRealizadas)}`],
            nota: 'Considera a data de encerramento. Não inclui proventos.'
          },
          cta: 'Ver o resultado',
          destino: { tela: 'patrimonio-proventos', periodo }
        })
      }
    }
  }

  return { itens, indisponiveis, suspenso }
}
