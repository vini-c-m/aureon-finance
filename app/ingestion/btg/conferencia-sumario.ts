import type ExcelJS from 'exceljs'
import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type {
  NaturezaLinhaTransitoBtg,
  RegistroExtraidoBtgAluguelResultado,
  RegistroExtraidoBtgAluguelTotal,
  RegistroExtraidoBtgSaldoContaCorrente,
  RegistroExtraidoBtgSumarioCompleto,
  RegistroExtraidoBtgTransitoLancamento,
  RegistroExtraidoBtgTransitoTotal,
  ResultadoExtracaoConferenciaSumarioBtg
} from '../../domain/registro-extraido.js'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import {
  CampoInesperadoBtgError,
  CapacidadeNaoEncontradaError,
  PREFIXOS_PROVENTO,
  SHEET_CONTA_CORRENTE,
  SHEET_RENDA_VARIAVEL,
  SHEET_SUMARIO,
  SHEET_VALORES_EM_TRANSITO,
  ehAusenciaDeclarada,
  normalizarDataBtg,
  normalizarTexto
} from './estrutura.js'

/**
 * Capacidade `conferencia-sumario`: tudo o que o documento BTG traz para CONFERIR o Sumário e que não é posição patrimonial — o próprio Sumário completo
 * (as duas colunas de data, bruto e líquido), os "Valores em Trânsito" (fluxo a liquidar), o saldo da Conta Corrente (saldo) e o resultado acumulado do aluguel de ações (resultado acumulado).
 * Só registros extraídos: nada vira posição, soma ou classificação, e a natureza de cada componente é fixa por regra estrutural, nunca decidida por valor.
 */
const dobrar = (t: string): string => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

/** Número obrigatório; "-" ou vazio declara ausência (`null`). Qualquer outro texto é campo inesperado. */
function numeroOuNull(valor: unknown): number | null {
  if (typeof valor === 'number') return valor
  if (ehAusenciaDeclarada(valor)) return null
  throw new CampoInesperadoBtgError('valor numérico em formato inesperado na conferência do Sumário')
}
function numero(valor: unknown): number {
  const n = numeroOuNull(valor)
  if (n === null) throw new CampoInesperadoBtgError('valor numérico ausente na conferência do Sumário')
  return n
}

// ---------- Sumário completo ----------
function dataDoRotulo(rotulo: string): { tipo: 'bruto' | 'liquido'; iso: string } | null {
  const m = /^Saldo (Bruto|Líquido) R\$ (\d{2})\/(\d{2})\/(\d{2})$/.exec(rotulo)
  return m ? { tipo: m[1] === 'Bruto' ? 'bruto' : 'liquido', iso: `20${m[4]}-${m[3]}-${m[2]}` } : null
}

export function extrairSumarioCompleto(ws: ExcelJS.Worksheet, documentoFisicoId: string): RegistroExtraidoBtgSumarioCompleto | null {
  for (let linha = 1; linha <= ws.rowCount; linha++) {
    if (normalizarTexto(valorCelula(ws.getRow(linha).getCell(2).value)) !== 'Mercados') continue
    const colunas = new Map<string, { bruto?: number; liquido?: number }>()
    for (let c = 3; c <= 12; c++) {
      const d = dataDoRotulo(normalizarTexto(valorCelula(ws.getRow(linha).getCell(c).value)))
      if (d === null) continue
      const atual = colunas.get(d.iso) ?? {}
      atual[d.tipo] = c
      colunas.set(d.iso, atual)
    }
    const datas = [...colunas.keys()].sort()
    if (datas.length === 0 || datas.length > 2 || datas.some((d) => colunas.get(d)!.bruto === undefined || colunas.get(d)!.liquido === undefined)) {
      throw new CampoInesperadoBtgError('cabeçalho do Sumário fora do padrão (datas, bruto e líquido)')
    }
    const mercados: RegistroExtraidoBtgSumarioCompleto['mercados'] = []
    const totais: Record<string, { bruto: number; liquido: number }> = {}
    for (let l = linha + 1; l <= ws.rowCount; l++) {
      const nome = normalizarTexto(valorCelula(ws.getRow(l).getCell(2).value))
      if (nome === '') break
      const porData: Record<string, { saldoBruto: number; saldoLiquido: number }> = {}
      for (const d of datas) porData[d] = { saldoBruto: numero(valorCelula(ws.getRow(l).getCell(colunas.get(d)!.bruto!).value)), saldoLiquido: numero(valorCelula(ws.getRow(l).getCell(colunas.get(d)!.liquido!).value)) }
      if (nome === 'Total') {
        for (const d of datas) totais[d] = { bruto: porData[d]!.saldoBruto, liquido: porData[d]!.saldoLiquido }
        break
      }
      mercados.push({ mercado: nome, porData })
    }
    if (Object.keys(totais).length !== datas.length) throw new CampoInesperadoBtgError('Sumário sem linha de Total')
    return { documentoFisicoId, provenancia: { aba: SHEET_SUMARIO, linha }, datas, mercados, totais }
  }
  return null
}

