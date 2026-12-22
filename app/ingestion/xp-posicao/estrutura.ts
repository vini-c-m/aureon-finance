/** Assinatura estrutural XP — Posição Detalhada Histórica, contra os dois exemplares reais (titulares A e B). */

export const SHEET_XP_POSICAO = 'Sua carteira'

/** Cabeçalho de conteúdo (linha 1) — evidência real, nunca o nome do arquivo. Captura conta + data de posição. */
export const PADRAO_CABECALHO_XP = /Conta:\s*(\d+)\s*\|.*Data da Posição Histórica:\s*(\d{2}\/\d{2}\/\d{4})/

/** Linha 3, coluna A: "{Nome}, este é o seu patrimônio" — sufixo canônico observado nos dois exemplares. */
export const SUFIXO_SAUDACAO = ', este é o seu patrimônio'

/** Linha de sub-cabeçalho de classe: "{percentual}% | {Classe}". */
export const PADRAO_CLASSE_ATIVO = /^\s*[\d,]+%\s*\|\s*(.+)$/

/**
 * Colunas B-G da MESMA linha do banner de classe, para o layout de Fundos
 * de Investimentos (único coberto hoje) — evidência real dos seis
 * exemplares Fev/Mar/Abr titulares A e B. Outras classes reais (ex.: "Tesouro
 * Direto", visto uma vez em titular B Fev-2026) têm cabeçalho diferente
 * (Total aplicado/Qtd./Disponível/Vencimento em vez de Rentabilidade
 * Líquida/Bruta) — bloco cujo cabeçalho não bate exatamente com esta lista
 * nunca é interpretado com este schema.
 */
/** Layout do bloco "Tesouro Direto" (evidência real: XP titular B Fev-2026) — sem rentabilidade; Disponível/Qtd. são quantidades, Vencimento é data. */
export const CABECALHO_BLOCO_TESOURO = ['Posição', '% Alocação', 'Total aplicado', 'Qtd.', 'Disponível', 'Vencimento'] as const

export const CABECALHO_BLOCO_FUNDO = ['Posição', '% Alocação', 'Rentabilidade Líquida', 'Rentabilidade Bruta', 'Valor aplicado', 'Valor líquido'] as const

export function normalizarTexto(valor: unknown): string {
  return String(valor ?? '').trim()
}

/** "R$ 12.794,89" -> 12794.89. Lança se não bater o padrão — nunca aproxima um valor que não conseguiu ler. */
export function paraNumeroMoeda(valor: unknown): number {
  const texto = normalizarTexto(valor)
  const match = /^R\$\s*(-?[\d.]+,\d{2})$/.exec(texto)
  if (!match) throw new CampoInesperadoXpError(`valor monetário em formato inesperado: "${texto}"`)
  return Number(match[1]!.replace(/\./g, '').replace(',', '.'))
}

/** "59,47%" -> 59.47; "0%" -> 0 (parte decimal opcional, observado nos dois exemplares reais). */
export function paraNumeroPercentual(valor: unknown): number {
  const texto = normalizarTexto(valor)
  const match = /^(-?[\d.]+(?:,\d+)?)\s*%$/.exec(texto)
  if (!match) throw new CampoInesperadoXpError(`percentual em formato inesperado: "${texto}"`)
  return Number(match[1]!.replace(/\./g, '').replace(',', '.'))
}

export class CampoInesperadoXpError extends Error {}
export class FormatoNaoReconhecidoXpError extends Error {}
