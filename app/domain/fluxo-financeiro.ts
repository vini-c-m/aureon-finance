import type { TipoEconomico } from './classificacao.js'

/**
 * Contrato canônico de fluxo financeiro (fecha #26/#27 de
 *  para o escopo mínimo
 * registrado
 * — leitura obrigatória antes de alterar este arquivo). Única fonte de
 * direção econômica para Entradas/Saídas/Resultado — nenhuma tela ou
 * consulta reinterpreta sinal cru em paralelo.
 *
 * `DirecaoObservada` (`dinheiro.ts`) continua o sinal bruto, correto por
 * construção para extrato bancário — mas fatura de cartão (`lancamento-
 * fatura-c6`/`lancamento-fatura-itau`) usa a convenção OPOSTA (compra é
 * valor positivo). Esta função é a única que sabe disso.
 */

export type MotivoExclusaoFluxo =
  | 'PagamentoFatura'
  | 'TransferenciaInterna'
  | 'AporteInvestimento'
  | 'ResgateInvestimento'
  | 'CompraTerceiros'
  | 'RepasseTerceiro'

export type MotivoAmbiguidadeFluxo = 'credito-fatura-sem-contrato' | 'origem-nao-reconhecida'

/** Subcategoria da taxonomia que, escolhida num lançamento, o identifica como estorno. */
export const SUBCATEGORIA_ESTORNO = 'Restituições, Estornos e Devoluções'

export type FluxoFinanceiro =
  /** `estorno`: Entrada identificada como estorno — a tela a distingue de salário, rendimento e outras receitas. */
  | { tipo: 'entrada'; estorno?: true }
  | { tipo: 'saida' }
  | { tipo: 'excluido'; motivo: MotivoExclusaoFluxo }
  | { tipo: 'ambiguo'; motivo: MotivoAmbiguidadeFluxo }

/** `lancamento-manual`: a movimentação digitada pela pessoa segue o mesmo contrato de fluxo do extrato (sinal do valor define Entrada/Saída). */
export const ORIGENS_EXTRATO = ['lancamento-banco-a', 'lancamento-santander', 'lancamento-c6', 'lancamento-manual'] as const
const ORIGENS_FATURA = ['lancamento-fatura-c6', 'lancamento-fatura-itau', 'lancamento-fatura-santander'] as const

const MOTIVOS_EXCLUSAO: readonly TipoEconomico[] = [
  'PagamentoFatura',
  'TransferenciaInterna',
  'AporteInvestimento',
  'ResgateInvestimento',
  'CompraTerceiros',
  'RepasseTerceiro'
]

/**
 * Classifica UMA Transacao confirmada. `origemTipo` é `item_proposto.tipo`
 * ; `centavos` é `valor_principal_centavos`, sinal cru como
 * persistido (F2-C, sem manipulação); `tipoEconomico` é a classificação já
 * confirmada, `null` quando ausente.
 */
export function determinarFluxoFinanceiro(
  origemTipo: string,
  centavos: number,
  tipoEconomico: TipoEconomico | null,
  subcategoria: string | null = null
): FluxoFinanceiro {
  // Estorno não é exclusão nem anula a compra. Segue o sentido natural da linha — o crédito é Entrada, o débito é Saída — no mês dele, sem procurar a compra original.
  const estorno = tipoEconomico === 'Estorno' || subcategoria === SUBCATEGORIA_ESTORNO
  const entrada: FluxoFinanceiro = estorno ? { tipo: 'entrada', estorno: true } : { tipo: 'entrada' }
  if (tipoEconomico === 'Despesa') return { tipo: 'saida' }
  if (tipoEconomico === 'Receita') return entrada
  if (tipoEconomico !== null && (MOTIVOS_EXCLUSAO as readonly string[]).includes(tipoEconomico)) {
    return { tipo: 'excluido', motivo: tipoEconomico as MotivoExclusaoFluxo }
  }

  if ((ORIGENS_EXTRATO as readonly string[]).includes(origemTipo)) {
    return centavos < 0 ? { tipo: 'saida' } : entrada
  }

  if ((ORIGENS_FATURA as readonly string[]).includes(origemTipo)) {
    // crédito de fatura só é Entrada quando comprovadamente estorno; sem identificação continua ambíguo (pode ser pagamento ou ajuste)
    if (centavos < 0) return estorno ? entrada : { tipo: 'ambiguo', motivo: 'credito-fatura-sem-contrato' }
    return { tipo: 'saida' }
  }

  return { tipo: 'ambiguo', motivo: 'origem-nao-reconhecida' }
}

