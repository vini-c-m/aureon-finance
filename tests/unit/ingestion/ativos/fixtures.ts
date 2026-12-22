import ExcelJS from 'exceljs'
import { COLUNAS_ATIVOS } from '../../../../app/ingestion/ativos/estrutura.js'

/** Fixture sintética (nunca dados reais do usuário) — mesma estrutura HTML comprovada nos exemplares reais titulares A e B. */

export function construirAtivosSintetico(opts?: { comColunasInes?: boolean }): Uint8Array {
  const cabecalhoEduardo = '<th>Ativo</th><th>Qtd</th><th>Preço médio</th><th>Preço de aquisição</th><th>Opção</th><th>Total investido</th><th>Preço atual</th><th>Total atual</th><th>Ganho</th><th>% Ganho</th><th>Setor</th>'
  const cabecalhoInes =
    '<th>Ativo</th><th>Qtd</th><th>Preço médio</th><th>Preço de aquisição</th><th>Operação</th><th>Corretora</th><th>Opção</th><th>Total investido</th><th>Preço atual</th><th>Total atual</th><th>Ganho</th><th>% Ganho</th><th>Setor</th>'

  const linhasEduardo = [
    '<tr><td>Fundo Teste Multimercado</td><td>8.214,31872906</td><td>-</td><td>-</td><td></td><td>R$ 15.000,00</td><td>-</td><td>R$ 15.429,84</td><td>R$ 429,47</td><td>2,86 %</td><td>Fundo Multimercado</td></tr>',
    '<tr><td>TEST3</td><td>500</td><td>R$ 25,21</td><td>R$ 25,21</td><td></td><td>R$ 12.606,06</td><td>R$ 23,00</td><td>R$ 11.500,00</td><td>-R$ 1.106,06</td><td>-8,78 %</td><td>Serviços Financeiros</td></tr>',
    '<tr><td>TESTA301 (vendido)</td><td>-100</td><td>R$ 3,03</td><td>R$ 3,03</td><td>CALL</td><td>-R$ 302,64</td><td>R$ 1,65</td><td>-R$ 165,00</td><td>R$ 137,64</td><td>45,48 %</td><td>Opção</td></tr>',
    '<tr><td>CRA Pré Teste 15/09/2033</td><td>-</td><td>-</td><td>-</td><td></td><td>R$ 5.000,00</td><td>-</td><td>R$ 5.100,00</td><td>R$ 100,00</td><td>2,00 %</td><td>Renda Fixa</td></tr>',
    '<tr><td>3 ativos</td><td></td><td>Total:</td><td></td><td></td><td>R$ 32.606,06</td><td></td><td>R$ 32.029,84</td><td>-R$ 439,58</td><td>-1.35 %</td><td></td></tr>'
  ]

  const linhasInes = [
    '<tr><td>TESTE11 (vendido)</td><td>-3</td><td>R$ 45,23</td><td>R$ 45,23</td><td>Vendido</td><td>(Todas)</td><td></td><td>-R$ 135,68</td><td>R$ 61,00</td><td>-R$ 183,00</td><td>-R$ 47,32</td><td>-34,88 %</td><td>Lajes Corporativas</td></tr>',
    '<tr><td>ALUG11</td><td>10</td><td>R$ 31,71</td><td>R$ 31,71</td><td>Comprado</td><td>(Todas)</td><td></td><td>R$ 317,12</td><td>R$ 39,10</td><td>R$ 391,00</td><td>R$ 73,88</td><td>23,30 %</td><td>Fundo de índice</td></tr>',
    '<tr><td>2 ativos</td><td></td><td>Total:</td><td></td><td></td><td></td><td></td><td>R$ 181,44</td><td></td><td>R$ 208,00</td><td>R$ 26,56</td><td>14.63 %</td><td></td></tr>'
  ]

  const cabecalho = opts?.comColunasInes ? cabecalhoInes : cabecalhoEduardo
  const linhas = opts?.comColunasInes ? linhasInes : linhasEduardo

  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><meta http-equiv="content-type" content="application/vnd.ms-excel; charset=UTF-8"><head></head><body><div class="Section1"><table><thead><tr>${cabecalho}</tr></thead><tbody>${linhas.join('')}</tbody></table></div></body></html>`

  return new TextEncoder().encode(html)
}

export function construirHtmlSemColunasEsperadas(): Uint8Array {
  const html = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><body><table><thead><tr><th>Coluna X</th></tr></thead><tbody><tr><td>valor</td></tr></tbody></table></body></html>'
  return new TextEncoder().encode(html)
}

export async function construirAtivosOoxmlSintetico(opts?: { incompativel?: boolean }): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  const worksheet = workbook.addWorksheet('Table')
  worksheet.addRow(opts?.incompativel ? ['Coluna desconhecida'] : [...COLUNAS_ATIVOS])
  if (!opts?.incompativel) {
    worksheet.addRow(['TESTE11', 10, 20.5, 20.5, 'Comprado', 'Corretora Teste', null, 205, 21, 210, 5, 0.02439024, 'Fundo de índice'])
    worksheet.addRow(['FUNDO TESTE', '-', '-', '-', '', '', '', 1000, '-', 1100, 100, 0.1, 'Renda Fixa'])
    worksheet.addRow(['2 ativos', null, 'Total:', null, null, null, null, 1205, null, 1310, 105, '8,71 %', null])
    for (const row of [2, 3]) {
      for (const col of [3, 4, 8, 9, 10, 11]) worksheet.getCell(row, col).numFmt = '"R$" #,##0.00;[Red]-"R$" #,##0.00'
      worksheet.getCell(row, 12).numFmt = '0.00%'
    }
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer())
}

/** Mesma posição sintética em exportações diferentes; valores declarados não dependem da quantidade. */
export async function construirAtivosQuantidadeSintetico(quantidade: string | number, formato: 'html' | 'ooxml'): Promise<Uint8Array> {
  const linha = ['POSICAO DECIMAL TESTE', quantidade, 'R$ 20,00', 'R$ 20,00', '', '', '', '-R$ 120,00', 'R$ 30,00', '-R$ 150,00', '-R$ 29,99', '-25,55 %', 'Renda Fixa']
  if (formato === 'html') {
    return new TextEncoder().encode(`<html xmlns:x="urn:schemas-microsoft-com:office:excel"><table><thead><tr>${COLUNAS_ATIVOS.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody><tr>${linha.map((c) => `<td>${c}</td>`).join('')}</tr></tbody></table></html>`)
  }
  const workbook = new ExcelJS.Workbook()
  const aba = workbook.addWorksheet('Table')
  aba.addRow([...COLUNAS_ATIVOS])
  aba.addRow(linha)
  return new Uint8Array(await workbook.xlsx.writeBuffer())
}
