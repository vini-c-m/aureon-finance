import type { Worksheet } from 'exceljs'
import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type {
  RegistroExtraidoPosicaoBtgAcoes,
  RegistroExtraidoSumarioBtg,
  ResultadoExtracaoPosicaoBtgAcoes
} from '../../domain/registro-extraido.js'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import {
  BANNER_POSICAO_ACOES,
  BLOCOS_POSICAO_RENDA_VARIAVEL_ADICIONAIS,
  CABECALHO_POSICAO_ACOES,
  CampoInesperadoBtgError,
  CapacidadeNaoEncontradaError,
  SHEET_CAPA,
  SHEET_RENDA_VARIAVEL,
  SHEET_SUMARIO,
  extrairDataBaseDaCapaBtg,
  localizarBloco,
  normalizarTexto
} from './estrutura.js'

function valorNumerico(valor: unknown): number {
  if (typeof valor === 'number') return valor
  throw new CampoInesperadoBtgError('valor numérico em formato inesperado no bloco de posição')
}

function ehAusenciaDeclarada(valor: unknown): boolean {
  return typeof valor === 'string' && valor.trim() === '-'
}

/**
 * Sumário do documento (aba "Sumario"): linhas de mercado + "Total" na coluna "Saldo Bruto R$ dd/mm/aa" mais recente. É o total que o PRÓPRIO documento
 * declara — base da cobertura (o que o Aureon leu × o que o documento diz ter). Estrutura não reconhecida → `null` (cobertura não declarada, nunca inferida).
 */
export function extrairSumarioBtg(worksheet: Worksheet, documentoFisicoId: string): RegistroExtraidoSumarioBtg | null {
  let linhaCab = -1
  for (let l = 1; l <= Math.min(worksheet.rowCount, 20); l++) {
    if (normalizarTexto(valorCelula(worksheet.getRow(l).getCell(2).value)) === 'Mercados') {
      linhaCab = l
      break
    }
  }
  if (linhaCab < 0) return null
  const cab = worksheet.getRow(linhaCab)
  let colSaldo = -1
  let dataFim = ''
  for (let c = 3; c <= cab.cellCount; c++) {
    const m = /^Saldo Bruto R\$ (\d{2})\/(\d{2})\/(\d{2})$/.exec(normalizarTexto(valorCelula(cab.getCell(c).value)))
    if (m) {
      colSaldo = c
      dataFim = `20${m[3]}-${m[2]}-${m[1]}`
    }
  }
  if (colSaldo < 0) return null
  const mercados: { mercado: string; saldoBruto: number }[] = []
  for (let l = linhaCab + 1; l <= worksheet.rowCount; l++) {
    const nome = normalizarTexto(valorCelula(worksheet.getRow(l).getCell(2).value))
    if (nome === '') break
    const valor = valorCelula(worksheet.getRow(l).getCell(colSaldo).value)
    if (typeof valor !== 'number') return null
    if (nome === 'Total') return { documentoFisicoId, dataFim, mercados, totalBruto: valor }
    mercados.push({ mercado: nome, saldoBruto: valor })
  }
  return null
}

/**
 * Extrai a capacidade `posicao` da aba "Renda Variavel": "Posição > Ações" (obrigatório, como sempre) e os blocos de mesmo esquema de colunas —
 * BDR, ETF e Fundos Listados (esse com a coluna extra "Tipo") — cada um reconhecido por banner + cabeçalho exatos. Opções, Aluguel e Garantias NÃO são
 * lidos aqui (esquemas e semântica próprios) — ficam declarados como cobertura pendente via Sumário. Não infere titular, propriedade, classificação,
 * equivalência de ativo ou preço ausente — "-" no documento vira `null`.
 */
export async function extrairPosicaoAcoesBtg(bytes: Uint8Array): Promise<ResultadoExtracaoPosicaoBtgAcoes> {
  const workbook = await carregarWorkbook(bytes)
  const worksheet = workbook.getWorksheet(SHEET_RENDA_VARIAVEL)
  if (!worksheet) {
    throw new CapacidadeNaoEncontradaError(`aba "${SHEET_RENDA_VARIAVEL}" ausente`)
  }

  const bloco = localizarBloco(worksheet, BANNER_POSICAO_ACOES, CABECALHO_POSICAO_ACOES, 2, 3)
  if (!bloco) {
    throw new CapacidadeNaoEncontradaError(`bloco "${BANNER_POSICAO_ACOES}" não encontrado`)
  }

  const documentoFisicoId = identificarDocumentoFisico(bytes).id
  const dataReferencia = extrairDataBaseDaCapaBtg(workbook.getWorksheet(SHEET_CAPA))
  const registros: RegistroExtraidoPosicaoBtgAcoes[] = []

  for (let linha = bloco.linhaInicioDados; linha <= worksheet.rowCount; linha++) {
    const row = worksheet.getRow(linha)
    const codigo = normalizarTexto(valorCelula(row.getCell(2).value))

    if (codigo === '') continue // linha em branco entre blocos — não observada no exemplar real, defensivo
    if (codigo.toLowerCase().startsWith('total')) break // fim do bloco ("Total em Ações R$")

    const precoMedioBruto = valorCelula(row.getCell(6).value)

    registros.push({
      documentoFisicoId,
      provenancia: { aba: SHEET_RENDA_VARIAVEL, linha },
      classeAtivo: 'Ações',
      dataReferencia,
      codigoAtivo: codigo,
      nomeAtivo: normalizarTexto(valorCelula(row.getCell(3).value)),
      quantidade: valorNumerico(valorCelula(row.getCell(4).value)),
      precoFechamento: valorNumerico(valorCelula(row.getCell(5).value)),
      precoMedio: ehAusenciaDeclarada(precoMedioBruto) ? null : valorNumerico(precoMedioBruto),
      saldoBruto: valorNumerico(valorCelula(row.getCell(7).value))
    })
  }

  for (const adicional of BLOCOS_POSICAO_RENDA_VARIAVEL_ADICIONAIS) {
    const b = localizarBloco(worksheet, adicional.banner, adicional.cabecalho, 2, 3)
    if (!b) continue // classe ausente neste documento — ausência de bloco, nunca erro
    const off = adicional.cabecalho.length === 7 ? 1 : 0 // Fundos Listados tem a coluna "Tipo" entre Ativo e Qtde.
    for (let linha = b.linhaInicioDados; linha <= worksheet.rowCount; linha++) {
      const row = worksheet.getRow(linha)
      const codigo = normalizarTexto(valorCelula(row.getCell(2).value))
      if (codigo === '') continue
      if (codigo.toLowerCase().startsWith('total')) break
      const precoMedioBruto = valorCelula(row.getCell(6 + off).value)
      registros.push({
        documentoFisicoId,
        provenancia: { aba: SHEET_RENDA_VARIAVEL, linha },
        classeAtivo: adicional.classe,
        dataReferencia,
        codigoAtivo: codigo,
        nomeAtivo: normalizarTexto(valorCelula(row.getCell(3).value)),
        quantidade: valorNumerico(valorCelula(row.getCell(4 + off).value)),
        precoFechamento: valorNumerico(valorCelula(row.getCell(5 + off).value)),
        precoMedio: ehAusenciaDeclarada(precoMedioBruto) ? null : valorNumerico(precoMedioBruto),
        saldoBruto: valorNumerico(valorCelula(row.getCell(7 + off).value))
      })
    }
  }

  const abaSumario = workbook.getWorksheet(SHEET_SUMARIO)
  const sumario = abaSumario ? extrairSumarioBtg(abaSumario, documentoFisicoId) : null
  return { documentoFisicoId, registros, sumario }
}