export type DestinoDistribuicao =
  | { grupo: 'categoria'; categoria: string }
  | { grupo: 'outras'; tipoEconomico: MotivoExclusaoFluxo }
  | { grupo: 'nenhum' }

/**
 * Onde um item aparece nas distribuições "Despesas por categoria" × "Outras movimentações" (Home, Financeiro,
 * Movimentações), derivado do MESMO contrato de fluxo — nunca do simples fato de haver Tipo Econômico:
 * - `excluido` (PagamentoFatura/TransferenciaInterna/Aporte/Resgate) → "outras", agrupado por tipo;
 * - `saida` com Categoria e Tipo Econômico ausente ou `Despesa` explícito → "por categoria";
 * - qualquer outro item (Entrada, `Receita` explícita, ambíguo, Saída sem Categoria) → em nenhum dos dois grupos:
 *   `Receita` nunca é tratada como despesa nem como "outra movimentação"; Saída sem Categoria não inventa categoria.
 * Só agrupa para exibição: não altera Entradas/Saídas/Resultado.
 */
export function destinoNaDistribuicao(fluxo: FluxoFinanceiro, tipoEconomico: TipoEconomico | null, categoria: string | null, finalidadeNaoIdentificada = false): DestinoDistribuicao {
  if (fluxo.tipo === 'excluido') return { grupo: 'outras', tipoEconomico: fluxo.motivo }
  // PIX/TED sem finalidade identificada: a categoria que ele traz é só de APRESENTAÇÃO do tipo de movimentação ("PIX e TED Enviados") — nunca despesa de consumo. Continua nos totais de Entradas/Saídas.
  if (finalidadeNaoIdentificada) return { grupo: 'nenhum' }
  if (fluxo.tipo === 'saida' && categoria !== null && (tipoEconomico === null || tipoEconomico === 'Despesa')) {
    return { grupo: 'categoria', categoria }
  }
  return { grupo: 'nenhum' }
}

export interface ItemFluxoFinanceiro {
  origemTipo: string
  centavos: number
  tipoEconomico: TipoEconomico | null
  subcategoria?: string | null
}

export interface ResumoFluxoFinanceiro {
  entradasQuantidade: number
  entradasCentavos: number
  /** Parte das Entradas identificada como estorno. Já contida em `entradas*`. */
  estornos: { quantidade: number; centavos: number }
  saidasQuantidade: number
  saidasCentavos: number
  /** Entradas − Saídas, só entre itens efetivamente classificados (exclui `excluido` e `ambiguo`). */
  resultadoCentavos: number
  excluidos: Partial<Record<MotivoExclusaoFluxo, { quantidade: number; centavos: number }>>
  /** Nunca somado a Entradas/Saídas/Resultado — "ausência de contrato" ≠ zero. */
  ambiguos: { quantidade: number; centavos: number }
  /**
   * FLUXO BANCÁRIO BRUTO (auditoria forense Pacote 3, F03): todos os créditos e débitos dos EXTRATOS do conjunto, ANTES de qualquer exclusão do contrato
   * (transferência própria, pagamento de fatura, resgate/aporte) e independente de ambiguidade. É a leitura do que passou pelas contas — não
   * é receita nem despesa. Faturas de cartão não entram (não são movimento de conta). Permite sempre reconciliar com o extrato impresso.
   */
  brutoExtrato: { creditosQuantidade: number; creditosCentavos: number; debitosQuantidade: number; debitosCentavos: number }
}

