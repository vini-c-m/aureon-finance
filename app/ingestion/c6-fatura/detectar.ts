import { CABECALHO_ESPERADO, LIMITE_BUSCA_CABECALHO, PREFIXO_TITULO_TITULAR, normalizarTexto } from './estrutura.js'
import { lerPlanilhaFaturaC6, type VarianteFisicaFaturaC6 } from './planilha.js'

export type ResultadoDeteccaoFaturaC6 =
  | { reconhecido: true; aba: string; linhaCabecalho: number; variante: VarianteFisicaFaturaC6 }
  | { reconhecido: false; motivo: string }

/**
 * Detecção estrutural da fatura C6 — opera sobre bytes JÁ DECIFRADOS
 * (mesmo fluxo do C6 Extrato: desbloquear → detectar → extrair, mas com
 * detector próprio — um documento C6 Extrato nunca é confundido com uma
 * fatura). Varre todas as abas do workbook (o nome da aba é derivado da
 * data, não é constante) procurando: (1) linha 1 com título começando por
 * "Nome: " (evidência de titular de fatura, sem exigir o texto exato,
 * que varia por pessoa), (2) cabeçalho de 9 colunas exato numa das
 * primeiras linhas seguintes.
 */
export async function detectarFormatoFaturaC6(bytesDecifrados: Uint8Array): Promise<ResultadoDeteccaoFaturaC6> {
  let planilha: Awaited<ReturnType<typeof lerPlanilhaFaturaC6>>
  try {
    planilha = await lerPlanilhaFaturaC6(bytesDecifrados)
  } catch {
    return { reconhecido: false, motivo: 'não é uma planilha OOXML ou BIFF8 válida após o desbloqueio' }
  }

  for (const worksheet of planilha.abas) {
    const titulo = normalizarTexto(worksheet.valorCelula(1, 1))
    if (!titulo.startsWith(PREFIXO_TITULO_TITULAR)) continue

    const limite = Math.min(LIMITE_BUSCA_CABECALHO, worksheet.quantidadeLinhas)
    for (let linha = 2; linha <= limite; linha++) {
      const confere = CABECALHO_ESPERADO.every(
        (esperado, indice) => normalizarTexto(worksheet.valorCelula(linha, indice + 1)) === esperado
      )
      if (confere) {
        return { reconhecido: true, aba: worksheet.nome, linhaCabecalho: linha, variante: planilha.variante }
      }
    }
  }

  return { reconhecido: false, motivo: 'nenhuma aba com título de titular e cabeçalho de fatura C6 encontrada' }
}
