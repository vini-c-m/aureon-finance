import ExcelJS from 'exceljs'
import { utils, write } from 'xlsx'
import { CABECALHO_ESPERADO } from '../../../../app/ingestion/c6-fatura/estrutura.js'

export interface LinhaFaturaSintetica {
  dataCompra: string | Date
  nomeCartao: string
  finalCartao: string
  categoria: string
  descricao: string
  parcela: string
  valorDolares: number
  cotacaoReais: number
  valorReais: number
}

const LINHA_PADRAO: LinhaFaturaSintetica = {
  dataCompra: '05/03/2026',
  nomeCartao: 'TESTE T TESTE',
  finalCartao: '1234',
  categoria: 'Categoria Teste',
  descricao: 'LOJA TESTE',
  parcela: 'Única',
  valorDolares: 0,
  cotacaoReais: 0,
  valorReais: 100.5
}

interface OpcoesFaturaSintetica {
  linhas?: LinhaFaturaSintetica[]
  nomeAba?: string
  tituloTitular?: string
  linhaCabecalho?: number
  omitirAba?: boolean
  cabecalho?: readonly string[]
}

/** Planilha (não cifrada) com a assinatura estrutural da fatura C6 — nenhum dado real. */
export async function construirFaturaC6Sintetica(opcoes: OpcoesFaturaSintetica = {}): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()

  if (!opcoes.omitirAba) {
    const ws = workbook.addWorksheet(opcoes.nomeAba ?? '10 de Março')
    ws.getCell(1, 1).value = opcoes.tituloTitular ?? 'Nome: TITULAR TESTE     Cartão Teste'

    const linhaCabecalho = opcoes.linhaCabecalho ?? 2
    const cabecalho = opcoes.cabecalho ?? CABECALHO_ESPERADO
    cabecalho.forEach((rotulo, i) => {
      ws.getCell(linhaCabecalho, i + 1).value = rotulo
    })

    const linhas = opcoes.linhas ?? [LINHA_PADRAO]
    let linha = linhaCabecalho + 1
    for (const l of linhas) {
      ws.getCell(linha, 1).value = l.dataCompra
      ws.getCell(linha, 2).value = l.nomeCartao
      ws.getCell(linha, 3).value = l.finalCartao
      ws.getCell(linha, 4).value = l.categoria
      ws.getCell(linha, 5).value = l.descricao
      ws.getCell(linha, 6).value = l.parcela
      ws.getCell(linha, 7).value = l.valorDolares
      ws.getCell(linha, 8).value = l.cotacaoReais
      ws.getCell(linha, 9).value = l.valorReais
      linha++
    }
  } else {
    workbook.addWorksheet('OutraAba')
  }

  const buffer = await workbook.xlsx.writeBuffer()
  return new Uint8Array(buffer)
}

/** Mesmo conteúdo lógico da fixture OOXML, serializado fisicamente como BIFF8/OLE2. */
export function construirFaturaC6Biff8Sintetica(opcoes: OpcoesFaturaSintetica = {}): Uint8Array {
  const workbook = utils.book_new()
  if (!opcoes.omitirAba) {
    const linhaCabecalho = opcoes.linhaCabecalho ?? 2
    const linhas: unknown[][] = [[opcoes.tituloTitular ?? 'Nome: TITULAR TESTE     Cartão Teste']]
    while (linhas.length < linhaCabecalho - 1) linhas.push([])
    linhas.push([...(opcoes.cabecalho ?? CABECALHO_ESPERADO)])
    for (const item of opcoes.linhas ?? [LINHA_PADRAO]) {
      linhas.push([
        item.dataCompra,
        item.nomeCartao,
        item.finalCartao,
        item.categoria,
        item.descricao,
        item.parcela,
        item.valorDolares,
        item.cotacaoReais,
        item.valorReais
      ])
    }
    utils.book_append_sheet(workbook, utils.aoa_to_sheet(linhas, { cellDates: true }), opcoes.nomeAba ?? '10 de Março')
  } else {
    utils.book_append_sheet(workbook, utils.aoa_to_sheet([['estrutura incompatível']]), 'OutraAba')
  }
  return new Uint8Array(write(workbook, { type: 'buffer', bookType: 'biff8', cellDates: true }))
}

export const LINHA_UNICA: LinhaFaturaSintetica = {
  dataCompra: '10/03/2026',
  nomeCartao: 'TESTE T TESTE',
  finalCartao: '1111',
  categoria: 'Categoria A',
  descricao: 'LOJA A',
  parcela: 'Única',
  valorDolares: 0,
  cotacaoReais: 0,
  valorReais: 50
}

export const LINHA_PARCELADA: LinhaFaturaSintetica = {
  dataCompra: '11/03/2026',
  nomeCartao: 'TESTE T TESTE',
  finalCartao: '1111',
  categoria: 'Categoria B',
  descricao: 'LOJA B',
  parcela: '2/10',
  valorDolares: 0,
  cotacaoReais: 0,
  valorReais: 30
}

export const LINHA_INTERNACIONAL: LinhaFaturaSintetica = {
  dataCompra: '12/03/2026',
  nomeCartao: 'TESTE T TESTE',
  finalCartao: '1111',
  categoria: 'Categoria C',
  descricao: 'LOJA ESTRANGEIRA',
  parcela: 'Única',
  valorDolares: 20,
  cotacaoReais: 5.1,
  valorReais: 102
}

export const LINHA_SEM_CATEGORIA: LinhaFaturaSintetica = {
  dataCompra: '13/03/2026',
  nomeCartao: 'TESTE T TESTE',
  finalCartao: '1111',
  categoria: '-',
  descricao: 'PAGAMENTO FATURA',
  parcela: 'Única',
  valorDolares: 0,
  cotacaoReais: 0,
  valorReais: -200
}
