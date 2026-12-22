import { determinarFluxoFinanceiro, ORIGENS_EXTRATO } from './fluxo-financeiro.js'
import type { TipoEconomico } from './classificacao.js'

/**
 * Despesas identificadas do mês — subtotal PARCIAL, derivado na leitura das mesmas transações e do mesmo
 * contrato de fluxo (`determinarFluxoFinanceiro`). Nunca uma segunda despesa persistida, nunca altera
 * Entradas/Saídas/Resultado e NÃO é comparável, por subtração, a nenhuma receita (Resultado observado, Salário e
 * Receitas identificadas são outros conceitos, cada um parcial e independente).
 *
 * Uma transação conta UMA vez, em no máximo uma parcela, e só se for `saida` pelo contrato E tiver uma prova de
 * natureza econômica:
 * 1. `despesaExplicita` — `tipoEconomico = Despesa` (decisão humana ou regra explícita). Categoria NUNCA é prova;
 * 2. `compraFaturaC6` — compra positiva da fatura C6 sem Tipo Econômico, SEM restrição de parcela (correção de
 *    rumo "resolução humana C6"): a competência não vem mais da data de compra nem da parcela — só de uma
 *    DECISÃO HUMANA ativa cobrindo o documento (`repositorio-decisao-fatura-c6.ts`). A consulta que produz os
 *    itens já filtra por essa decisão (mutuamente exclusiva com o período persistido, mesmo mecanismo do
 *    Itaú); um item C6 só chega aqui com competência já confirmada. Documento sem decisão nunca aparece em
 *    mês nenhum (fica fora, contado à parte por `contarComprasFaturaC6SemDecisao`, nunca neste resumo) — por
 *    isso `parcelasFaturaCompetenciaNaoConfirmada` nunca mais recebe C6 por este caminho;
 * 3. `compraFaturaItau` — compra positiva da fatura Itaú sem Tipo Econômico, mesmo princípio (competência
 *    confirmada automaticamente pelo VENCIMENTO do documento, "competência Itaú por
 *    vencimento", item 1/4): item já vem filtrado por mês na consulta. Sem
 *    competência, nunca aparece em mês nenhum (`contarComprasFaturaItauSemCompetencia`, nunca neste resumo).
 *
 * Todo o resto fica FORA do subtotal e é declarado à parte, sem abatimento nem vínculo por data/valor/descrição:
 * - `saidasExtratoSemTipo`: saída de extrato sem Tipo Econômico (inclui pagamento de cartão sem padrão reconhecido,
 *   saque, aplicação, boleto, PIX — a natureza não está provada);
 * - `outrasSaidasSemProva`: saída de outra origem sem prova;
 * - `estornos`: estorno recebido (Tipo Econômico `Estorno` que é Entrada), mostrado à parte e NUNCA abatido das
 *   despesas;
 * - `creditosFaturaAmbiguos`: crédito de fatura sem contrato (fluxo `ambiguo`).
 * Entradas, `PagamentoFatura`, `TransferenciaInterna`, `Aporte` e `Resgate` não aparecem: não são saída de consumo.
 */

/**
 * O que a fatura C6 informa sobre a parcela da linha (coluna "Parcela"): `avista` ("Única"), `primeira` (1/n),
 * `posterior` (k/n com k > 1) ou `desconhecida` (payload ilegível — nunca presumida). `null` fora da fatura C6. Só `avista`
 * entra na parcela estrutural; as demais têm competência da cobrança não confirmada.
 */
export type ParcelaFaturaC6 = 'avista' | 'primeira' | 'posterior' | 'desconhecida'

/** Classifica o campo `parcela` do payload da fatura C6 sem inferir nada: só "Única" e fração 1/n ou k/n com inteiros válidos. */
export function classificarParcelaFaturaC6(parcela: unknown): ParcelaFaturaC6 {
  if (typeof parcela !== 'object' || parcela === null) return 'desconhecida'
  const p = parcela as Record<string, unknown>
  if (p['tipo'] === 'unica') return 'avista'
  if (p['tipo'] === 'parcelada' && typeof p['parcelaAtual'] === 'number' && Number.isInteger(p['parcelaAtual']) && p['parcelaAtual'] >= 1) {
    return p['parcelaAtual'] === 1 ? 'primeira' : 'posterior'
  }
  return 'desconhecida'
}

