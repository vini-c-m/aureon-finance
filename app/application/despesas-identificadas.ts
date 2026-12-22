import { formatarDinheiro } from '../domain/dinheiro.js'
import {
  TIPOS_DESPESA_NAO_CONTEMPLADOS,
  resumirDespesasIdentificadas,
  situacaoDasDespesas,
  subtotalDespesasIdentificadas,
  type ContagemValor,
  type ItemDespesa
} from '../domain/despesas-identificadas.js'
import { santanderDoMesIncerto } from './receitas-identificadas.js'
import type { ContagemValorIpc, DespesasIdentificadasIpc, IntegridadePromocaoIpc, VigenciaSantanderMesIpc } from './ipc-contract.js'

/**
 * Despesas identificadas do mês (parcial) — composição na leitura, sobre o MESMO agregado já lido pelo regime de vigência
 * Santander que alimenta Entradas/Saídas/Resultado (nenhuma releitura, nenhuma tabela nova, nenhuma classificação alterada).
 * Regras em `domain/despesas-identificadas.ts`. Valores saem daqui como texto decimal exato; o renderer só apresenta.
 * Situação indisponível/sem movimentações NÃO calcula nem expõe valor: nunca R$ 0,00 por ausência ou fonte bloqueada.
 */
export interface ContextoDespesasMes {
  temCobertura: boolean
  movimentacoesNosTotais: number
  vigencia: VigenciaSantanderMesIpc
  integridade: IntegridadePromocaoIpc
  /** Compras da fatura Itaú sem competência mensal (declaradas como cobertura; nunca atribuídas a um mês). */
  comprasFaturaItauSemCompetencia?: number
  /** Compras da fatura C6 sem decisão humana ativa cobrindo o documento (`repositorio-decisao-fatura-c6.ts`) — fora de qualquer mês até haver decisão. */
  comprasFaturaC6SemDecisao?: number
  /** A leitura da decisão C6 falhou neste mês (`FinanceiroMensalIpc.competenciaC6Indeterminada`) — TODA compra C6 já foi excluída; nunca apresentar o subtotal restante como definitivo. */
  c6Incerto: boolean
}

export const semValor = (): ContagemValorIpc => ({ quantidade: 0, total: null })
// Quantidade sem valor (`total: null`) quando não há transação com esta prova: "nenhuma", nunca "R$ 0,00".
export const paraContagem = (c: ContagemValor): ContagemValorIpc => (c.quantidade === 0 ? semValor() : { quantidade: c.quantidade, total: formatarDinheiro({ centavos: c.centavos }) })

export function comporDespesasIdentificadas(itens: readonly ItemDespesa[], ctx: ContextoDespesasMes): DespesasIdentificadasIpc {
  const { situacao, motivo } = situacaoDasDespesas({
    temTransacoesNoMes: ctx.temCobertura,
    santanderIncerto: santanderDoMesIncerto(ctx.vigencia),
    santanderExcluidoDosTotais: ctx.vigencia.filtroAtivo,
    c6Incerto: ctx.c6Incerto,
    movimentacoesNosTotais: ctx.movimentacoesNosTotais,
    integridadeCompleta: ctx.integridade.estado === 'completa'
  })
  if (situacao === 'sem-movimentacoes' || situacao === 'indisponivel') {
    return {
      situacao,
      motivo,
      total: null,
      parcelas: { despesaExplicita: semValor(), compraFaturaC6: semValor(), compraFaturaItau: semValor() },
      foraDoSubtotal: { saidasExtratoSemTipo: semValor(), outrasSaidasSemProva: semValor(), parcelasFaturaCompetenciaNaoConfirmada: semValor(), estornos: semValor(), creditosFaturaAmbiguos: semValor() },
      naoContemplados: TIPOS_DESPESA_NAO_CONTEMPLADOS,
      cobertura: {
        comprasFaturaItauSemCompetencia: ctx.comprasFaturaItauSemCompetencia ?? 0,
        comprasFaturaC6SemDecisao: ctx.comprasFaturaC6SemDecisao ?? 0,
        pagamentosCartaoSemVinculoComprovado: semValor()
      }
    }
  }
  const resumo = resumirDespesasIdentificadas(itens)
  const subtotal = subtotalDespesasIdentificadas(resumo)
  return {
    situacao,
    motivo,
    total: subtotal.quantidade === 0 ? null : formatarDinheiro({ centavos: subtotal.centavos }),
    parcelas: { despesaExplicita: paraContagem(resumo.despesaExplicita), compraFaturaC6: paraContagem(resumo.compraFaturaC6), compraFaturaItau: paraContagem(resumo.compraFaturaItau) },
    foraDoSubtotal: {
      saidasExtratoSemTipo: paraContagem(resumo.foraDoSubtotal.saidasExtratoSemTipo),
      outrasSaidasSemProva: paraContagem(resumo.foraDoSubtotal.outrasSaidasSemProva),
      parcelasFaturaCompetenciaNaoConfirmada: paraContagem(resumo.foraDoSubtotal.parcelasFaturaCompetenciaNaoConfirmada),
      estornos: paraContagem(resumo.foraDoSubtotal.estornos),
      creditosFaturaAmbiguos: paraContagem(resumo.foraDoSubtotal.creditosFaturaAmbiguos)
    },
    naoContemplados: TIPOS_DESPESA_NAO_CONTEMPLADOS,
    cobertura: {
      comprasFaturaItauSemCompetencia: ctx.comprasFaturaItauSemCompetencia ?? 0,
      comprasFaturaC6SemDecisao: ctx.comprasFaturaC6SemDecisao ?? 0,
      pagamentosCartaoSemVinculoComprovado: paraContagem(resumo.coberturaCartao.pagamentosSemVinculoComprovado)
    }
  }
}
