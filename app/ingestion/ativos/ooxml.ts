import AdmZip from 'adm-zip'
import type ExcelJS from 'exceljs'
import { carregarWorkbook } from '../shared/workbook.js'
import { COLUNAS_ATIVOS, type CelulaAtivos, CampoInesperadoErrorAtivos, FormatoNaoReconhecidoErrorAtivos } from './estrutura.js'

export interface TabelaAtivosOoxml {
  aba: string
  colunas: string[]
  linhas: Array<{ numero: number; celulas: CelulaAtivos[]; formatos: string[] }>
}

function decodificarXml(texto: string): string {
  return texto
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function atributo(xml: string, nome: string): string | null {
  return new RegExp(`\\b${nome}="([^"]*)"`).exec(xml)?.[1] ?? null
}

function caminhoDaAbaTable(zip: AdmZip): string | null {
  const workbook = zip.getEntry('xl/workbook.xml')?.getData().toString('utf8')
  const rels = zip.getEntry('xl/_rels/workbook.xml.rels')?.getData().toString('utf8')
  if (!workbook || !rels) return null
  const tagAba = [...workbook.matchAll(/<sheet\b[^>]*\/>/g)].map((m) => m[0]).find((tag) => atributo(tag, 'name') === 'Table')
  const relId = tagAba ? atributo(tagAba, 'r:id') : null
  if (!relId) return null
  const tagRel = [...rels.matchAll(/<Relationship\b[^>]*\/>/g)].map((m) => m[0]).find((tag) => atributo(tag, 'Id') === relId)
  const alvo = tagRel ? atributo(tagRel, 'Target') : null
  if (!alvo || alvo.includes('..')) return null
  return alvo.startsWith('/') ? alvo.slice(1) : `xl/${alvo.replace(/^\.\//, '')}`
}

function stringsCompartilhadas(zip: AdmZip): string[] {
  const xml = zip.getEntry('xl/sharedStrings.xml')?.getData().toString('utf8')
  if (!xml) return []
  return [...xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((si) =>
    [...si[1]!.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decodificarXml(t[1]!)).join('')
  )
}

function cabecalhosDaPlanilha(zip: AdmZip, caminho: string): string[] | null {
  const xml = zip.getEntry(caminho)?.getData().toString('utf8')
  if (!xml) return null
  const primeiraLinha = [...xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)]
    .find((m) => atributo(m[1]!, 'r') === '1')
  if (!primeiraLinha) return null
  const compartilhadas = stringsCompartilhadas(zip)
  const porColuna = new Map<number, string>()
  for (const celula of primeiraLinha[2]!.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
    const referencia = atributo(celula[1]!, 'r')
    if (!referencia) continue
    const letras = /^[A-Z]+/.exec(referencia)?.[0]
    if (!letras) continue
    let indice = 0
    for (const letra of letras) indice = indice * 26 + letra.charCodeAt(0) - 64
    const tipo = atributo(celula[1]!, 't')
    const corpo = celula[2]!
    let valor: string | null = null
    if (tipo === 's') {
      const compartilhada = Number(/<v>([^<]*)<\/v>/.exec(corpo)?.[1])
      valor = Number.isInteger(compartilhada) ? compartilhadas[compartilhada] ?? null : null
    } else if (tipo === 'inlineStr') {
      valor = [...corpo.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodificarXml(m[1]!)).join('')
    } else {
      valor = /<v>([^<]*)<\/v>/.exec(corpo)?.[1] ?? null
    }
    if (valor !== null) porColuna.set(indice, valor)
  }
  return Array.from({ length: Math.max(0, ...porColuna.keys()) }, (_, i) => porColuna.get(i + 1) ?? '')
}

export function detectarEstruturaAtivosOoxml(bytes: Uint8Array): { reconhecido: true } | { reconhecido: false; motivo: string } {
  try {
    const zip = new AdmZip(Buffer.from(bytes))
    const contentTypes = zip.getEntry('[Content_Types].xml')?.getData().toString('utf8') ?? ''
    if (!contentTypes.includes('spreadsheetml.sheet')) return { reconhecido: false, motivo: 'container ZIP não é uma planilha OOXML' }
    const caminho = caminhoDaAbaTable(zip)
    if (!caminho) return { reconhecido: false, motivo: 'aba OOXML "Table" ausente' }
    const colunas = cabecalhosDaPlanilha(zip, caminho)
    if (!colunas || colunas.length !== COLUNAS_ATIVOS.length || !COLUNAS_ATIVOS.every((nome, i) => colunas[i] === nome)) {
      return { reconhecido: false, motivo: 'aba OOXML "Table" não possui as 13 colunas Ativos esperadas' }
    }
    return { reconhecido: true }
  } catch {
    return { reconhecido: false, motivo: 'container OOXML inválido ou ilegível' }
  }
}

function valorCelula(valor: ExcelJS.CellValue, linha: number, coluna: number): CelulaAtivos {
  if (valor === null || valor === '') return null
  if (typeof valor === 'string' || typeof valor === 'number') return valor
  throw new CampoInesperadoErrorAtivos(`célula OOXML Table!${linha}:${coluna} usa tipo não suportado`)
}

export async function lerTabelaAtivosOoxml(bytes: Uint8Array): Promise<TabelaAtivosOoxml> {
  let workbook: Awaited<ReturnType<typeof carregarWorkbook>>
  try {
    workbook = await carregarWorkbook(bytes)
  } catch {
    throw new FormatoNaoReconhecidoErrorAtivos('planilha OOXML inválida ou ilegível')
  }
  const aba = workbook.getWorksheet('Table')
  if (!aba) throw new FormatoNaoReconhecidoErrorAtivos('aba OOXML "Table" ausente')
  const colunas = Array.from({ length: aba.columnCount }, (_, i) => valorCelula(aba.getCell(1, i + 1).value, 1, i + 1))
  if (colunas.some((valor) => typeof valor !== 'string')) throw new FormatoNaoReconhecidoErrorAtivos('cabeçalho OOXML inválido')
  const linhas = []
  for (let numero = 2; numero <= aba.rowCount; numero++) {
    linhas.push({
      numero,
      celulas: Array.from({ length: colunas.length }, (_, i) => valorCelula(aba.getCell(numero, i + 1).value, numero, i + 1)),
      formatos: Array.from({ length: colunas.length }, (_, i) => aba.getCell(numero, i + 1).numFmt ?? '')
    })
  }
  return { aba: aba.name, colunas: colunas as string[], linhas }
}
