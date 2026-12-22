import type ExcelJS from 'exceljs'
import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type {
  RegistroExtraidoRetornoFundoBtg,
  ResultadoExtracaoRetornoFundosBtg,
  RetornoJanelaFundoBtg
} from '../../domain/registro-extraido.js'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import { derivarContaId, lerCapa } from './escopo-conta-corrente.js'
import { extrairPosicaoFundosBtg } from './fundos.js'
import {
  CampoInesperadoBtgError,
  CapacidadeNaoEncontradaError,
  SHEET_FUNDOS,
  ehAusenciaDeclarada,
  normalizarTexto,
  type LocalizacaoBloco
} from './estrutura.js'

/**
 * Capacidade `retorno-fundos`: lê o bloco "Rentabilidade" da aba "Fundos"
 * (retorno PUBLICADO pelo BTG — nenhum percentual é calculado aqui), as
 * "Movimentações" do mesmo fundo e a Capa (período, emissão e identidade opaca da conta; o NOME do
 * titular da Capa nunca é lido nem persistido). Nada é inferido: casamento por nome só quando único; ausência
 * declarada ("-"/vazio) vira `null`, nunca zero.
 */

const BANNER_RENTABILIDADE = 'Rentabilidade'
const CABECALHO_RENTABILIDADE = [
  'Fundo',
  'Benchmark',
  'Fundo Mês %',
  'Benchmark Mês %',
  'Fundo Ano %',
  'Benchmark Ano %',
  'Fundo 12 meses %',
  'Benchmark 12 meses %'
] as const
const PREFIXO_BANNER_MOVIMENTACAO = 'Movimentação > '

export function localizarBlocoRentabilidadeFundos(worksheet: ExcelJS.Worksheet): LocalizacaoBloco | null {
  for (let linha = 1; linha <= worksheet.rowCount; linha++) {
    if (normalizarTexto(valorCelula(worksheet.getRow(linha).getCell(2).value)) !== BANNER_RENTABILIDADE) continue
    const limite = Math.min(linha + 3, worksheet.rowCount)
    for (let candidato = linha + 1; candidato <= limite; candidato++) {
      const row = worksheet.getRow(candidato)
      const confere = CABECALHO_RENTABILIDADE.every((esperado, i) => normalizarTexto(valorCelula(row.getCell(2 + i).value)) === esperado)
      if (confere) return { linhaCabecalho: candidato, linhaInicioDados: candidato + 1 }
    }
  }
  return null
}

function percentual(valor: unknown): number | null {
  if (ehAusenciaDeclarada(valor)) return null
  if (typeof valor === 'number' && Number.isFinite(valor)) return valor
  throw new CampoInesperadoBtgError('percentual em formato inesperado no bloco Rentabilidade de Fundos')
}

function totalLiquido(valor: unknown): number | null {
  if (ehAusenciaDeclarada(valor) || valor === '') return null
  if (typeof valor === 'number' && Number.isFinite(valor)) return valor
  throw new CampoInesperadoBtgError('total em formato inesperado no bloco Movimentações de Fundos')
}

function chaveNome(nome: string): string {
  return nome.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
}

/** Casamento por prefixo mútuo; só devolve quando EXATAMENTE um candidato casa (nunca escolhe entre ambíguos). */
function casarUnico<T>(nome: string, candidatos: ReadonlyArray<{ nome: string; valor: T }>): T | null {
  const k = chaveNome(nome)
  if (k === '') return null
  const achados = candidatos.filter((c) => {
    const o = chaveNome(c.nome)
    return o !== '' && (o.startsWith(k) || k.startsWith(o))
  })
  return achados.length === 1 ? achados[0]!.valor : null
}

function mascarar(conta: string): string {
  return `•••${conta.replace(/\s+/g, '').slice(-3)}`
}

