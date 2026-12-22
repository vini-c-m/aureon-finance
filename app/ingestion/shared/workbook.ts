import type ExcelJS from 'exceljs'
import { exceljs } from './bibliotecas.js'

const ASSINATURA_OLE2 = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const

/**
 * `exceljs` declara `load(buffer: Buffer, …)` contra uma forma de `Buffer`
 * anterior à introdução de genéricos em `@types/node`; com a versão atual
 * (`Buffer<ArrayBuffer>` vs `Buffer` não-genérico) o compilador vê os dois
 * tipos como estruturalmente incompatíveis mesmo sendo o mesmo objeto em
 * runtime. Cast isolado aqui, documentado, em vez de espalhado pelas
 * chamadas — não é um cast de dado inseguro, só de anotação de tipo.
 *
 * Compartilhado entre formatos (Banco A, BTG, …): é só o carregamento
 * técnico do contêiner OOXML — nenhuma regra de negócio vive aqui.
 */
export async function carregarWorkbook(bytes: Uint8Array): Promise<ExcelJS.Workbook> {
  // Contêiner OLE2 (planilha protegida ou `.xls` antigo) não é OOXML: recusado pela assinatura, sem carregar a biblioteca só para descobrir isso.
  if (ASSINATURA_OLE2.every((byte, i) => bytes[i] === byte)) throw new Error('contêiner OLE2 não é uma planilha OOXML')
  const workbook = new (exceljs().Workbook)()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- ver comentário acima: incompatibilidade nominal entre versões de tipo, não de dado.
  await workbook.xlsx.load(Buffer.from(bytes) as any)
  return workbook
}

/**
 * `cell.value` de uma célula com fórmula devolve `{formula, result}` em vez
 * do valor calculado. Extrai o resultado quando aplicável; senão devolve o
 * valor bruto. Compartilhado porque é puramente técnico (exceljs), não
 * regra de formato.
 */
export function valorCelula(value: ExcelJS.CellValue): ExcelJS.CellValue {
  if (value !== null && typeof value === 'object' && 'result' in value) {
    return (value as { result: ExcelJS.CellValue }).result ?? null
  }
  return value
}
