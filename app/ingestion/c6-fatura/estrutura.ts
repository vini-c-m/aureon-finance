/**
 * Assinatura estrutural da fatura de cartão C6, compartilhada pelos
 * contêineres OOXML e BIFF8 após o desbloqueio. Diferente do C6 Extrato: o
 * nome da aba é derivado da data (ex.: "10 de Março") — não é hardcodável
 * nem estável entre faturas de meses diferentes. Detecção varre todas as
 * abas do workbook procurando o par (título de titular + cabeçalho
 * exato), nunca confia em nome de arquivo/aba/extensão.
 */

export const PREFIXO_TITULO_TITULAR = 'Nome: '

export const CABECALHO_ESPERADO = [
  'Data de compra',
  'Nome no cartão',
  'Final do Cartão',
  'Categoria',
  'Descrição',
  'Parcela',
  'Valor (em US$)',
  'Cotação (em R$)',
  'Valor (em R$)'
] as const

export const LIMITE_BUSCA_CABECALHO = 10

export function normalizarTexto(valor: unknown): string {
  return String(valor ?? '').trim()
}

/** Lançado quando o conteúdo desbloqueado não corresponde ao formato C6 Fatura — nunca contém PII/valor. */
export class FormatoNaoReconhecidoErrorFaturaC6 extends Error {}

/** Lançado quando a estrutura geral confere mas um campo individual diverge do padrão observado — defensivo. */
export class CampoInesperadoErrorFaturaC6 extends Error {}
