/**
 * Assinatura estrutural das três abas de referência do usuário usadas como
 * conhecimento determinístico (F3-E + pós-F3-F): Plano de
 * Contas (taxonomia Categoria/Subcategoria), TabRegras (seed curada de
 * palavra-chave → Categoria/Subcategoria) e Extrato (histórico de
 * lançamentos já classificados pelo próprio usuário — fonte adicional de
 * conhecimento determinístico: descrição recorrente → Categoria/
 * Subcategoria consistente). Vivem dentro de "Banco de Dados
 * Despesas.xlsx" (corpus real, documentos reais de referência (fora do repositório)) — nunca tratadas como
 * documento de entrada do parser: não passam por
 * `identificarDocumentoFisico`, `RegistroExtraido` nem `ItemProposto`.
 */

export const ABA_PLANO_DE_CONTAS = 'Plano de Contas'
export const ABA_TAB_REGRAS = 'TabRegras'
export const ABA_HISTORICO_CLASSIFICADO = 'Extrato'

/**
 * Posição fixa por coluna (1 = coluna A), igual à convenção já usada pelos
 * demais formatos (Banco A, C6): nunca inferida por rótulo textual
 * ambíguo. Plano de Contas: A=Categoria, B=Subcategoria (linha 1 vazia no
 * exemplar real). TabRegras: A=Palavra-Chave, B=Categoria, C=Subcategoria
 * — a coluna C é rotulada "Tipo" pelo usuário no cabeçalho real, mas
 * carrega valores de subcategoria (ex.: "Lanche", "Feira"); o rótulo do
 * usuário não é usado para decidir o mapeamento, só a posição.
 */
export const COLUNA_PLANO_CATEGORIA = 1
export const COLUNA_PLANO_SUBCATEGORIA = 2

export const COLUNA_REGRA_PALAVRA_CHAVE = 1
export const COLUNA_REGRA_CATEGORIA = 2
export const COLUNA_REGRA_SUBCATEGORIA = 3

/**
 * Extrato: cabeçalho real na linha 5 (linhas 1–4 são decorativas/vazias no
 * exemplar do usuário) — "Data","Ano","Mês","Banco","Conta/ Pagamento
 * Cartão de Crédito","Descrição","Receita","Despesa","Categoria",
 * "Subcategoria". Dados começam na linha 6.
 */
export const LINHA_CABECALHO_HISTORICO = 5
/** Data da linha: lida SÓ para derivar a âncora de independência (hash) das observações do histórico — a data nunca sai da extração. */
export const COLUNA_HISTORICO_DATA = 1
export const COLUNA_HISTORICO_DESCRICAO = 6
/** "Receita" e "Despesa": lidas SÓ para saber o sentido da linha (base de conhecimento, E1) — o valor nunca sai da extração. */
export const COLUNA_HISTORICO_RECEITA = 7
export const COLUNA_HISTORICO_DESPESA = 8
/** "Banco" e "Conta/ Pagamento Cartão de Crédito": lidas SÓ para a impressão opaca da compra — banco e conta nunca saem da extração em claro. */
export const COLUNA_HISTORICO_BANCO = 4
export const COLUNA_HISTORICO_CONTA = 5
export const COLUNA_HISTORICO_CATEGORIA = 9
export const COLUNA_HISTORICO_SUBCATEGORIA = 10

export function normalizarTexto(valor: unknown): string {
  return String(valor ?? '').trim()
}
