import type { Row } from 'exceljs'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import { ABA_BANCO_DADOS_INVESTIMENTOS, normalizarTexto } from './estrutura.js'

export interface DeteccaoBancoDadosInvestimentos {
  reconhecido: boolean
}

export const CABECALHO_BANCO_DADOS_INVESTIMENTOS = [
  'Código Ativo',
  'Ativo',
  'Quantidade',
  'Preço Médio',
  'Valor Investido',
  'Resgate',
  'Preço Fechamento 31/12/2024',
  'Saldo Bruto',
  '% Part. Ativo',
  '% Part. Ideal',
  'Resultado',
  'Resultado%',
  'Tipo',
  'Sub_tipo',
  'Carteira',
  'Banco/Corretora',
  'Proventos Recebidos',
  'Proventos %',
  'Resultado de Operações Fianalizadas',
  'Resultado de Operações Fianalizadas %',
  'Resultado com Opções',
  'Resultado com Opções %',
  'Resultado Geral',
  'Resultado Geral %'
] as const

function cabecalhoExato(linha: Row): boolean {
  if (linha.cellCount !== CABECALHO_BANCO_DADOS_INVESTIMENTOS.length) return false
  return CABECALHO_BANCO_DADOS_INVESTIMENTOS.every(
    (rotulo, indice) => normalizarTexto(valorCelula(linha.getCell(indice + 1).value)) === rotulo
  )
}

/**
 * Detector estrito da referência patrimonial. Nome, extensão e caminho
 * nunca participam: a assinatura é OOXML, aba única `Planilha1`, 24
 * colunas e cabeçalho integral comprovado no documento real.
 */
export async function detectarBancoDadosInvestimentos(bytes: Uint8Array): Promise<DeteccaoBancoDadosInvestimentos> {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    return { reconhecido: false }
  }

  try {
    const workbook = await carregarWorkbook(bytes)
    if (workbook.worksheets.length !== 1 || workbook.worksheets[0]?.name !== ABA_BANCO_DADOS_INVESTIMENTOS) {
      return { reconhecido: false }
    }
    const worksheet = workbook.worksheets[0]
    if (!worksheet || worksheet.columnCount !== CABECALHO_BANCO_DADOS_INVESTIMENTOS.length) return { reconhecido: false }
    if (!cabecalhoExato(worksheet.getRow(1))) return { reconhecido: false }

    for (let numeroLinha = 2; numeroLinha <= worksheet.rowCount; numeroLinha++) {
      const linha = worksheet.getRow(numeroLinha)
      const codigo = normalizarTexto(valorCelula(linha.getCell(1).value))
      const ativo = normalizarTexto(valorCelula(linha.getCell(2).value))
      const tipo = normalizarTexto(valorCelula(linha.getCell(13).value))
      const subTipo = normalizarTexto(valorCelula(linha.getCell(14).value))
      if ((codigo !== '' || ativo !== '') && tipo !== '' && subTipo !== '') return { reconhecido: true }
    }
    return { reconhecido: false }
  } catch {
    return { reconhecido: false }
  }
}
