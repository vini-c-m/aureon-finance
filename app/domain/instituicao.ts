/**
 * Instituição — derivada em memória a partir de `item_proposto.tipo`
 * (a origem já imutável de cada Transacao/Posição/Receita), NUNCA
 * persistida: é 100% determinística a partir de um dado que já não muda,
 * então armazená-la de novo seria duplicar estado (mesmo princípio de
 * `FORMATO_EXIBICAO` na F2-A).
 *
 * Só retorna um nome quando o DETECTOR daquele formato genuinamente
 * verifica uma string de marca dentro do próprio documento — nunca pelo
 * simples fato de um parser ter reconhecido a estrutura, nunca por nome de
 * arquivo. Auditado em código, formato a formato, no F3-C:
 *
 * - `lancamento-c6` (C6 Extrato): `app/ingestion/c6/estrutura.ts`
 *   `TITULO_EXTRATO = 'EXTRATO DE CONTA CORRENTE C6 BANK'`, verificado
 *   literalmente pelo detector — evidência real → `'C6'`.
 * - `lancamento-banco-a`: detector só verifica nome de aba
 *   ("Extrato Conta") + cabeçalho de colunas — nenhuma string de marca →
 *   `null`.
 * - `lancamento-fatura-c6`: detector só verifica o prefixo genérico
 *   "Nome: " (titular) + cabeçalho de colunas — nenhuma string "C6"
 *   apesar do nome interno do formato → `null`.
 * - `posicao-btg` / `receita-btg`: detector só verifica o título
 *   "Renda Variável" (termo financeiro comum, não é marca) → `null`.
 * - `lancamento-fatura-itau`: detector só verifica rótulos genéricos
 *   (Titular/Cartão) e a máscara de número de cartão — nenhuma string
 *   "Itaú" → `null`.
 * - `lancamento-santander`: detector verifica o banner "EXTRATO
 *   CONSOLIDADO INTELIGENTE" — produto proprietário do Santander,
 *   evidência real de marca → `'Santander'`.
 * - `posicao-xp`: detector só verifica o cabeçalho genérico "Conta: ... |
 *   Data da Posição Histórica: ..." — nenhuma string "XP" no conteúdo
 *   observado → `null`.
 * - `posicao-ativos` (correção pós-demo): HTML exportado do Excel, sem
 *   nenhuma marca/corretora provada no conteúdo (mesmo com uma coluna real
 *   "Corretora" por linha em um dos exemplares — o VALOR observado ali
 *   nunca vira instituição do documento inteiro) → `null`.
 *
 * Se um detector for reforçado no futuro para validar uma marca real
 * (ex.: C6 Fatura passar a exigir "C6" em algum lugar do conteúdo), esta
 * função deve ser atualizada junto — nunca adiantar aqui o que o detector
 * ainda não prova.
 */
export function obterInstituicao(origemTipo: string): string | null {
  if (origemTipo === 'lancamento-c6') return 'C6'
  if (origemTipo === 'lancamento-santander' || origemTipo === 'lancamento-fatura-santander') return 'Santander'
  return null
}

/**
 * D11 (b) — rótulo pelo FORMATO reconhecido, para os formatos cujo detector não prova uma marca no conteúdo. É declarado como formato (a UI mostra
 * "(pelo formato)"), NUNCA como instituição provada: não substitui `obterInstituicao` e não entra em nenhuma regra financeira. Se um detector passar a provar a
 * marca (D11 a, com análise autorizada dos documentos), o formato sai daqui e entra em `obterInstituicao`.
 */
const ROTULO_POR_FORMATO: Readonly<Record<string, string>> = {
  'lancamento-banco-a': 'Extrato BB',
  'lancamento-fatura-c6': 'Fatura C6',
  'lancamento-fatura-itau': 'Fatura Itaú',
  'posicao-btg': 'BTG',
  'receita-btg': 'BTG',
  'posicao-xp': 'XP'
}
export function obterRotuloFormatoInstituicao(origemTipo: string): string | null {
  return obterInstituicao(origemTipo) === null ? (ROTULO_POR_FORMATO[origemTipo] ?? null) : null
}
