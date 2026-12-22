import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type { RegistroExtraidoPosicaoBtgFundos, ResultadoExtracaoPosicaoBtgFundos } from '../../domain/registro-extraido.js'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import {
  CampoInesperadoBtgError,
  CapacidadeNaoEncontradaError,
  SHEET_FUNDOS,
  ehAusenciaDeclarada,
  localizarBlocoPosicaoFundos,
  normalizarDataBtg,
  normalizarTexto
} from './estrutura.js'

function valorNumerico(valor: unknown): number {
  if (typeof valor === 'number') return valor
  throw new CampoInesperadoBtgError('valor numérico em formato inesperado no bloco de posição de Fundos')
}

function valorNumericoOuAusente(valor: unknown): number | null {
  if (ehAusenciaDeclarada(valor)) return null
  return valorNumerico(valor)
}

/**
 * Extrai a capacidade `posicao-fundos` (Fase 3, escopo aprovado: só o
 * bloco "Posição > Portfólio de fundos" da aba "Fundos"). Estrutura em
 * PARES de linha por fundo (nome na coluna 2 de uma linha; dados na coluna
 * 2-10 da linha seguinte) — confirmada idêntica nos seis exemplares reais
 * (Fev/Mar/Abr-2026, titulares A e B). Varre linha a linha (nunca salto
 * fixo de 2) para tolerar a linha em branco observada antes de "Total em
 * fundos", sem tratar essa lacuna como fim do bloco.
 */
export async function extrairPosicaoFundosBtg(bytes: Uint8Array): Promise<ResultadoExtracaoPosicaoBtgFundos> {
  const workbook = await carregarWorkbook(bytes)
  const worksheet = workbook.getWorksheet(SHEET_FUNDOS)
  if (!worksheet) {
    throw new CapacidadeNaoEncontradaError(`aba "${SHEET_FUNDOS}" ausente`)
  }

  const bloco = localizarBlocoPosicaoFundos(worksheet, 3)
  if (!bloco) {
    throw new CapacidadeNaoEncontradaError('bloco "Posição > Portfólio de fundos" não encontrado')
  }

  const documentoFisicoId = identificarDocumentoFisico(bytes).id
  const registros: RegistroExtraidoPosicaoBtgFundos[] = []

  let nomeAtivoPendente: { nome: string; linha: number } | null = null

  for (let linha = bloco.linhaInicioDados; linha <= worksheet.rowCount; linha++) {
    const row = worksheet.getRow(linha)

    if (nomeAtivoPendente === null) {
      const nome = normalizarTexto(valorCelula(row.getCell(2).value))
      if (nome === '') continue // linha em branco entre pares/antes do total — defensivo
      if (nome.toLowerCase().startsWith('total')) break // fim do bloco ("Total em fundos")
      nomeAtivoPendente = { nome, linha }
      continue
    }

    registros.push({
      documentoFisicoId,
      provenancia: { aba: SHEET_FUNDOS, linha: nomeAtivoPendente.linha },
      nomeAtivo: nomeAtivoPendente.nome,
      dataReferencia: normalizarDataBtg(valorCelula(row.getCell(2).value)),
      saldoLiquidoAnterior: valorNumericoOuAusente(valorCelula(row.getCell(3).value)),
      quantidadeCotas: valorNumerico(valorCelula(row.getCell(4).value)),
      cotacaoAtual: valorNumerico(valorCelula(row.getCell(5).value)),
      saldoBruto: valorNumerico(valorCelula(row.getCell(6).value)),
      provisaoIr: valorNumericoOuAusente(valorCelula(row.getCell(7).value)),
      provisaoIof: valorNumericoOuAusente(valorCelula(row.getCell(8).value)),
      saldoLiquido: valorNumerico(valorCelula(row.getCell(9).value)),
      variacaoNominal: valorNumerico(valorCelula(row.getCell(10).value))
    })
    nomeAtivoPendente = null
  }

  return { documentoFisicoId, registros }
}
