import { carregarWorkbook } from '../shared/workbook.js'
import { CABECALHO_ESPERADO, SHEET_TRANSACTION, TITULO_EXTRATO, localizarLinhaCabecalho, normalizarTexto } from './estrutura.js'

export type ResultadoDeteccaoC6Extrato =
  | { reconhecido: true; linhaCabecalho: number }
  | { reconhecido: false; motivo: string }

/**
 * Detecção estrutural do C6 Extrato — opera sobre bytes JÁ DECIFRADOS
 * (fluxo: desbloquear → detectar → extrair). Nunca confia em nome de
 * arquivo/extensão/caminho — só em: (1) contêiner OOXML válido, (2) aba
 * "Transaction", (3) título de conteúdo exato, (4) cabeçalho exato. Um
 * arquivo desbloqueável mas estruturalmente diferente é rejeitado aqui,
 * antes de qualquer extração.
 */
export async function detectarFormatoC6Extrato(bytesDecifrados: Uint8Array): Promise<ResultadoDeteccaoC6Extrato> {
  let workbook: Awaited<ReturnType<typeof carregarWorkbook>>
  try {
    workbook = await carregarWorkbook(bytesDecifrados)
  } catch {
    return { reconhecido: false, motivo: 'não é uma planilha OOXML válida após o desbloqueio' }
  }

  const worksheet = workbook.getWorksheet(SHEET_TRANSACTION)
  if (!worksheet) {
    return { reconhecido: false, motivo: `aba "${SHEET_TRANSACTION}" não encontrada` }
  }

  const titulo = normalizarTexto(worksheet.getRow(1).getCell(1).value)
  if (titulo !== TITULO_EXTRATO) {
    return { reconhecido: false, motivo: 'título de conteúdo da primeira linha não corresponde ao esperado' }
  }

  const linhaCabecalho = localizarLinhaCabecalho(worksheet)
  if (linhaCabecalho === null) {
    return { reconhecido: false, motivo: `cabeçalho esperado (${CABECALHO_ESPERADO.length} colunas) não encontrado` }
  }

  return { reconhecido: true, linhaCabecalho }
}
