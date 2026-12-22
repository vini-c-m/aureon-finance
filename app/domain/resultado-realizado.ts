import { determinarPeriodo, periodosIguais, type Periodo } from './periodo.js'

/**
 * Resultado Realizado mensal (item 2 /). Regra financeira central: `resultadoCentavos`
 * é o campo `Resultado` DECLARADO pela fonte em Operações Finalizadas —
 * fonte canônica exclusiva. NUNCA recalculado a partir de Preço médio,
 * Quantidade, Preço Liquidação, Total Liquidação ou % Resultado — esses
 * campos são evidência auditável, nunca insumo de cálculo aqui.
 *
 * Entrada desta agregação já vem ANCORADA no snapshot vigente
 * (`listarOperacoesSnapshotVigente`) — este módulo não sabe nada
 * sobre snapshots, só agrega o que recebe. Snapshot anterior nunca participa
 * porque nunca chega até aqui.
 */

export interface OperacaoResultadoRealizadoParaAgregacao {
  id: number
  ativo: string
  operacao: string
  /** ISO yyyy-mm-dd — coluna "Data" da própria operação (evidência real). */
  data: string
  tipo: string
  corretora: string
  /** Inteiro de centavos exato — nunca `number` fracionário/float somado. */
  resultadoCentavos: number
  percentualResultado: number
}

/**
 * `perdasRealizadasCentavos` é sempre uma MAGNITUDE (>= 0) — decisão de
 * contrato explícita, para nunca haver ambiguidade de sinal
 * entre domínio, IPC e UI futura. A relação sempre válida é:
 * `resultadoLiquidoCentavos === ganhosRealizadosCentavos - perdasRealizadasCentavos`.
 * Nunca o valor bruto negativo da soma das perdas.
 */
export interface AgregadoResultadoRealizadoMensal {
  periodo: Periodo
  resultadoLiquidoCentavos: number
  ganhosRealizadosCentavos: number
  perdasRealizadasCentavos: number
  quantidadeOperacoesGanho: number
  quantidadeOperacoesPerda: number
  quantidadeOperacoesZero: number
  quantidadeTotalOperacoes: number
  /** Operações do período, para drill-down futuro — mesma ordem de chegada (já ordenadas por `id` na origem). */
  operacoes: OperacaoResultadoRealizadoParaAgregacao[]
}

/**
 * Filtra pelo mês/ano da PRÓPRIA `data` de cada operação — nunca por
 * competência declarada, nome de arquivo ou data de importação (essas nem
 * existem para este formato: Data é sempre evidência interna real).
 */
export function filtrarOperacoesPorPeriodo(
  operacoes: readonly OperacaoResultadoRealizadoParaAgregacao[],
  periodo: Periodo
): OperacaoResultadoRealizadoParaAgregacao[] {
  return operacoes.filter((op) => {
    const periodoOperacao = determinarPeriodo(op.data)
    return periodoOperacao !== null && periodosIguais(periodoOperacao, periodo)
  })
}

/**
 * Agregação pura (sem I/O) — soma inteira de centavos, nunca `Number`
 * fracionário acumulado (evita erro binário de ponto flutuante). Chamador
 * decide o conjunto de operações de entrada (sempre já ancorado no
 * snapshot vigente) e o período — esta função nunca decide isso sozinha.
 */
export function calcularResultadoRealizadoMensal(
  operacoesDoSnapshotVigente: readonly OperacaoResultadoRealizadoParaAgregacao[],
  periodo: Periodo
): AgregadoResultadoRealizadoMensal {
  const operacoesDoPeriodo = filtrarOperacoesPorPeriodo(operacoesDoSnapshotVigente, periodo)

  let resultadoLiquidoCentavos = 0
  let ganhosRealizadosCentavos = 0
  let perdasRealizadasCentavos = 0
  let quantidadeOperacoesGanho = 0
  let quantidadeOperacoesPerda = 0
  let quantidadeOperacoesZero = 0

  for (const operacao of operacoesDoPeriodo) {
    resultadoLiquidoCentavos += operacao.resultadoCentavos
    if (operacao.resultadoCentavos > 0) {
      ganhosRealizadosCentavos += operacao.resultadoCentavos
      quantidadeOperacoesGanho++
    } else if (operacao.resultadoCentavos < 0) {
      perdasRealizadasCentavos += -operacao.resultadoCentavos
      quantidadeOperacoesPerda++
    } else {
      quantidadeOperacoesZero++
    }
  }

  return {
    periodo,
    resultadoLiquidoCentavos,
    ganhosRealizadosCentavos,
    perdasRealizadasCentavos,
    quantidadeOperacoesGanho,
    quantidadeOperacoesPerda,
    quantidadeOperacoesZero,
    quantidadeTotalOperacoes: operacoesDoPeriodo.length,
    operacoes: operacoesDoPeriodo
  }
}

/**
 * Períodos disponíveis DERIVADOS exclusivamente das datas reais das
 * operações recebidas (sempre já ancoradas no snapshot vigente) — nunca
 * fabrica um mês intermediário sem evidência (ex.: janeiro+março presentes,
 * fevereiro ausente → fevereiro NUNCA aparece). Ordenado cronologicamente.
 */
export function derivarPeriodosDisponiveis(operacoes: readonly OperacaoResultadoRealizadoParaAgregacao[]): Periodo[] {
  const vistos = new Set<string>()
  const periodos: Periodo[] = []
  for (const operacao of operacoes) {
    const periodo = determinarPeriodo(operacao.data)
    if (!periodo) continue
    const chave = `${periodo.ano}-${periodo.mes}`
    if (vistos.has(chave)) continue
    vistos.add(chave)
    periodos.push(periodo)
  }
  return periodos.sort((a, b) => a.ano - b.ano || a.mes - b.mes)
}

/**
 * Distribuição por `Tipo` (vocabulário aberto observado da fonte)
 * — dimensão informativa simples, NUNCA a taxonomia patrimonial Categoria/
 * Subcategoria (`categoria_taxonomia_patrimonial`/`mapeamento_categoria_ativo`,
 * Fase 4): "Opções" aqui é só o texto declarado na coluna Tipo, nunca
 * mapeado automaticamente para "Renda Variável > Opções" ou qualquer outra
 * categoria — contratos independentes, nunca cruzados nesta fatia.
 */
export interface DistribuicaoTipoResultadoRealizado {
  tipo: string
  quantidadeOperacoes: number
  resultadoLiquidoCentavos: number
}

export function agruparResultadoRealizadoPorTipo(
  operacoes: readonly OperacaoResultadoRealizadoParaAgregacao[]
): DistribuicaoTipoResultadoRealizado[] {
  const porTipo = new Map<string, { quantidadeOperacoes: number; resultadoLiquidoCentavos: number }>()
  for (const operacao of operacoes) {
    const acumulado = porTipo.get(operacao.tipo) ?? { quantidadeOperacoes: 0, resultadoLiquidoCentavos: 0 }
    acumulado.quantidadeOperacoes++
    acumulado.resultadoLiquidoCentavos += operacao.resultadoCentavos
    porTipo.set(operacao.tipo, acumulado)
  }
  return [...porTipo.entries()].map(([tipo, v]) => ({ tipo, ...v }))
}
