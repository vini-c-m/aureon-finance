import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type {
  RegistroExtraidoPosicaoBtgRendaFixa,
  ResultadoExtracaoPosicaoBtgRendaFixa
} from '../../domain/registro-extraido.js'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import {
  CampoInesperadoBtgError,
  CapacidadeNaoEncontradaError,
  SHEET_RENDA_FIXA,
  ehAusenciaDeclarada,
  localizarBlocosPosicaoRendaFixa,
  normalizarDataBtg,
  normalizarDataBtgOuAusente,
  normalizarTexto,
  SHEET_CAPA,
  extrairDataBaseDaCapaBtg
} from './estrutura.js'

function valorNumerico(valor: unknown): number {
  if (typeof valor === 'number') return valor
  throw new CampoInesperadoBtgError('valor numérico em formato inesperado no bloco de posição de Renda Fixa')
}

function valorNumericoOuAusente(valor: unknown): number | null {
  if (ehAusenciaDeclarada(valor)) return null
  return valorNumerico(valor)
}

/**
 * Extrai a capacidade `posicao-renda-fixa` (Fase 3, escopo aprovado: todos
 * os blocos "Posição > {Classe}" da aba "Renda Fixa" — nunca "Posições
 * Detalhadas" nem "Posição Consolidada Por Emissor", que são blocos
 * estruturalmente diferentes do mesmo documento). Não infere classe do
 * ativo por nome/código — usa exclusivamente o texto do banner de cada
 * bloco, evidência literal do próprio documento.
 */
export async function extrairPosicaoRendaFixaBtg(bytes: Uint8Array): Promise<ResultadoExtracaoPosicaoBtgRendaFixa> {
  const workbook = await carregarWorkbook(bytes)
  const worksheet = workbook.getWorksheet(SHEET_RENDA_FIXA)
  if (!worksheet) {
    throw new CapacidadeNaoEncontradaError(`aba "${SHEET_RENDA_FIXA}" ausente`)
  }

  const blocos = localizarBlocosPosicaoRendaFixa(worksheet, 3)
  if (blocos.length === 0) {
    throw new CapacidadeNaoEncontradaError('nenhum bloco "Posição > {Classe}" encontrado na aba Renda Fixa')
  }

  const documentoFisicoId = identificarDocumentoFisico(bytes).id
  const dataReferencia = extrairDataBaseDaCapaBtg(workbook.getWorksheet(SHEET_CAPA))
  const registros: RegistroExtraidoPosicaoBtgRendaFixa[] = []

  for (const bloco of blocos) {
    for (let linha = bloco.linhaInicioDados; linha <= worksheet.rowCount; linha++) {
      const row = worksheet.getRow(linha)
      const emissor = normalizarTexto(valorCelula(row.getCell(2).value))

      if (emissor === '') continue // linha em branco entre blocos — defensivo
      if (emissor.toLowerCase().startsWith('total')) break // fim do bloco ("Total")

      registros.push({
        documentoFisicoId,
        provenancia: { aba: SHEET_RENDA_FIXA, linha },
        classeAtivo: bloco.classeAtivo,
        dataReferencia,
        nomeAtivo: emissor,
        codigoAtivo: normalizarTexto(valorCelula(row.getCell(3).value)),
        dataEmissao: normalizarDataBtg(valorCelula(row.getCell(4).value)),
        dataVencimento: normalizarDataBtg(valorCelula(row.getCell(5).value)),
        liquidez: normalizarTexto(valorCelula(row.getCell(6).value)),
        diasCarenciaLiquidez: valorNumericoOuAusente(valorCelula(row.getCell(7).value)),
        dataInicialLiquidez: normalizarDataBtgOuAusente(valorCelula(row.getCell(8).value)),
        taxa: normalizarTexto(valorCelula(row.getCell(9).value)),
        quantidade: valorNumerico(valorCelula(row.getCell(10).value)),
        preco: valorNumerico(valorCelula(row.getCell(11).value)),
        saldoBruto: valorNumerico(valorCelula(row.getCell(12).value))
      })
    }
  }

  return { documentoFisicoId, registros }
}
