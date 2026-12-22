import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type { BlocoPosicaoXpIgnorado, RegistroExtraidoPosicaoXp, ResultadoExtracaoPosicaoXp } from '../../domain/registro-extraido.js'
import { normalizarDataBr } from '../shared/data-br.js'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import {
  CABECALHO_BLOCO_FUNDO,
  CABECALHO_BLOCO_TESOURO,
  CampoInesperadoXpError,
  FormatoNaoReconhecidoXpError,
  PADRAO_CABECALHO_XP,
  PADRAO_CLASSE_ATIVO,
  SHEET_XP_POSICAO,
  SUFIXO_SAUDACAO,
  normalizarTexto,
  paraNumeroMoeda,
  paraNumeroPercentual
} from './estrutura.js'

/**
 * Extrai posições de fundos da aba "Sua carteira" (XP — Posição Detalhada
 * Histórica). Escopo real: só o bloco de classe efetivamente presente nos
 * dois exemplares ("Alternativos") — a estrutura de loop é genérica
 * (qualquer bloco "{percentual}% | {Classe}" seguido de linhas de ativo),
 * mas nenhuma classe além da observada é assumida ou inventada.
 */
export async function extrairPosicaoXp(bytes: Uint8Array): Promise<ResultadoExtracaoPosicaoXp> {
  const workbook = await carregarWorkbook(bytes)
  const worksheet = workbook.getWorksheet(SHEET_XP_POSICAO)
  if (!worksheet) throw new FormatoNaoReconhecidoXpError(`aba "${SHEET_XP_POSICAO}" ausente`)

  const documentoFisicoId = identificarDocumentoFisico(bytes).id

  let numeroConta: string | null = null
  let dataPosicaoBr: string | null = null
  const linha1 = worksheet.getRow(1)
  for (let c = 1; c <= linha1.cellCount; c++) {
    const match = PADRAO_CABECALHO_XP.exec(normalizarTexto(valorCelula(linha1.getCell(c).value)))
    if (match) {
      numeroConta = match[1]!
      dataPosicaoBr = match[2]!
      break
    }
  }
  if (!numeroConta || !dataPosicaoBr) {
    throw new FormatoNaoReconhecidoXpError('cabeçalho de conta/data da posição não encontrado na linha 1')
  }
  const dataPosicao = normalizarDataBr(dataPosicaoBr)
  if (!dataPosicao) throw new CampoInesperadoXpError('data da posição em formato inesperado')

  const saudacao = normalizarTexto(valorCelula(worksheet.getRow(3).getCell(1).value))
  if (!saudacao.endsWith(SUFIXO_SAUDACAO)) {
    throw new FormatoNaoReconhecidoXpError('saudação de titular não encontrada na linha 3')
  }
  const titularObservado = saudacao.slice(0, saudacao.length - SUFIXO_SAUDACAO.length).trim()

  const registros: RegistroExtraidoPosicaoXp[] = []
  const blocosIgnorados: BlocoPosicaoXpIgnorado[] = []
  let classeAtual: string | null = null
  // Só true quando o cabeçalho de colunas (B-G) da linha do banner de classe bate exatamente com
  // o layout de Fundos de Investimentos — nunca assumido, sempre reavaliado por bloco.
  let blocoReconhecido = false
  let layoutBloco: 'fundo' | 'tesouro' | null = null

  for (let linha = 6; linha <= worksheet.rowCount; linha++) {
    const row = worksheet.getRow(linha)
    const colA = normalizarTexto(valorCelula(row.getCell(1).value))

    if (colA === '') {
      classeAtual = null
      blocoReconhecido = false
      layoutBloco = null
      continue
    }
    const matchClasse = PADRAO_CLASSE_ATIVO.exec(colA)
    if (matchClasse) {
      classeAtual = matchClasse[1]!.trim()
      const cabecalhoObservado = [2, 3, 4, 5, 6, 7].map((c) => normalizarTexto(valorCelula(row.getCell(c).value)))
      const ehFundo = cabecalhoObservado.every((valor, i) => valor === CABECALHO_BLOCO_FUNDO[i])
      const ehTesouro = cabecalhoObservado.every((valor, i) => valor === CABECALHO_BLOCO_TESOURO[i])
      layoutBloco = ehFundo ? 'fundo' : ehTesouro ? 'tesouro' : null
      blocoReconhecido = layoutBloco !== null
      if (!blocoReconhecido) {
        blocosIgnorados.push({
          provenancia: { aba: SHEET_XP_POSICAO, linha },
          classeAtivo: classeAtual,
          motivo: `cabeçalho de colunas do bloco não corresponde a um layout conhecido (Fundos de Investimentos ou Tesouro Direto) (observado: "${cabecalhoObservado.join(' | ')}")`
        })
      }
      continue
    }
    if (classeAtual === null || !blocoReconhecido) continue // fora de bloco reconhecido — nunca assume o schema de Fundos

    const colB = normalizarTexto(valorCelula(row.getCell(2).value))
    if (!colB.startsWith('R$')) continue // linha de macro-categoria/ruído, não é ativo

    if (layoutBloco === 'tesouro') {
      // Tesouro Direto: posição e % de alocação são observados; rentabilidade, valor líquido e custo NÃO existem neste layout (ausência ≠ zero).
      registros.push({
        documentoFisicoId,
        provenancia: { aba: SHEET_XP_POSICAO, linha },
        dataPosicao,
        numeroConta,
        titularObservado,
        classeAtivo: classeAtual,
        nomeAtivo: colA,
        valorPosicao: paraNumeroMoeda(colB),
        percentualAlocacao: paraNumeroPercentual(valorCelula(row.getCell(3).value)),
        rentabilidadeLiquida: null,
        rentabilidadeBruta: null,
        valorAplicado: null,
        valorLiquido: null
      })
      continue
    }

    registros.push({
      documentoFisicoId,
      provenancia: { aba: SHEET_XP_POSICAO, linha },
      dataPosicao,
      numeroConta,
      titularObservado,
      classeAtivo: classeAtual,
      nomeAtivo: colA,
      valorPosicao: paraNumeroMoeda(colB),
      percentualAlocacao: paraNumeroPercentual(valorCelula(row.getCell(3).value)),
      rentabilidadeLiquida: paraNumeroPercentual(valorCelula(row.getCell(4).value)),
      rentabilidadeBruta: paraNumeroPercentual(valorCelula(row.getCell(5).value)),
      valorAplicado: paraNumeroMoeda(valorCelula(row.getCell(6).value)),
      valorLiquido: paraNumeroMoeda(valorCelula(row.getCell(7).value))
    })
  }

  return { documentoFisicoId, registros, blocosIgnorados }
}
