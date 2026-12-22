import type { WorkSheet } from 'xlsx'
import { carregarWorkbook } from '../shared/workbook.js'
import { xlsx } from '../shared/bibliotecas.js'

export type VarianteFisicaFaturaC6 = 'ooxml' | 'biff8'

export interface AbaFaturaC6 {
  nome: string
  quantidadeLinhas: number
  valorCelula(linha: number, coluna: number): unknown
}

export interface PlanilhaFaturaC6 {
  variante: VarianteFisicaFaturaC6
  abas: AbaFaturaC6[]
}

const ASSINATURA_OOXML = [0x50, 0x4b, 0x03, 0x04] as const
const ASSINATURA_OLE2 = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const
const LIMITE_LINHAS_BIFF8 = 10_000
const LIMITE_COLUNAS_BIFF8 = 64

function comAssinatura(bytes: Uint8Array, assinatura: readonly number[]): boolean {
  return bytes.length >= assinatura.length && assinatura.every((valor, indice) => bytes[indice] === valor)
}

export function detectarContainerPlanilhaFaturaC6(bytes: Uint8Array): VarianteFisicaFaturaC6 | null {
  if (comAssinatura(bytes, ASSINATURA_OOXML)) return 'ooxml'
  if (comAssinatura(bytes, ASSINATURA_OLE2)) return 'biff8'
  return null
}

function quantidadeLinhasBiff8(aba: WorkSheet): number {
  const referencia = aba['!ref']
  if (!referencia) return 0
  return xlsx().utils.decode_range(referencia).e.r + 1
}

/**
 * Leitura exclusivamente em memória dos dois contêineres físicos já
 * comprovados da fatura C6. O domínio recebe a mesma visão tabular e não
 * conhece OOXML/BIFF8. BIFF8 fora dos limites estruturais é rejeitado por
 * inteiro, nunca truncado; o limite global de upload (25 MiB) continua
 * aplicado na fronteira IPC.
 */
export async function lerPlanilhaFaturaC6(bytes: Uint8Array): Promise<PlanilhaFaturaC6> {
  const variante = detectarContainerPlanilhaFaturaC6(bytes)
  if (variante === null) throw new Error('contêiner de planilha não reconhecido')

  if (variante === 'ooxml') {
    const workbook = await carregarWorkbook(bytes)
    return {
      variante,
      abas: workbook.worksheets.map((worksheet) => ({
        nome: worksheet.name,
        quantidadeLinhas: worksheet.rowCount,
        valorCelula: (linha, coluna) => worksheet.getRow(linha).getCell(coluna).value
      }))
    }
  }

  const { read, utils } = xlsx()
  const workbook = read(Buffer.from(bytes), {
    type: 'buffer',
    cellDates: true,
    raw: true,
    dense: false
  })
  return {
    variante,
    abas: workbook.SheetNames.map((nome) => {
      const worksheet = workbook.Sheets[nome]!
      const referencia = worksheet['!ref']
      if (referencia) {
        const intervalo = utils.decode_range(referencia)
        if (intervalo.e.r + 1 > LIMITE_LINHAS_BIFF8 || intervalo.e.c + 1 > LIMITE_COLUNAS_BIFF8) {
          throw new Error('planilha BIFF8 excede os limites estruturais aceitos')
        }
      }
      return {
        nome,
        quantidadeLinhas: quantidadeLinhasBiff8(worksheet),
        valorCelula: (linha: number, coluna: number) => worksheet[utils.encode_cell({ r: linha - 1, c: coluna - 1 })]?.v ?? null
      }
    })
  }
}
