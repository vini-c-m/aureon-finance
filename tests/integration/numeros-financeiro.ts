import type { FinanceiroMensalIpc, ResumoHome } from '../../app/application/ipc-contract.js'

/**
 * Só os NÚMEROS do Financeiro (o que o filtro de vigência poderia alterar). Exclui o estado informativo de
 * vigência, o comparativo e os insights — que legitimamente mudam quando o estado dos escopos muda.
 */
export function numerosFinanceiros(f: FinanceiroMensalIpc) {
  return { periodo: f.periodo, temCobertura: f.temCobertura, fluxo: f.fluxo, despesasPorCategoria: f.despesasPorCategoria, outrasMovimentacoes: f.outrasMovimentacoes }
}

/** Só os NÚMEROS da Home (exclui o estado de vigência e os insights, que legitimamente mudam com os estados). */
export function numerosHome(h: ResumoHome) {
  return {
    documentosProcessados: h.documentosProcessados,
    movimentacoesConfirmadas: h.movimentacoesConfirmadas,
    entradas: [h.entradasObservadas, h.entradasValor],
    saidas: [h.saidasObservadas, h.saidasValor],
    salarioIdentificado: h.salarioIdentificado,
    movimentacoesComFinalidade: h.movimentacoesComFinalidade,
    movimentacoesSemFinalidade: h.movimentacoesSemFinalidade,
    distribuicaoCategorias: h.distribuicaoCategorias,
    distribuicaoOutrasMovimentacoes: h.distribuicaoOutrasMovimentacoes,
    posicoesConfirmadas: h.posicoesConfirmadas,
    receitasConfirmadas: h.receitasConfirmadas,
    pendencias: h.pendencias
  }
}