// ---------- Valores em Trânsito ----------
function naturezaDaLinha(descricao: string): NaturezaLinhaTransitoBtg {
  if (PREFIXOS_PROVENTO.some((p) => descricao.startsWith(p.prefixo))) return 'provento-a-receber'
  if (/^RENDIMENTO/i.test(descricao)) return 'rendimento-a-receber'
  if (/^(COMPRA|VENDA) - /i.test(descricao)) return 'liquidacao-de-negociacao'
  if (/^(Corretagem BTC|Taxa Empr[eé]stimo)/i.test(descricao)) return 'aluguel-de-acoes'
  return 'outra'
}

function dataOuNd(valor: unknown): string | null {
  if (valor instanceof Date) return normalizarDataBtg(valor)
  if (typeof valor === 'string' && valor.trim().toUpperCase() === 'N/D') return null
  throw new CampoInesperadoBtgError('data de liquidação em formato inesperado em Valores em Trânsito')
}

export function extrairTransito(ws: ExcelJS.Worksheet, documentoFisicoId: string): { lancamentos: RegistroExtraidoBtgTransitoLancamento[]; total: RegistroExtraidoBtgTransitoTotal | null } {
  const lancamentos: RegistroExtraidoBtgTransitoLancamento[] = []
  let total: RegistroExtraidoBtgTransitoTotal | null = null
  let dentro = false
  for (let linha = 1; linha <= ws.rowCount; linha++) {
    const row = ws.getRow(linha)
    const b = valorCelula(row.getCell(2).value)
    const textoB = typeof b === 'string' ? normalizarTexto(b) : ''
    if (!dentro) {
      if (dobrar(textoB) === 'data liquidacao' && dobrar(normalizarTexto(valorCelula(row.getCell(3).value))) === 'descricao' && dobrar(normalizarTexto(valorCelula(row.getCell(4).value))) === 'valor r$') dentro = true
      continue
    }
    if (textoB === '' && b === null) continue
    if (dobrar(textoB) === 'total') {
      total = { documentoFisicoId, provenancia: { aba: SHEET_VALORES_EM_TRANSITO, linha }, totalImpresso: numero(valorCelula(row.getCell(4).value)) }
      break
    }
    if (typeof b === 'string' && b.trim().toUpperCase() !== 'N/D') throw new CampoInesperadoBtgError('seção inesperada em Valores em Trânsito (a conferência só cobre linhas com data de liquidação)')
    const descricao = normalizarTexto(valorCelula(row.getCell(3).value))
    lancamentos.push({
      documentoFisicoId,
      provenancia: { aba: SHEET_VALORES_EM_TRANSITO, linha },
      dataLiquidacao: dataOuNd(b),
      descricao,
      valor: numero(valorCelula(row.getCell(4).value)),
      natureza: naturezaDaLinha(descricao)
    })
  }
  return { lancamentos, total }
}

// ---------- Conta Corrente (saldo) ----------
export function extrairSaldoContaCorrente(ws: ExcelJS.Worksheet, documentoFisicoId: string): RegistroExtraidoBtgSaldoContaCorrente | null {
  let posicao: { linha: number; data: string; valor: number } | null = null
  let anterior: { data: string | null; saldo: number } | null = null
  let creditos: number | null = null
  let debitos: number | null = null
  for (let linha = 1; linha <= ws.rowCount; linha++) {
    const row = ws.getRow(linha)
    const b = normalizarTexto(valorCelula(row.getCell(2).value))
    if (posicao === null && dobrar(b) === 'data' && dobrar(normalizarTexto(valorCelula(row.getCell(3).value))) === 'valor financeiro r$') {
      const dados = ws.getRow(linha + 1)
      posicao = { linha: linha + 1, data: normalizarDataBtg(valorCelula(dados.getCell(2).value)), valor: numero(valorCelula(dados.getCell(3).value)) }
      continue
    }
    if (anterior === null && dobrar(normalizarTexto(valorCelula(row.getCell(3).value))) === 'saldo anterior') {
      const d = valorCelula(row.getCell(2).value)
      anterior = { data: d instanceof Date ? normalizarDataBtg(d) : null, saldo: numero(valorCelula(row.getCell(5).value)) }
    }
    if (dobrar(b) === 'total de creditos') creditos = numero(valorCelula(row.getCell(4).value))
    if (dobrar(b) === 'total de debitos') debitos = numero(valorCelula(row.getCell(4).value))
  }
  if (posicao === null) return null
  return {
    documentoFisicoId,
    provenancia: { aba: SHEET_CONTA_CORRENTE, linha: posicao.linha },
    dataPosicao: posicao.data,
    saldoPosicao: posicao.valor,
    dataSaldoAnterior: anterior?.data ?? null,
    saldoAnterior: anterior?.saldo ?? null,
    totalCreditos: creditos,
    totalDebitos: debitos
  }
}

