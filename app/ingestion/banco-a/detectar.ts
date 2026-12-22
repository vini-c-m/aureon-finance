import type ExcelJS from 'exceljs'
import { ABA_ESPERADA, CABECALHO_ESPERADO, normalizarTexto } from './estrutura.js'
import { carregarWorkbook } from '../shared/workbook.js'

export type ResultadoDeteccao = { reconhecido: true } | { reconhecido: false; motivo: string }

/**
 * Detecção estrutural do formato Banco A. Nunca confia em nome de
 * arquivo/extensão/caminho — só em: (1) contêiner OOXML válido, (2) aba com
 * nome exato, (3) cabeçalho exato na linha 1. Qualquer divergência rejeita
 * com motivo específico; não há fallback permissivo.
 */
export async function detectarFormatoBancoA(bytes: Uint8Array): Promise<ResultadoDeteccao> {
  let workbook: ExcelJS.Workbook
  try {
    workbook = await carregarWorkbook(bytes)
  } catch {
    return { reconhecido: false, motivo: 'não é uma planilha OOXML válida (ou está protegida/corrompida)' }
  }

  const worksheet = workbook.getWorksheet(ABA_ESPERADA)
  if (!worksheet) {
    return { reconhecido: false, motivo: `aba "${ABA_ESPERADA}" não encontrada` }
  }

  const headerRow = worksheet.getRow(1)
  const cabecalhoConfere = CABECALHO_ESPERADO.every(
    (esperado, index) => normalizarTexto(headerRow.getCell(index + 1).value) === esperado
  )
  if (!cabecalhoConfere) {
    return { reconhecido: false, motivo: 'cabeçalho da linha 1 não corresponde ao formato esperado' }
  }

  return { reconhecido: true }
}
