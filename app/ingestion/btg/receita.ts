import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type {
  RegistroExtraidoReceitaBtgTransito,
  ResultadoExtracaoReceitaBtgTransito,
  TipoProventoBtg
} from '../../domain/registro-extraido.js'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import {
  BANNER_VALORES_TRANSITO_RENDA_VARIAVEL,
  CABECALHO_VALORES_TRANSITO,
  CampoInesperadoBtgError,
  CapacidadeNaoEncontradaError,
  PREFIXOS_PROVENTO,
  SHEET_VALORES_EM_TRANSITO,
  localizarBloco,
  normalizarTexto
} from './estrutura.js'

function valorNumerico(valor: unknown): number {
  if (typeof valor === 'number') return valor
  throw new CampoInesperadoBtgError('valor numérico em formato inesperado no bloco de receita')
}

function classificarProvento(descricao: string): TipoProventoBtg | null {
  for (const { prefixo, tipo } of PREFIXOS_PROVENTO) {
    if (descricao.startsWith(prefixo)) return tipo
  }
  return null
}

/** `null` quando o documento traz "N/D" (ausência declarada) — nunca inventa uma data. */
function normalizarDataLiquidacao(valor: unknown): string | null {
  if (valor instanceof Date) {
    const ano = valor.getUTCFullYear()
    const mes = String(valor.getUTCMonth() + 1).padStart(2, '0')
    const dia = String(valor.getUTCDate()).padStart(2, '0')
    return `${ano}-${mes}-${dia}`
  }
  if (typeof valor === 'string' && valor.trim().toUpperCase() === 'N/D') return null
  throw new CampoInesperadoBtgError('data de liquidação em formato inesperado no bloco de receita')
}

/**
 * Extrai a capacidade `receita` (escopo F1-C: só "Valores em Trânsito >
 * Renda Variavel", restrito a linhas com evidência de provento). Linhas de
 * COMPRA/VENDA/Corretagem/Taxa de Empréstimo presentes na mesma tabela são
 * ignoradas — não são proventos, pertencem a outra capacidade/domínio.
 */
export async function extrairReceitaTransitoBtg(bytes: Uint8Array): Promise<ResultadoExtracaoReceitaBtgTransito> {
  const workbook = await carregarWorkbook(bytes)
  const worksheet = workbook.getWorksheet(SHEET_VALORES_EM_TRANSITO)
  if (!worksheet) {
    throw new CapacidadeNaoEncontradaError(`aba "${SHEET_VALORES_EM_TRANSITO}" ausente`)
  }

  const bloco = localizarBloco(worksheet, BANNER_VALORES_TRANSITO_RENDA_VARIAVEL, CABECALHO_VALORES_TRANSITO, 2, 4)
  if (!bloco) {
    throw new CapacidadeNaoEncontradaError(`bloco "${BANNER_VALORES_TRANSITO_RENDA_VARIAVEL}" não encontrado`)
  }

  const documentoFisicoId = identificarDocumentoFisico(bytes).id
  const registros: RegistroExtraidoReceitaBtgTransito[] = []

  for (let linha = bloco.linhaInicioDados; linha <= worksheet.rowCount; linha++) {
    const row = worksheet.getRow(linha)
    const dataBruta = valorCelula(row.getCell(2).value)
    const descricao = normalizarTexto(valorCelula(row.getCell(3).value))

    if (dataBruta === null && descricao === '') continue // linha em branco — defensivo

    if (typeof dataBruta === 'string' && dataBruta.trim().toLowerCase() === 'total') break // fim do bloco

    const tipoProvento = classificarProvento(descricao)
    if (tipoProvento === null) continue // COMPRA/VENDA/Corretagem/Taxa — fora do escopo desta capacidade

    registros.push({
      documentoFisicoId,
      provenancia: { aba: SHEET_VALORES_EM_TRANSITO, linha },
      descricao,
      tipoProvento,
      dataLiquidacao: normalizarDataLiquidacao(dataBruta),
      valor: valorNumerico(valorCelula(row.getCell(4).value))
    })
  }

  return { documentoFisicoId, registros }
}