export async function extrairRetornoFundosBtg(
  bytes: Uint8Array,
  chaveIdentidadeConta: Uint8Array
): Promise<ResultadoExtracaoRetornoFundosBtg> {
  const workbook = await carregarWorkbook(bytes)
  const aba = workbook.getWorksheet(SHEET_FUNDOS)
  if (!aba) throw new CapacidadeNaoEncontradaError(`aba "${SHEET_FUNDOS}" ausente`)
  const bloco = localizarBlocoRentabilidadeFundos(aba)
  if (!bloco) throw new CapacidadeNaoEncontradaError('bloco "Rentabilidade" de Fundos não encontrado')

  const capa = lerCapa(workbook)
  const documentoFisicoId = identificarDocumentoFisico(bytes).id

  // Movimentações: um bloco "Movimentação > <fundo>" por fundo com movimento.
  const movimentos: Array<{ nome: string; valor: { aplicacoes: number | null; resgates: number | null } }> = []
  for (let linha = 1; linha <= aba.rowCount; linha++) {
    const banner = normalizarTexto(valorCelula(aba.getRow(linha).getCell(2).value))
    if (!banner.startsWith(PREFIXO_BANNER_MOVIMENTACAO)) continue
    let aplicacoes: number | null = null
    let resgates: number | null = null
    for (let n = linha + 1; n <= aba.rowCount; n++) {
      const rotulo = normalizarTexto(valorCelula(aba.getRow(n).getCell(2).value))
      if (rotulo.startsWith(PREFIXO_BANNER_MOVIMENTACAO)) break
      if (rotulo.startsWith('Total de Aplicações')) aplicacoes = totalLiquido(valorCelula(aba.getRow(n).getCell(9).value))
      else if (rotulo.startsWith('Total de Resgates')) {
        resgates = totalLiquido(valorCelula(aba.getRow(n).getCell(9).value))
        break
      }
    }
    movimentos.push({ nome: banner.slice(PREFIXO_BANNER_MOVIMENTACAO.length), valor: { aplicacoes, resgates } })
  }

  const posicoes = (await extrairPosicaoFundosBtg(bytes)).registros.map((r) => ({ nome: r.nomeAtivo, valor: r }))

  const janela = (f: unknown, b: unknown): RetornoJanelaFundoBtg => ({ fundo: percentual(f), benchmark: percentual(b) })
  const fundos: RegistroExtraidoRetornoFundoBtg[] = []
  for (let linha = bloco.linhaInicioDados; linha <= aba.rowCount; linha++) {
    const row = aba.getRow(linha)
    const nome = normalizarTexto(valorCelula(row.getCell(2).value))
    if (nome === '') break
    const v = (c: number) => valorCelula(row.getCell(c).value)
    const benchmarkTexto = ehAusenciaDeclarada(v(3)) ? null : normalizarTexto(v(3))
    const pos = casarUnico(nome, posicoes)
    const mov = casarUnico(nome, movimentos)
    fundos.push({
      documentoFisicoId,
      provenancia: { aba: SHEET_FUNDOS, linha },
      nomeFundo: nome,
      benchmark: benchmarkTexto === '' ? null : benchmarkTexto,
      mes: janela(v(4), v(5)),
      ano: janela(v(6), v(7)),
      dozeMeses: janela(v(8), v(9)),
      posicao: pos
        ? {
            saldoAnterior: pos.saldoLiquidoAnterior,
            variacaoNominal: pos.variacaoNominal,
            saldoLiquido: pos.saldoLiquido,
            dataReferencia: pos.dataReferencia
          }
        : null,
      aplicacoesLiquidas: mov?.aplicacoes ?? null,
      resgatesLiquidos: mov?.resgates ?? null
    })
  }
  if (fundos.length === 0) throw new CapacidadeNaoEncontradaError('bloco "Rentabilidade" de Fundos sem linhas')

  return {
    documentoFisicoId,
    documento: {
      documentoFisicoId,
      provenancia: { aba: 'Capa', linha: 1 },
      contaId: derivarContaId(chaveIdentidadeConta, capa.agencia, capa.conta),
      contaMascarada: mascarar(capa.conta),
      periodoInicio: capa.periodoInicio,
      periodoFim: capa.periodoFim,
      emitidoEm: capa.emitidoEm
    },
    fundos
  }
}
