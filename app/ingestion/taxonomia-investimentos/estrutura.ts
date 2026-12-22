/**
 * Assinatura estrutural de "Banco de Dados Investimentos.xlsx" (Fase 4) — planilha
 * de referência real do usuário, corpus documentos reais de referência (fora do repositório). Auditoria
 * confirmou: aba única "Planilha1", cabeçalho na linha 1, 242 linhas de
 * dados no exemplar de Março/2026. Vive como referência do usuário, nunca
 * como documento de entrada do parser (mesmo princípio de
 * `taxonomia-cliente/`): não passa por `identificarDocumentoFisico`,
 * `RegistroExtraido` nem `ItemProposto`.
 *
 * Cada linha representa uma posição de um titular específico (coluna
 * "Carteira" = titulares A e B) — o MESMO Código Ativo aparece em mais de
 * uma linha quando os dois titulares o possuem (confirmado: "DEB-IRJS14"
 * aparece uma vez para titular B, outra para titular A, sempre com o mesmo par
 * Tipo/Sub_tipo). A taxonomia (Tipo/Sub_tipo) é sempre a mesma para o
 * mesmo Código Ativo — só valores/quantidade variam por titular, nunca
 * extraídos aqui (Fase 4 usa esta planilha exclusivamente como evidência
 * de TAXONOMIA, nunca de valor patrimonial).
 */

export const ABA_BANCO_DADOS_INVESTIMENTOS = 'Planilha1'

/**
 * Posição fixa por coluna (1 = coluna A), igual à convenção já usada pelos
 * demais formatos — nunca inferida por rótulo textual. Cabeçalho real
 * (linha 1): "Código Ativo","Ativo","Quantidade","Preço Médio","Valor
 * Investido","Resgate","Preço Fechamento 31/12/2024","Saldo Bruto","%
 * Part. Ativo","% Part. Ideal","Resultado","Resultado%","Tipo","Sub_tipo",
 * "Carteira","Banco/Corretora", + colunas de proventos/resultado de
 * operações (não usadas nesta fatia).
 */
export const COLUNA_CODIGO_ATIVO = 1
export const COLUNA_ATIVO = 2
export const COLUNA_TIPO = 13
export const COLUNA_SUB_TIPO = 14

export function normalizarTexto(valor: unknown): string {
  return String(valor ?? '').trim()
}
