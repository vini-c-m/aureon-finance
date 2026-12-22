/**
 * Assinatura estrutural do formato "extrato de conta corrente, Banco A",
 * caracterizada empiricamente na F1-A. Nunca usar nome de arquivo/extensão
 * como evidência — só estrutura de conteúdo real.
 */

export const ABA_ESPERADA = 'Extrato Conta'

export const CABECALHO_ESPERADO = [
  'Data',
  'Lançamento',
  'Detalhes',
  'N° documento',
  'Valor',
  'Tipo Lançamento'
] as const

/**
 * As 3 variações de rótulo de linha de saldo observadas no exemplar real —
 * não é regex genérico para "parece saldo": só os marcadores efetivamente
 * vistos. Comparação por texto colapsado (sem espaços, maiúsculo) porque um
 * dos três rótulos observados usa espaçamento letra a letra ("S A L D O").
 */
const MARCADORES_NAO_TRANSACIONAIS = new Set(['SALDOANTERIOR', 'SALDODODIA', 'SALDO'])

export function normalizarTexto(valor: unknown): string {
  return String(valor ?? '').trim()
}

function colapsarEspacos(valor: string): string {
  return valor.replace(/\s+/g, '').toUpperCase()
}

export function ehLinhaNaoTransacional(lancamento: string): boolean {
  return MARCADORES_NAO_TRANSACIONAIS.has(colapsarEspacos(lancamento))
}
