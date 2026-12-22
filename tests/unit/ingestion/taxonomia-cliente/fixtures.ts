import ExcelJS from 'exceljs'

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
]

export async function construirReferenciaDespesasSintetica(opcoes?: {
  cabecalhoIncompativel?: boolean
  abaExtra?: boolean
}): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  const extrato = workbook.addWorksheet('Extrato')
  for (let linha = 1; linha < 5; linha++) extrato.addRow([])
  extrato.addRow(opcoes?.cabecalhoIncompativel ? ['Cabeçalho desconhecido'] : CABECALHO_EXTRATO)
  extrato.addRow([new Date(Date.UTC(2026, 2, 1)), 2026, 'Março', 'BANCO SINTÉTICO', 'CONTA-SINTÉTICA-NÃO-PERSISTIR', 'MERCADO TESTE', null, 25, 'Casa', 'Mercado'])

  const regras = workbook.addWorksheet('TabRegras')
  regras.addRow(['Palavra-Chave', 'Categoria', 'Tipo'])
  regras.addRow(['mercado teste', 'Casa', 'Mercado'])

  const plano = workbook.addWorksheet('Plano de Contas')
  plano.addRow([])
  plano.addRow(['Casa', 'Mercado'])

  if (opcoes?.abaExtra) workbook.addWorksheet('Outra aba')
  return new Uint8Array(await workbook.xlsx.writeBuffer())
}

export async function construirXlsxDesconhecido(): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  workbook.addWorksheet('Dados').addRow(['Coluna A', 'Coluna B'])
  return new Uint8Array(await workbook.xlsx.writeBuffer())
}
