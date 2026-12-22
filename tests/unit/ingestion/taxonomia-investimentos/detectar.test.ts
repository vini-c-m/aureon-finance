import { describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import { detectarBancoDadosInvestimentos } from '../../../../app/ingestion/taxonomia-investimentos/detectar.js'
import { construirBdiSintetico } from './fixtures.js'
import { construirReferenciaDespesasSintetica, construirXlsxDesconhecido } from '../taxonomia-cliente/fixtures.js'

async function workbookComEstrutura(nomeAba: string, cabecalhos: readonly string[]): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  const worksheet = workbook.addWorksheet(nomeAba)
  cabecalhos.forEach((cabecalho, indice) => {
    worksheet.getCell(1, indice + 1).value = cabecalho
  })
  const buffer = await workbook.xlsx.writeBuffer()
  return new Uint8Array(buffer)
}

describe('detectarBancoDadosInvestimentos', () => {
  it('reconhece pela estrutura integral, independentemente do filename', async () => {
    const bytes = await construirBdiSintetico([
      { codigoAtivo: 'COD-A', ativo: 'Ativo A', tipo: 'Renda Fixa', subTipo: 'Inflação' }
    ])
    expect(await detectarBancoDadosInvestimentos(bytes)).toEqual({ reconhecido: true })
  })

  it('rejeita cabeçalho alterado, aba extra e arquivo não OOXML', async () => {
    const linha = [{ codigoAtivo: 'COD-A', ativo: 'Ativo A', tipo: 'Renda Fixa', subTipo: 'Inflação' }]
    expect(await detectarBancoDadosInvestimentos(await construirBdiSintetico(linha, { cabecalhoIncompativel: true }))).toEqual({ reconhecido: false })
    expect(await detectarBancoDadosInvestimentos(await construirBdiSintetico(linha, { abaExtra: true }))).toEqual({ reconhecido: false })
    expect(await detectarBancoDadosInvestimentos(new Uint8Array([1, 2, 3, 4]))).toEqual({ reconhecido: false })
  })

  it('distingue Banco de Dados Despesas, Ativos OOXML, Patrimonio e XLSX desconhecido', async () => {
    const ativos = await workbookComEstrutura('Table', ['Ativo', 'Quantidade', 'Valor Atual'])
    const patrimonio = await workbookComEstrutura('Patrimonio', ['Categoria', 'Subcategoria', 'Ativo', 'Setembro'])
    expect(await detectarBancoDadosInvestimentos(await construirReferenciaDespesasSintetica())).toEqual({ reconhecido: false })
    expect(await detectarBancoDadosInvestimentos(ativos)).toEqual({ reconhecido: false })
    expect(await detectarBancoDadosInvestimentos(patrimonio)).toEqual({ reconhecido: false })
    expect(await detectarBancoDadosInvestimentos(await construirXlsxDesconhecido())).toEqual({ reconhecido: false })
  })
})
