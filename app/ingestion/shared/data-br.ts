/**
 * dd/mm/aaaa -> ISO yyyy-mm-dd, ou `null` se o formato não confere.
 * Puramente sintático (não valida se a data é calendarialmente real além
 * do que o regex exige). Compartilhado porque Banco A e C6 Extrato usam
 * exatamente o mesmo formato textual de data — extraído aqui só depois de
 * comprovado em dois formatos reais, não especulativamente.
 */
export function normalizarDataBr(valorBruto: string): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(valorBruto)
  if (!match) return null
  const [, dia, mes, ano] = match
  return `${ano}-${mes}-${dia}`
}