export interface ItemDespesa {
  origemTipo: string
  centavos: number
  tipoEconomico: TipoEconomico | null
  /** Só para a fatura C6; `null` nas demais origens. Ausente/`null` numa compra C6 = parcela não comprovada. */
  parcelaFatura: ParcelaFaturaC6 | null
}

export interface ContagemValor {
  quantidade: number
  centavos: number
}

export interface ResumoDespesasIdentificadas {
  despesaExplicita: ContagemValor
  compraFaturaC6: ContagemValor
  compraFaturaItau: ContagemValor
  foraDoSubtotal: {
    saidasExtratoSemTipo: ContagemValor
    outrasSaidasSemProva: ContagemValor
    /** Compras C6 parceladas (1/n ou k/n com k > 1) ou de parcela ilegível: data de compra existe, competência da parcela cobrada não; fora do subtotal. */
    parcelasFaturaCompetenciaNaoConfirmada: ContagemValor
    estornos: ContagemValor
    creditosFaturaAmbiguos: ContagemValor
  }
  coberturaCartao: {
    /**
     * `PagamentoFatura` (excluído do fluxo, dinheiro já saiu da conta) SEM VÍNCULO COMPROVADO com as
     * compras importadas que ele pagou — pós-Stage2. Este sistema NUNCA estabelece esse
     * vínculo por data, valor, emissor ou descrição: a mera coexistência, no mesmo período, de um
     * pagamento de cartão e de uma fatura (do mesmo emissor ou de outro) NÃO prova que uma paga a outra —
     * por isso TODO `PagamentoFatura` conta aqui, sempre, mesmo quando uma fatura do mesmo cartão foi
     * importada no período. Só deixaria de contar se um mecanismo de vínculo documental explícito viesse
     * a existir (não existe hoje, para nenhuma origem).
     */
    pagamentosSemVinculoComprovado: ContagemValor
  }
}

const vazio = (): ContagemValor => ({ quantidade: 0, centavos: 0 })
function somar(alvo: ContagemValor, centavos: number): void {
  alvo.quantidade += 1
  alvo.centavos += Math.abs(centavos)
}

export function resumirDespesasIdentificadas(itens: readonly ItemDespesa[]): ResumoDespesasIdentificadas {
  const resumo: ResumoDespesasIdentificadas = {
    despesaExplicita: vazio(),
    compraFaturaC6: vazio(),
    compraFaturaItau: vazio(),
    foraDoSubtotal: { saidasExtratoSemTipo: vazio(), outrasSaidasSemProva: vazio(), parcelasFaturaCompetenciaNaoConfirmada: vazio(), estornos: vazio(), creditosFaturaAmbiguos: vazio() },
    coberturaCartao: { pagamentosSemVinculoComprovado: vazio() }
  }
  for (const item of itens) {
    const fluxo = determinarFluxoFinanceiro(item.origemTipo, item.centavos, item.tipoEconomico)
    if (item.tipoEconomico === 'Estorno' && fluxo.tipo === 'entrada') {
      somar(resumo.foraDoSubtotal.estornos, item.centavos)
    } else if (fluxo.tipo === 'ambiguo') {
      somar(resumo.foraDoSubtotal.creditosFaturaAmbiguos, item.centavos)
    } else if (fluxo.tipo === 'saida') {
      if (item.tipoEconomico === 'Despesa') somar(resumo.despesaExplicita, item.centavos)
      else if (item.tipoEconomico === null && item.origemTipo === 'lancamento-fatura-c6' && item.centavos > 0) somar(resumo.compraFaturaC6, item.centavos)
      else if (item.tipoEconomico === null && item.origemTipo === 'lancamento-fatura-itau' && item.centavos > 0) somar(resumo.compraFaturaItau, item.centavos)
      else if (item.tipoEconomico === null && (ORIGENS_EXTRATO as readonly string[]).includes(item.origemTipo)) somar(resumo.foraDoSubtotal.saidasExtratoSemTipo, item.centavos)
      else somar(resumo.foraDoSubtotal.outrasSaidasSemProva, item.centavos)
    } else if (fluxo.tipo === 'excluido' && fluxo.motivo === 'PagamentoFatura') {
      // Nunca por vínculo de valor/data/emissor/descrição: TODO PagamentoFatura conta, mesmo com uma
      // fatura (do mesmo emissor ou de outro) presente no mesmo conjunto — coexistência não é vínculo.
      somar(resumo.coberturaCartao.pagamentosSemVinculoComprovado, item.centavos)
    }
  }
  return resumo
}

