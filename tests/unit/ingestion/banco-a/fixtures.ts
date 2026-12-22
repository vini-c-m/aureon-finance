import ExcelJS from 'exceljs'
import { ABA_ESPERADA, CABECALHO_ESPERADO } from '../../../../app/ingestion/banco-a/estrutura.js'

/** Planilha sintética com a assinatura estrutural do formato Banco A — nenhum dado real. */
export async function construirBancoASintetico(
  linhas: ReadonlyArray<ReadonlyArray<string>>,
  opcoes?: { aba?: string; cabecalho?: ReadonlyArray<string> }
): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet(opcoes?.aba ?? ABA_ESPERADA)
  sheet.addRow([...(opcoes?.cabecalho ?? CABECALHO_ESPERADO)])
  for (const linha of linhas) sheet.addRow([...linha])
  const buffer = await workbook.xlsx.writeBuffer()
  return new Uint8Array(buffer)
}

export const LINHA_MOVIMENTO_1 = [
  '02/03/2026',
  'Compra Teste',
  'Estabelecimento Teste',
  '12345',
  '-50,00',
  'Saída'
] as const

export const LINHA_MOVIMENTO_2 = [
  '03/03/2026',
  'Deposito Teste',
  'Origem Teste',
  '67890',
  '1.200,00',
  'Entrada'
] as const

export const LINHA_SALDO_ANTERIOR = ['01/03/2026', 'Saldo Anterior', ' ', ' ', '100,00', ' '] as const
export const LINHA_SALDO_FINAL = ['04/03/2026', 'S A L D O', ' ', ' ', '1.250,00', ' '] as const
