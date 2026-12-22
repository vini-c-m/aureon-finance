import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import { normalizarTexto, PADRAO_CABECALHO_XP, SHEET_XP_POSICAO } from './estrutura.js'

export type DeteccaoXp = { reconhecido: true } | { reconhecido: false }

/**
 * Detector estrutural: aba "Sua carteira" + linha 1 com o cabeçalho real
 * "Conta: ... | Data da Posição Histórica: ...". Nunca usa o nome do
 * arquivo como evidência de formato (RN F1-A §6).
 */
export async function detectarFormatoXpPosicao(bytes: Uint8Array): Promise<DeteccaoXp> {
  let workbook
  try {
    workbook = await carregarWorkbook(bytes)
  } catch {
    return { reconhecido: false }
  }

  const worksheet = workbook.getWorksheet(SHEET_XP_POSICAO)
  if (!worksheet) return { reconhecido: false }

  const linha1 = worksheet.getRow(1)
  for (let c = 1; c <= linha1.cellCount; c++) {
    const texto = normalizarTexto(valorCelula(linha1.getCell(c).value))
    if (PADRAO_CABECALHO_XP.test(texto)) return { reconhecido: true }
  }
  return { reconhecido: false }
}
