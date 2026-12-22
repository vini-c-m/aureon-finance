/**
 * Categorias do Plano de Contas do usuário que podem ser atribuídas AUTOMATICAMENTE a um crédito (Entrada). A taxonomia de Despesas é majoritariamente de
 * gasto; uma regra de texto/nome que a aplica a uma Entrada produz "crédito categorizado como despesa" (auditoria forense Pacote 3, F15). Só estas famílias
 * descrevem naturezas de crédito: receita, transferência entre contas e investimento. Qualquer outra categoria num crédito fica para decisão humana — o motor
 * não escolhe (um reembolso/estorno de loja é ambíguo: reduz a despesa ou é receita?). Módulo puro; não decide Tipo Econômico.
 */
// 'transferencias familiares': agrupamento de PIX/TED com familiares, aprovado pela pessoa; entrada e saída são o sentido BANCÁRIO — não presume receita nem despesa.
const FAMILIAS_DE_CREDITO = ['receitas', 'transferencias entre contas', 'tranferencias entre contas', 'transferencias familiares', 'pagamentos e transferencias', 'investimento'] as const

function normalizar(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase()
}

export function categoriaPodeSerAutomaticaEmEntrada(categoria: string): boolean {
  const c = normalizar(categoria)
  return FAMILIAS_DE_CREDITO.some((f) => c === f)
}

/**
 * Simétrico de F15: uma categoria de RECEITA nunca é atribuída automaticamente a uma SAÍDA. Caso comprovado no corpus real: o estorno de uma loja
 * ("X" → Receitas/Restituições, Estornos e Devoluções) casava por texto com a COMPRA PARCELADA da mesma loja ("X", saída na fatura), que passava a figurar
 * como receita. Regras de transferência e de investimento continuam válidas em saída (aporte, pagamento de cartão).
 */
export function categoriaPodeSerAutomaticaEmSaida(categoria: string): boolean {
  return normalizar(categoria) !== 'receitas'
}

/** Família de investimento (inclusive a grafia antiga no plural): a compra deixa de ser despesa de consumo. Só torna mais forte a prova exigida. */
export function categoriaEhInvestimento(categoria: string): boolean {
  return /^investimentos?$/.test(normalizar(categoria))
}
