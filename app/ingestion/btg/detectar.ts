import type { CapacidadeDocumental } from '../../domain/capacidade.js'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import {
  BANNER_MOVIMENTACOES_CONTA_CORRENTE,
  BANNER_POSICAO_ACOES,
  BANNER_VALORES_TRANSITO_RENDA_VARIAVEL,
  CABECALHO_MOVIMENTACOES_CONTA_CORRENTE,
  CABECALHO_POSICAO_ACOES,
  CABECALHO_VALORES_TRANSITO,
  SHEET_CONTA_CORRENTE,
  SHEET_FUNDOS,
  SHEET_RENDA_FIXA,
  SHEET_RENDA_VARIAVEL,
  SHEET_VALORES_EM_TRANSITO,
  TITULO_SHEET_CONTA_CORRENTE,
  TITULO_SHEET_FUNDOS,
  TITULO_SHEET_RENDA_FIXA,
  TITULO_SHEET_RENDA_VARIAVEL,
  localizarBloco,
  localizarBlocoPosicaoFundos,
  localizarBlocosPosicaoRendaFixa,
  normalizarTexto
} from './estrutura.js'
import { localizarBlocoRentabilidadeFundos } from './retorno-fundos.js'
import { temPosicaoPrevidencia } from './previdencia.js'
import { temPosicaoOpcoes } from './opcoes.js'
import { temConferenciaSumario } from './conferencia-sumario.js'

export type ResultadoDeteccaoBtg =
  | { reconhecido: true; capacidades: CapacidadeDocumental[] }
  | { reconhecido: false; motivo: string }

/**
 * Detecção estrutural do formato BTG. Reconhecimento do formato (aba
 * "Renda Variavel" com título de conteúdo comprovado) é independente da
 * detecção de cada capacidade — um documento pode ser BTG reconhecido e
 * ainda assim não ter uma das duas capacidades estruturalmente presente.
 */
export async function detectarFormatoBtg(bytes: Uint8Array): Promise<ResultadoDeteccaoBtg> {
  let workbook: Awaited<ReturnType<typeof carregarWorkbook>>
  try {
    workbook = await carregarWorkbook(bytes)
  } catch {
    return { reconhecido: false, motivo: 'não é uma planilha OOXML válida (ou está protegida/corrompida)' }
  }

  const rendaVariavel = workbook.getWorksheet(SHEET_RENDA_VARIAVEL)
  if (!rendaVariavel) {
    return { reconhecido: false, motivo: `aba "${SHEET_RENDA_VARIAVEL}" não encontrada` }
  }

  const titulo = normalizarTexto(valorCelula(rendaVariavel.getRow(2).getCell(2).value))
  if (titulo !== TITULO_SHEET_RENDA_VARIAVEL) {
    return { reconhecido: false, motivo: `aba "${SHEET_RENDA_VARIAVEL}" não tem o título de conteúdo esperado` }
  }

  const capacidades: CapacidadeDocumental[] = []

  if (localizarBloco(rendaVariavel, BANNER_POSICAO_ACOES, CABECALHO_POSICAO_ACOES, 2, 3)) {
    capacidades.push('posicao')
  }

  const valoresTransito = workbook.getWorksheet(SHEET_VALORES_EM_TRANSITO)
  if (valoresTransito && localizarBloco(valoresTransito, BANNER_VALORES_TRANSITO_RENDA_VARIAVEL, CABECALHO_VALORES_TRANSITO, 2, 4)) {
    capacidades.push('receita')
  }

  const rendaFixa = workbook.getWorksheet(SHEET_RENDA_FIXA)
  if (
    rendaFixa &&
    normalizarTexto(valorCelula(rendaFixa.getRow(2).getCell(2).value)) === TITULO_SHEET_RENDA_FIXA &&
    localizarBlocosPosicaoRendaFixa(rendaFixa, 3).length > 0
  ) {
    capacidades.push('posicao-renda-fixa')
  }

  const fundos = workbook.getWorksheet(SHEET_FUNDOS)
  if (
    fundos &&
    normalizarTexto(valorCelula(fundos.getRow(2).getCell(2).value)) === TITULO_SHEET_FUNDOS &&
    localizarBlocoPosicaoFundos(fundos, 3)
  ) {
    capacidades.push('posicao-fundos')
  }
  if (
    fundos &&
    normalizarTexto(valorCelula(fundos.getRow(2).getCell(2).value)) === TITULO_SHEET_FUNDOS &&
    localizarBlocoRentabilidadeFundos(fundos)
  ) {
    capacidades.push('retorno-fundos')
  }

  if (temPosicaoPrevidencia(workbook)) capacidades.push('posicao-previdencia')
  if (temPosicaoOpcoes(workbook)) capacidades.push('posicao-opcoes')
  if (temConferenciaSumario(workbook)) capacidades.push('conferencia-sumario')

  const contaCorrente = workbook.getWorksheet(SHEET_CONTA_CORRENTE)
  if (
    contaCorrente &&
    normalizarTexto(valorCelula(contaCorrente.getRow(2).getCell(2).value)) === TITULO_SHEET_CONTA_CORRENTE &&
    localizarBloco(contaCorrente, BANNER_MOVIMENTACOES_CONTA_CORRENTE, CABECALHO_MOVIMENTACOES_CONTA_CORRENTE, 2, 4)
  ) {
    capacidades.push('renda-recebida')
    capacidades.push('fluxos-conta')
  }

  if (capacidades.length === 0) {
    return {
      reconhecido: false,
      motivo: 'aba "Renda Variavel" reconhecida, mas nenhuma capacidade suportada nesta fatia foi encontrada estruturalmente'
    }
  }

  return { reconhecido: true, capacidades }
}