// ---------- Aluguel de ações (resultado acumulado) ----------
const BANNER_ALUGUEL = 'Posição > Ações | Aluguel'
const COLUNAS_ALUGUEL = ['Código', 'Qtde.', 'Posição', 'Valor Contratado R$', 'Result. Acum. Líq. R$'] as const

export function extrairAluguelResultado(ws: ExcelJS.Worksheet, documentoFisicoId: string): { linhas: RegistroExtraidoBtgAluguelResultado[]; total: RegistroExtraidoBtgAluguelTotal | null } {
  for (let linha = 1; linha <= ws.rowCount; linha++) {
    if (normalizarTexto(valorCelula(ws.getRow(linha).getCell(2).value)) !== BANNER_ALUGUEL) continue
    const cab = ws.getRow(linha + 1)
    const col = new Map<string, number>()
    for (let c = 2; c <= 14; c++) {
      const t = dobrar(normalizarTexto(valorCelula(cab.getCell(c).value)))
      if (t !== '') col.set(t, c)
    }
    const c = (nome: string): number => col.get(dobrar(nome)) ?? -1
    if (COLUNAS_ALUGUEL.some((n) => c(n) < 0)) return { linhas: [], total: null }
    const linhas: RegistroExtraidoBtgAluguelResultado[] = []
    for (let l = linha + 2; l <= ws.rowCount; l++) {
      const row = ws.getRow(l)
      const codigo = normalizarTexto(valorCelula(row.getCell(c('Código')).value))
      if (codigo === '') continue
      if (dobrar(codigo).startsWith('total')) {
        return {
          linhas,
          total: {
            documentoFisicoId,
            provenancia: { aba: SHEET_RENDA_VARIAVEL, linha: l },
            valorContratadoImpresso: numeroOuNull(valorCelula(row.getCell(c('Valor Contratado R$')).value)),
            resultadoAcumuladoImpresso: numeroOuNull(valorCelula(row.getCell(c('Result. Acum. Líq. R$')).value))
          }
        }
      }
      linhas.push({
        documentoFisicoId,
        provenancia: { aba: SHEET_RENDA_VARIAVEL, linha: l },
        codigo,
        quantidade: numero(valorCelula(row.getCell(c('Qtde.')).value)),
        posicao: normalizarTexto(valorCelula(row.getCell(c('Posição')).value)),
        valorContratado: numero(valorCelula(row.getCell(c('Valor Contratado R$')).value)),
        resultadoAcumuladoLiquido: numeroOuNull(valorCelula(row.getCell(c('Result. Acum. Líq. R$')).value))
      })
    }
    return { linhas, total: null }
  }
  return { linhas: [], total: null }
}

/** A capacidade existe quando o documento traz a aba Sumário com o cabeçalho "Mercados". */
export function temConferenciaSumario(workbook: ExcelJS.Workbook): boolean {
  const ws = workbook.getWorksheet(SHEET_SUMARIO)
  if (!ws) return false
  for (let linha = 1; linha <= Math.min(ws.rowCount, 30); linha++) if (normalizarTexto(valorCelula(ws.getRow(linha).getCell(2).value)) === 'Mercados') return true
  return false
}

export async function extrairConferenciaSumarioBtg(bytes: Uint8Array): Promise<ResultadoExtracaoConferenciaSumarioBtg> {
  const workbook = await carregarWorkbook(bytes)
  if (!temConferenciaSumario(workbook)) throw new CapacidadeNaoEncontradaError('aba Sumário sem cabeçalho "Mercados"')
  const documentoFisicoId = identificarDocumentoFisico(bytes).id
  const sumario = extrairSumarioCompleto(workbook.getWorksheet(SHEET_SUMARIO)!, documentoFisicoId)
  if (sumario === null) throw new CapacidadeNaoEncontradaError('Sumário não reconhecido')
  const wsTransito = workbook.getWorksheet(SHEET_VALORES_EM_TRANSITO)
  const transito = wsTransito ? extrairTransito(wsTransito, documentoFisicoId) : { lancamentos: [], total: null }
  const wsConta = workbook.getWorksheet(SHEET_CONTA_CORRENTE)
  const wsRv = workbook.getWorksheet(SHEET_RENDA_VARIAVEL)
  return {
    documentoFisicoId,
    sumario,
    transito,
    saldoContaCorrente: wsConta ? extrairSaldoContaCorrente(wsConta, documentoFisicoId) : null,
    aluguel: wsRv ? extrairAluguelResultado(wsRv, documentoFisicoId) : { linhas: [], total: null }
  }
}