/** Subtotal PARCIAL = as parcelas com prova. Nunca inclui nada de `foraDoSubtotal`. */
export function subtotalDespesasIdentificadas(resumo: ResumoDespesasIdentificadas): ContagemValor {
  return {
    quantidade: resumo.despesaExplicita.quantidade + resumo.compraFaturaC6.quantidade + resumo.compraFaturaItau.quantidade,
    centavos: resumo.despesaExplicita.centavos + resumo.compraFaturaC6.centavos + resumo.compraFaturaItau.centavos
  }
}

/**
 * Situação do bloco — mesma disciplina das Receitas identificadas: fonte incerta/bloqueada nunca vira R$ 0,00.
 * - `sem-movimentacoes`: nenhuma transação no mês (ausência declarada);
 * - `indisponivel`: a leitura não é confiável (vigência Santander incerta sem nada seguro para somar, ou filtro
 *   desligado com risco de duplicidade) — nenhum valor é apresentado;
 * - `cobertura-parcial`: há valor, mas parte do mês ficou fora dos totais (Santander sem vigência confirmada) ou o
 *   processamento está incompleto;
 * - `disponivel`: leitura confiável do que o mês trouxe (continua PARCIAL por definição — ver `naoContemplados`).
 */
export type SituacaoDespesasIdentificadas = 'disponivel' | 'cobertura-parcial' | 'indisponivel' | 'sem-movimentacoes'
export type MotivoDespesasIdentificadas =
  | 'sem-movimentacoes-no-mes'
  | 'vigencia-santander-nao-confirmada'
  | 'competencia-c6-nao-confirmada'
  | 'processamento-pendente'

export interface EntradaSituacaoDespesas {
  temTransacoesNoMes: boolean
  /** O Santander do mês é incerto (fora dos totais com filtro ativo, ou possivelmente duplicado com o filtro desligado). */
  santanderIncerto: boolean
  /** Filtro ativo: o Santander do mês está FORA dos totais; só então o valor restante (outras fontes) é seguro. */
  santanderExcluidoDosTotais: boolean
  /**
   * A leitura da decisão C6 (`repositorio-decisao-fatura-c6.ts`) falhou neste mês — TODA compra C6 já foi
   * excluída dos totais (fail-closed, nunca "sem filtro"). Ao contrário do Santander, C6 não tem um regime
   * "sem filtro" para comparar: a falha SEMPRE exclui, então não existe um `c6ExcluidoDosTotais` — a única
   * pergunta é se sobra algo seguro de outra fonte (`movimentacoesNosTotais`).
   */
  c6Incerto: boolean
  movimentacoesNosTotais: number
  integridadeCompleta: boolean
}

export function situacaoDasDespesas(e: EntradaSituacaoDespesas): { situacao: SituacaoDespesasIdentificadas; motivo: MotivoDespesasIdentificadas | null } {
  if (!e.temTransacoesNoMes) return { situacao: 'sem-movimentacoes', motivo: 'sem-movimentacoes-no-mes' }
  if (e.santanderIncerto) {
    return e.santanderExcluidoDosTotais && e.movimentacoesNosTotais > 0
      ? { situacao: 'cobertura-parcial', motivo: 'vigencia-santander-nao-confirmada' }
      : { situacao: 'indisponivel', motivo: 'vigencia-santander-nao-confirmada' }
  }
  if (e.c6Incerto) {
    return e.movimentacoesNosTotais > 0
      ? { situacao: 'cobertura-parcial', motivo: 'competencia-c6-nao-confirmada' }
      : { situacao: 'indisponivel', motivo: 'competencia-c6-nao-confirmada' }
  }
  if (!e.integridadeCompleta) return { situacao: 'cobertura-parcial', motivo: 'processamento-pendente' }
  return { situacao: 'disponivel', motivo: null }
}

/** O que o subtotal NÃO contempla — sempre declarado, nunca escondido. */
export type TipoDespesaNaoContemplado =
  | 'saidas-de-extrato-sem-natureza-confirmada'
  | 'parcelas-de-fatura-competencia-nao-confirmada'
  | 'compras-de-fatura-itau'
  | 'estornos-nao-abatidos'

export const TIPOS_DESPESA_NAO_CONTEMPLADOS: readonly TipoDespesaNaoContemplado[] = [
  'saidas-de-extrato-sem-natureza-confirmada',
  'parcelas-de-fatura-competencia-nao-confirmada',
  'compras-de-fatura-itau',
  'estornos-nao-abatidos'
]
