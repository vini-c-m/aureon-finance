import { describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import { extrairDataBaseDaCapaBtg } from '../../../app/ingestion/btg/estrutura.js'

function capa(texto: string | null) {
  const ws = new ExcelJS.Workbook().addWorksheet('Capa')
  ws.getCell(4, 3).value = 'Extrato da Conta Investimento'
  if (texto !== null) ws.getCell(12, 3).value = texto
  return ws
}

describe('extrairDataBaseDaCapaBtg — só mês civil fechado vira data-base', () => {
  it('mês fechado → último dia (inclusive fevereiro)', () => {
    expect(extrairDataBaseDaCapaBtg(capa('Período de 01/03/26 a 31/03/26'))).toBe('2026-03-31')
    expect(extrairDataBaseDaCapaBtg(capa('Período de 01/02/26 a 28/02/26'))).toBe('2026-02-28')
  })
  it('período parcial, de vários meses, sem capa ou sem o texto → null (a competência continua humana)', () => {
    expect(extrairDataBaseDaCapaBtg(capa('Período de 01/03/26 a 15/03/26'))).toBeNull()
    expect(extrairDataBaseDaCapaBtg(capa('Período de 05/03/26 a 31/03/26'))).toBeNull()
    expect(extrairDataBaseDaCapaBtg(capa('Período de 01/02/26 a 31/03/26'))).toBeNull()
    expect(extrairDataBaseDaCapaBtg(capa(null))).toBeNull()
    expect(extrairDataBaseDaCapaBtg(undefined)).toBeNull()
  })
})
