import ExcelJS from 'exceljs'
import { ABA_BANCO_DADOS_INVESTIMENTOS } from '../../../../app/ingestion/taxonomia-investimentos/estrutura.js'
import { CABECALHO_BANCO_DADOS_INVESTIMENTOS } from '../../../../app/ingestion/taxonomia-investimentos/detectar.js'

export interface LinhaBdiSintetica {
  codigoAtivo: string
  ativo: string
  tipo: string
  subTipo: string
  carteira?: string
  quantidade?: number
  valorInvestido?: number
  saldoBruto?: number
  resultado?: number
  banco?: string
  proventos?: number
}

/**
 * Planilha sintética com a assinatura estrutural de "Banco de Dados
 * Investimentos.xlsx" — nenhum dado real. Só as 4 colunas usadas por esta
 * fatia (Código Ativo=1, Ativo=2, Tipo=13, Sub_tipo=14); demais colunas do
 * exemplar real (Quantidade, Preço Médio, Carteira, Proventos, ...) nunca
 * são lidas por `extrairTaxonomiaPatrimonial`/`extrairMapeamentoAtivos` —
 * omitidas aqui deliberadamente.
 */
export async function construirBdiSintetico(
  linhas: LinhaBdiSintetica[],
  opcoes?: { omitirAba?: boolean; cabecalhoIncompativel?: boolean; abaExtra?: boolean }
): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  if (!opcoes?.omitirAba) {
    const ws = workbook.addWorksheet(ABA_BANCO_DADOS_INVESTIMENTOS)
    CABECALHO_BANCO_DADOS_INVESTIMENTOS.forEach((cabecalho, indice) => {
      ws.getCell(1, indice + 1).value = cabecalho
    })
    if (opcoes?.cabecalhoIncompativel) ws.getCell(1, 24).value = 'Outro campo'
    let linha = 2
    for (const l of linhas) {
      ws.getCell(linha, 1).value = l.codigoAtivo
      ws.getCell(linha, 2).value = l.ativo
      ws.getCell(linha, 3).value = l.quantidade ?? null
      ws.getCell(linha, 5).value = l.valorInvestido ?? null
      ws.getCell(linha, 8).value = l.saldoBruto ?? null
      ws.getCell(linha, 11).value = l.resultado ?? null
      ws.getCell(linha, 13).value = l.tipo
      ws.getCell(linha, 14).value = l.subTipo
      ws.getCell(linha, 15).value = l.carteira ?? ''
      ws.getCell(linha, 16).value = l.banco ?? ''
      ws.getCell(linha, 17).value = l.proventos ?? null
      linha++
    }
    if (opcoes?.abaExtra) workbook.addWorksheet('OutraAba')
  } else {
    workbook.addWorksheet('OutraAba')
  }
  const buffer = await workbook.xlsx.writeBuffer()
  return new Uint8Array(buffer)
}
