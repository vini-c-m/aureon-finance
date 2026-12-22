import type { MovimentacaoIpc } from '../../../application/ipc-contract'

/**
 * Leituras de apresentação sobre campos que o backend já resolveu (`apresentacaoAusente`, `finalidadeNaoIdentificada`). Nenhuma regra financeira nova: o Resumo do mês e a lista de
 * Movimentações usam a MESMA definição de "classificada" e de "sem finalidade".
 */

/** PIX/TED cuja finalidade ninguém identificou (abaixo da materialidade ou ainda pendente por valor): marcado "Sem finalidade". */
export function semFinalidade(item: MovimentacaoIpc): boolean {
  return item.finalidadeNaoIdentificada === 'sem-finalidade' || item.finalidadeNaoIdentificada === 'obrigatoria'
}

/** "Classificada" = finalidade explicada (Categoria/Subcategoria OU Tipo Econômico), nunca só a categoria de apresentação do tipo de movimentação. */
export function estaClassificada(item: MovimentacaoIpc): boolean {
  return item.apresentacaoAusente === null && !semFinalidade(item)
}

/**
 * "Tratamento estrutural" = a finalidade explicada pelo TIPO ECONÔMICO de exclusão (transferência própria, pagamento de fatura, estorno, aporte
 * resgate). Lido do contrato canônico que o backend já resolveu (`fluxoFinanceiro.tipo === 'excluido'`), nunca de texto nem de regra no renderer.
 */
export function ehEstrutural(item: MovimentacaoIpc): boolean {
  // estorno conta em Entradas/Saídas, mas continua sendo explicado pela natureza, sem categoria
  return estaClassificada(item) && (item.fluxoFinanceiro.tipo === 'excluido' || item.tipoEconomico === 'Estorno')
}

/** "Com categoria" = classificada, com categoria, e NÃO estrutural. A categoria de apresentação ("PIX e TED Enviados") nunca conta. */
export function temCategoria(item: MovimentacaoIpc): boolean {
  return estaClassificada(item) && item.categoria !== null && !ehEstrutural(item)
}
