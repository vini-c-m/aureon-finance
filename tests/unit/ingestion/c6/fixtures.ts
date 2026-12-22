import ExcelJS from 'exceljs'
import { CABECALHO_ESPERADO, SHEET_TRANSACTION, TITULO_EXTRATO } from '../../../../app/ingestion/c6/estrutura.js'

export interface LinhaC6Sintetica {
  dataLancamento: string
  dataContabil: string
  titulo: string
  descricao: string
  entrada: number
  saida: number
  saldoDoDia: number
}

const LINHA_PADRAO: LinhaC6Sintetica = {
  dataLancamento: '05/03/2026',
  dataContabil: '05/03/2026',
  titulo: 'PIX RECEBIDO TESTE',
  descricao: 'Pix recebido de TESTE',
  entrada: 123.45,
  saida: 0,
  saldoDoDia: 999.99
}

interface OpcoesC6Sintetico {
  linhas?: LinhaC6Sintetica[]
  linhaCabecalho?: number
  tituloExtrato?: string
  omitirAba?: boolean
  cabecalho?: readonly string[]
  /** Bloco de metadados acima do cabeçalho, como no real: linha → texto da coluna A (ex.: { 3: 'Agência: 1 / Conta: 99999999' }). Fictício. */
  metadados?: Readonly<Record<number, string>>
}

/** Planilha (não cifrada) com a assinatura estrutural do C6 Extrato — nenhum dado real. */
export async function construirC6Sintetico(opcoes: OpcoesC6Sintetico = {}): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  if (opcoes.omitirAba) {
    workbook.addWorksheet('OutraAba')
  } else {
    const ws = workbook.addWorksheet(SHEET_TRANSACTION)
    ws.getCell(1, 1).value = opcoes.tituloExtrato ?? TITULO_EXTRATO
    for (const [linhaMeta, texto] of Object.entries(opcoes.metadados ?? {})) ws.getCell(Number(linhaMeta), 1).value = texto

    const linhaCabecalho = opcoes.linhaCabecalho ?? 9
    const cabecalho = opcoes.cabecalho ?? CABECALHO_ESPERADO
    cabecalho.forEach((rotulo, i) => {
      ws.getCell(linhaCabecalho, i + 1).value = rotulo
    })

    const linhas = opcoes.linhas ?? [LINHA_PADRAO]
    let linha = linhaCabecalho + 1
    for (const l of linhas) {
      ws.getCell(linha, 1).value = l.dataLancamento
      ws.getCell(linha, 2).value = l.dataContabil
      ws.getCell(linha, 3).value = l.titulo
      ws.getCell(linha, 4).value = l.descricao
      ws.getCell(linha, 5).value = l.entrada
      ws.getCell(linha, 6).value = l.saida
      ws.getCell(linha, 7).value = l.saldoDoDia
      linha++
    }
  }

  const buffer = await workbook.xlsx.writeBuffer()
  return new Uint8Array(buffer)
}

export const LINHA_ENTRADA: LinhaC6Sintetica = {
  dataLancamento: '10/03/2026',
  dataContabil: '10/03/2026',
  titulo: 'PIX RECEBIDO TESTE',
  descricao: 'Pix recebido de TESTE',
  entrada: 500,
  saida: 0,
  saldoDoDia: 1500
}

export const LINHA_SAIDA: LinhaC6Sintetica = {
  dataLancamento: '11/03/2026',
  dataContabil: '12/03/2026',
  titulo: 'PAGAMENTO BOLETO TESTE',
  descricao: '',
  entrada: 0,
  saida: 200,
  saldoDoDia: 1300
}