/** Agregação pura reusável por qualquer tela/consulta (Home hoje; Financeiro mensal na fase seguinte). */
export function resumirFluxoFinanceiro(itens: readonly ItemFluxoFinanceiro[]): ResumoFluxoFinanceiro {
  const resumo: ResumoFluxoFinanceiro = {
    entradasQuantidade: 0,
    entradasCentavos: 0,
    saidasQuantidade: 0,
    saidasCentavos: 0,
    resultadoCentavos: 0,
    estornos: { quantidade: 0, centavos: 0 },
    excluidos: {},
    ambiguos: { quantidade: 0, centavos: 0 },
    brutoExtrato: { creditosQuantidade: 0, creditosCentavos: 0, debitosQuantidade: 0, debitosCentavos: 0 }
  }

  for (const item of itens) {
    const fluxo = determinarFluxoFinanceiro(item.origemTipo, item.centavos, item.tipoEconomico, item.subcategoria ?? null)
    const magnitude = Math.abs(item.centavos)
    if ((ORIGENS_EXTRATO as readonly string[]).includes(item.origemTipo)) {
      if (item.centavos >= 0) {
        resumo.brutoExtrato.creditosQuantidade += 1
        resumo.brutoExtrato.creditosCentavos += magnitude
      } else {
        resumo.brutoExtrato.debitosQuantidade += 1
        resumo.brutoExtrato.debitosCentavos += magnitude
      }
    }

    if (fluxo.tipo === 'entrada') {
      if (fluxo.estorno) {
        resumo.estornos.quantidade += 1
        resumo.estornos.centavos += magnitude
      }
      resumo.entradasQuantidade += 1
      resumo.entradasCentavos += magnitude
      resumo.resultadoCentavos += magnitude
    } else if (fluxo.tipo === 'saida') {
      resumo.saidasQuantidade += 1
      resumo.saidasCentavos += magnitude
      resumo.resultadoCentavos -= magnitude
    } else if (fluxo.tipo === 'excluido') {
      const atual = resumo.excluidos[fluxo.motivo] ?? { quantidade: 0, centavos: 0 }
      atual.quantidade += 1
      atual.centavos += magnitude
      resumo.excluidos[fluxo.motivo] = atual
    } else {
      resumo.ambiguos.quantidade += 1
      resumo.ambiguos.centavos += magnitude
    }
  }

  return resumo
}

export interface ItemSalarioIdentificado extends ItemFluxoFinanceiro {
  categoria: string | null
  subcategoria: string | null
}

export interface ResumoSalarioIdentificado {
  quantidade: number
  centavos: number
  /** Entradas do contrato canônico que NÃO são Salário identificado — nunca "não classificadas": inclui entradas já classificadas de outra forma. */
  demaisEntradasQuantidade: number
  demaisEntradasCentavos: number
}

/** Nome PADRÃO do par de Salário. */
export const PAR_SALARIO_PADRAO = { categoria: 'Receitas', subcategoria: 'Salário' } as const

/**
 * Salário identificado: subtotal PARCIAL (não inclui proventos nem outras receitas), derivado na
 * leitura de transações já persistidas — nunca uma segunda receita. Só conta crédito positivo de
 * extrato que o contrato canônico já trata como `entrada` (logo, Tipo Econômico explícito de
 * exclusão — TransferenciaInterna etc. — o retira), que não seja estorno, e cuja classificação atual é
 * Receitas / Salário. Cada transação conta uma vez; nenhuma união por descrição/valor/data.
 * `parSalario` é o nome VIGENTE do par (padrão Receitas / Salário; com renomeação do usuário, o alias já aplicado): renomear a categoria nunca quebra o salário identificado.
 */
export function resumirSalarioIdentificado(itens: readonly ItemSalarioIdentificado[], parSalario: { categoria: string; subcategoria: string } = PAR_SALARIO_PADRAO): ResumoSalarioIdentificado {
  const resumo: ResumoSalarioIdentificado = { quantidade: 0, centavos: 0, demaisEntradasQuantidade: 0, demaisEntradasCentavos: 0 }
  for (const item of itens) {
    const fluxo = determinarFluxoFinanceiro(item.origemTipo, item.centavos, item.tipoEconomico, item.subcategoria ?? null)
    if (fluxo.tipo !== 'entrada') continue
    const magnitude = Math.abs(item.centavos)
    const ehSalario =
      !fluxo.estorno && // Estorno nunca é salário, mesmo com categoria de salário
      (ORIGENS_EXTRATO as readonly string[]).includes(item.origemTipo) &&
      item.centavos > 0 &&
      item.categoria === parSalario.categoria &&
      item.subcategoria === parSalario.subcategoria
    if (ehSalario) {
      resumo.quantidade += 1
      resumo.centavos += magnitude
    } else {
      resumo.demaisEntradasQuantidade += 1
      resumo.demaisEntradasCentavos += magnitude
    }
  }
  return resumo
}
