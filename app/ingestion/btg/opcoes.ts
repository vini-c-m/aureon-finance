import type ExcelJS from 'exceljs'
import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type { RegistroExtraidoPosicaoBtgOpcoes, ResultadoExtracaoPosicaoBtgOpcoes } from '../../domain/registro-extraido.js'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import { CampoInesperadoBtgError, CapacidadeNaoEncontradaError, SHEET_RENDA_VARIAVEL, ehAusenciaDeclarada, normalizarDataBtg, normalizarTexto } from './estrutura.js'

/** Banner do bloco de opções na aba "Renda Variavel" (o Sumário o chama de "Derivativos"). */
export const BANNER_POSICAO_OPCOES = 'Posição > Opções'
const COLUNAS_OBRIGATORIAS = ['Código', 'Ativo Ref.', 'Qtde.', 'Preço Exercício R$', 'Data Exercício R$', 'Tipo', 'Posição', 'Prêmio Mercado R$', 'Valor de Mercado R$'] as const
const PREFIXO_TOTAL = 'total'

interface BlocoOpcoes {
  linhaCabecalho: number
  colunas: Map<string, number>
}

/** Localiza o bloco pelo banner exato em B e confere TODAS as colunas obrigatórias por rótulo no cabeçalho logo abaixo; nunca lança (ausência = sem capacidade). */
export function localizarBlocoOpcoes(ws: ExcelJS.Worksheet): BlocoOpcoes | null {
  for (let linha = 1; linha <= ws.rowCount; linha++) {
    if (normalizarTexto(valorCelula(ws.getRow(linha).getCell(2).value)) !== BANNER_POSICAO_OPCOES) continue
    const cab = ws.getRow(linha + 1)
    const colunas = new Map<string, number>()
    for (let c = 2; c <= 14; c++) {
      const t = normalizarTexto(valorCelula(cab.getCell(c).value))
      if (t !== '') colunas.set(t, c)
    }
    if (COLUNAS_OBRIGATORIAS.every((r) => colunas.has(r))) return { linhaCabecalho: linha + 1, colunas }
  }
  return null
}

export function temPosicaoOpcoes(workbook: ExcelJS.Workbook): boolean {
  const ws = workbook.getWorksheet(SHEET_RENDA_VARIAVEL)
  return ws !== undefined && localizarBlocoOpcoes(ws) !== null
}

function numero(valor: unknown): number {
  if (typeof valor === 'number') return valor
  throw new CampoInesperadoBtgError('valor numérico em formato inesperado no bloco de posição de Opções')
}

/**
 * Extrai a capacidade `posicao-opcoes`: bloco "Posição > Opções" da aba "Renda Variavel" — as opções (CALL/PUT) que o Sumário chama de "Derivativos". Um registro por
 * série, com o tipo e a posição (vendida/comprada) como o documento traz; `valorMercado` carrega o SINAL do documento (opção vendida = negativo) e é o que fecha com o
 * Sumário. Só registro extraído: não é posição do patrimônio informado, não classifica nada e não presume equivalência com nenhuma outra fonte. Colunas por rótulo.
 */
export async function extrairPosicaoOpcoesBtg(bytes: Uint8Array): Promise<ResultadoExtracaoPosicaoBtgOpcoes> {
  const workbook = await carregarWorkbook(bytes)
  const ws = workbook.getWorksheet(SHEET_RENDA_VARIAVEL)
  const bloco = ws ? localizarBlocoOpcoes(ws) : null
  if (!ws || !bloco) throw new CapacidadeNaoEncontradaError('bloco "Posição > Opções" não encontrado')

  const documentoFisicoId = identificarDocumentoFisico(bytes).id
  const col = (nome: string): number => bloco.colunas.get(nome)!
  const registros: RegistroExtraidoPosicaoBtgOpcoes[] = []
  for (let linha = bloco.linhaCabecalho + 1; linha <= ws.rowCount; linha++) {
    const row = ws.getRow(linha)
    const codigo = normalizarTexto(valorCelula(row.getCell(col('Código')).value))
    if (codigo === '' || codigo.toLowerCase().startsWith(PREFIXO_TOTAL)) break
    const premioSerie = bloco.colunas.get('Preço de Prêmio R$')
    const precoPremio = premioSerie === undefined ? null : valorCelula(row.getCell(premioSerie).value)
    registros.push({
      documentoFisicoId,
      provenancia: { aba: SHEET_RENDA_VARIAVEL, linha },
      codigo,
      ativoReferencia: normalizarTexto(valorCelula(row.getCell(col('Ativo Ref.')).value)),
      quantidade: numero(valorCelula(row.getCell(col('Qtde.')).value)),
      precoExercicio: numero(valorCelula(row.getCell(col('Preço Exercício R$')).value)),
      dataExercicio: normalizarDataBtg(valorCelula(row.getCell(col('Data Exercício R$')).value)),
      tipo: normalizarTexto(valorCelula(row.getCell(col('Tipo')).value)),
      posicao: normalizarTexto(valorCelula(row.getCell(col('Posição')).value)),
      premioMercado: numero(valorCelula(row.getCell(col('Prêmio Mercado R$')).value)),
      valorMercado: numero(valorCelula(row.getCell(col('Valor de Mercado R$')).value)),
      precoPremio: precoPremio === null || ehAusenciaDeclarada(precoPremio) ? null : numero(precoPremio)
    })
  }
  return { documentoFisicoId, registros }
}
