import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type {
  LinhaNaoTransacional,
  RegistroExtraidoContaCorrenteBancoA,
  ResultadoExtracaoContaCorrenteBancoA
} from '../../domain/registro-extraido.js'
import { detectarFormatoBancoA } from './detectar.js'
import { ABA_ESPERADA, ehLinhaNaoTransacional, normalizarTexto } from './estrutura.js'
import { carregarWorkbook } from '../shared/workbook.js'
import { normalizarDataBr } from '../shared/data-br.js'

/** Lançado quando o arquivo não corresponde ao formato Banco A — nunca contém PII/valor. */
export class FormatoNaoReconhecidoError extends Error {}

/** Lançado quando a estrutura geral confere mas um campo individual diverge do padrão observado — defensivo, nunca deveria ocorrer no exemplar real conhecido. */
export class CampoInesperadoError extends Error {}

function normalizarData(valorBruto: string): string {
  const iso = normalizarDataBr(valorBruto)
  if (iso === null) {
    throw new CampoInesperadoError('data em formato inesperado')
  }
  return iso
}

function normalizarValor(valorBruto: string): number {
  const limpo = valorBruto.replace(/\./g, '').replace(',', '.')
  const numero = Number(limpo)
  if (!Number.isFinite(numero)) {
    throw new CampoInesperadoError('valor monetário em formato inesperado')
  }
  return numero
}

function normalizarDirecao(valorBruto: string): 'Entrada' | 'Saida' | null {
  if (valorBruto === 'Entrada') return 'Entrada'
  if (valorBruto === 'Saída' || valorBruto === 'Saida') return 'Saida'
  return null
}

/**
 * Extrai RegistroExtraido do formato Banco A. Exige detecção positiva antes
 * de interpretar qualquer linha — nunca extrai "melhor esforço" de um
 * arquivo estruturalmente não reconhecido.
 */
export async function extrairRegistrosBancoA(
  bytes: Uint8Array
): Promise<ResultadoExtracaoContaCorrenteBancoA> {
  const deteccao = await detectarFormatoBancoA(bytes)
  if (!deteccao.reconhecido) {
    throw new FormatoNaoReconhecidoError(deteccao.motivo)
  }

  const workbook = await carregarWorkbook(bytes)
  const worksheet = workbook.getWorksheet(ABA_ESPERADA)
  if (!worksheet) {
    throw new FormatoNaoReconhecidoError(`aba "${ABA_ESPERADA}" ausente`)
  }

  const documentoFisicoId = identificarDocumentoFisico(bytes).id
  const registros: RegistroExtraidoContaCorrenteBancoA[] = []
  const linhasNaoTransacionais: LinhaNaoTransacional[] = []

  const totalLinhas = worksheet.rowCount
  for (let numeroLinha = 2; numeroLinha <= totalLinhas; numeroLinha++) {
    const row = worksheet.getRow(numeroLinha)
    const dataBruta = normalizarTexto(row.getCell(1).value)
    const lancamento = normalizarTexto(row.getCell(2).value)
    const detalhes = normalizarTexto(row.getCell(3).value)
    const numeroDocumento = normalizarTexto(row.getCell(4).value)
    const valorBruto = normalizarTexto(row.getCell(5).value)
    const tipoLancamento = normalizarTexto(row.getCell(6).value)

    // Linha estruturalmente vazia (não observada no exemplar real, mas não deve virar registro fantasma).
    if (dataBruta === '' && lancamento === '') continue

    const provenancia = { aba: ABA_ESPERADA, linha: numeroLinha }

    if (ehLinhaNaoTransacional(lancamento)) {
      linhasNaoTransacionais.push({
        provenancia,
        motivo: 'lançamento corresponde a marcador de saldo, não a movimentação'
      })
      continue
    }

    registros.push({
      documentoFisicoId,
      provenancia,
      dataLancamento: normalizarData(dataBruta),
      descricaoLancamento: lancamento,
      detalheLancamento: detalhes === '' ? null : detalhes,
      identificadorDocumentoBanco: numeroDocumento === '' ? null : numeroDocumento,
      valorNormalizado: normalizarValor(valorBruto),
      direcaoDeclarada: normalizarDirecao(tipoLancamento)
    })
  }

  return { documentoFisicoId, registros, linhasNaoTransacionais }
}
