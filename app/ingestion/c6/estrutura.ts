import type ExcelJS from 'exceljs'

/**
 * Assinatura estrutural do extrato de conta C6, reconfirmada na F1-D contra
 * o exemplar real (após desbloqueio): aba "Transaction", título de
 * conteúdo na primeira célula, cabeçalho de 7 colunas. Detecção opera
 * sobre bytes JÁ DECIFRADOS — nunca sobre nome de arquivo/extensão.
 */

export const SHEET_TRANSACTION = 'Transaction'
export const TITULO_EXTRATO = 'EXTRATO DE CONTA CORRENTE C6 BANK'

export const CABECALHO_ESPERADO = [
  'Data Lançamento',
  'Data Contábil',
  'Título',
  'Descrição',
  'Entrada(R$)',
  'Saída(R$)',
  'Saldo do Dia(R$)'
] as const

const LIMITE_BUSCA_CABECALHO = 30

export function normalizarTexto(valor: unknown): string {
  return String(valor ?? '').trim()
}

/**
 * O cabeçalho está na linha 9 no exemplar conhecido, mas a posição não é
 * tratada como identidade — o bloco de metadados acima dele (agência/conta,
 * data de geração, período) pode variar de tamanho entre extratos de
 * períodos diferentes. Busca dinâmica pelo texto exato, não hardcode de
 * linha.
 */
export function localizarLinhaCabecalho(worksheet: ExcelJS.Worksheet): number | null {
  const limite = Math.min(LIMITE_BUSCA_CABECALHO, worksheet.rowCount)
  for (let linha = 1; linha <= limite; linha++) {
    const row = worksheet.getRow(linha)
    const confere = CABECALHO_ESPERADO.every(
      (esperado, indice) => normalizarTexto(row.getCell(indice + 1).value) === esperado
    )
    if (confere) return linha
  }
  return null
}

/** Lançado quando o conteúdo desbloqueado não corresponde ao formato C6 Extrato — nunca contém PII/valor. */
export class FormatoNaoReconhecidoErrorC6 extends Error {}

/** Lançado quando a estrutura geral confere mas um campo individual diverge do padrão observado — defensivo. */
export class CampoInesperadoErrorC6 extends Error {}
