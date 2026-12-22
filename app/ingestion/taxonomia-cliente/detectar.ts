import type { Row } from 'exceljs'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import {
  ABA_HISTORICO_CLASSIFICADO,
  ABA_PLANO_DE_CONTAS,
  ABA_TAB_REGRAS,
  LINHA_CABECALHO_HISTORICO,
  normalizarTexto
} from './estrutura.js'

export interface DeteccaoBancoDadosDespesas {
  reconhecido: boolean
}

const ABAS_ESPERADAS = [ABA_HISTORICO_CLASSIFICADO, ABA_TAB_REGRAS, ABA_PLANO_DE_CONTAS] as const

const CABECALHO_EXTRATO = [
  'Data',
  'Ano',
  'Mês',
  'Banco',
  'Conta/ Pagamento Cartão de Crédito',
  'Descrição',
  'Receita',
  'Despesa',
  'Categoria',
  'Subcategoria'
] as const

const CABECALHO_TAB_REGRAS = ['Palavra-Chave', 'Categoria', 'Tipo'] as const

function cabecalhoExato(linha: Row, esperado: readonly string[]): boolean {
  if (linha.cellCount !== esperado.length) return false
  return esperado.every((rotulo, indice) => normalizarTexto(valorCelula(linha.getCell(indice + 1).value)) === rotulo)
}

/**
 * Detector estrito da planilha de referência de Despesas. A identidade vem
 * exclusivamente do conteúdo OOXML: conjunto exato de abas, cabeçalho real
 * do ledger na linha 5, cabeçalho de TabRegras e estrutura de duas colunas
 * do Plano de Contas. Nome, extensão e caminho do arquivo nunca participam.
 */
export async function detectarBancoDadosDespesas(bytes: Uint8Array): Promise<DeteccaoBancoDadosDespesas> {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    return { reconhecido: false }
  }
  try {
    const workbook = await carregarWorkbook(bytes)
    const nomes = workbook.worksheets.map((aba) => aba.name)
    if (nomes.length !== ABAS_ESPERADAS.length || ABAS_ESPERADAS.some((nome) => !nomes.includes(nome))) {
      return { reconhecido: false }
    }

    const extrato = workbook.getWorksheet(ABA_HISTORICO_CLASSIFICADO)
    const tabRegras = workbook.getWorksheet(ABA_TAB_REGRAS)
    const plano = workbook.getWorksheet(ABA_PLANO_DE_CONTAS)
    if (!extrato || !tabRegras || !plano) return { reconhecido: false }

    if (!cabecalhoExato(extrato.getRow(LINHA_CABECALHO_HISTORICO), CABECALHO_EXTRATO)) return { reconhecido: false }
    if (!cabecalhoExato(tabRegras.getRow(1), CABECALHO_TAB_REGRAS)) return { reconhecido: false }

    // O exemplar aprovado não possui cabeçalho no Plano de Contas. A
    // assinatura comprovável é: exatamente duas colunas e ao menos um par
    // Categoria/Subcategoria não vazio a partir da linha 2.
    if (plano.columnCount !== 2) return { reconhecido: false }
    for (let numeroLinha = 2; numeroLinha <= plano.rowCount; numeroLinha++) {
      const linha = plano.getRow(numeroLinha)
      const categoria = normalizarTexto(valorCelula(linha.getCell(1).value))
      const subcategoria = normalizarTexto(valorCelula(linha.getCell(2).value))
      if (categoria !== '' && subcategoria !== '') return { reconhecido: true }
    }
    return { reconhecido: false }
  } catch {
    return { reconhecido: false }
  }
}
