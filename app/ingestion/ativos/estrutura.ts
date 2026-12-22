/**
 * Assinatura estrutural "Ativos" (carteira consolidada de investimentos) —
 * contra os dois exemplares reais (titulares A e B). Apesar da extensão
 * `.xls`, o conteúdo real é HTML puro exportado pelo Excel ("Ativos
 * titular A 31-03.xls"/"Ativos titular B 31-03.xls" começam literalmente com
 * `<html xmlns:o="urn:schemas-microsoft-com:office:office"...`) — nunca um
 * arquivo xlsx/binário real. Nenhuma marca/instituição comprovada no
 * conteúdo (nunca inferida do nome do arquivo).
 *
 * Estrutura real: uma única `<table>` com `<thead>`/`<tbody>`, uma linha de
 * cabeçalho com `<th>` e linhas de dado com `<td>`. Auditoria confirmou que
 * os DOIS exemplares reais têm colunas DIFERENTES — titular A tem 11 colunas
 * titular B tem 13 (duas extras: "Operação"/"Corretora") — por isso a extração
 * SEMPRE lê o cabeçalho e mapeia colunas por NOME, nunca por posição fixa.
 * Colunas ausentes num exemplar viram `null`, nunca um valor inventado.
 * Última linha da tabela é sempre um rodapé de totais ("161 ativos" / "157
 * ativos", coluna "Preço médio" = literalmente "Total:") — nunca uma
 * posição real, sempre descartada por essa marca estrutural.
 */

export const COLUNAS_ATIVOS = [
  'Ativo',
  'Qtd',
  'Preço médio',
  'Preço de aquisição',
  'Operação',
  'Corretora',
  'Opção',
  'Total investido',
  'Preço atual',
  'Total atual',
  'Ganho',
  '% Ganho',
  'Setor'
] as const

export const COLUNAS_OBRIGATORIAS = ['Ativo', 'Qtd', 'Total investido', 'Total atual', 'Ganho', '% Ganho', 'Setor'] as const
export const MARCADOR_LINHA_TOTAL = 'Total:'

export type CelulaAtivos = string | number | null

export class FormatoNaoReconhecidoErrorAtivos extends Error {}
export class CampoInesperadoErrorAtivos extends Error {}

function normalizarTexto(valor: string): string {
  return valor.trim()
}

/** "-" (ausência declarada) -> `null`; nunca aproxima um valor que o documento não forneceu. */
export function ehValorAusente(texto: string): boolean {
  return normalizarTexto(texto) === '-' || normalizarTexto(texto) === ''
}

/**
 * "R$ 15.000,00" -> 15000; "-R$ 1.106,06" -> -1106.06 (sinal SEMPRE antes de
 * "R$" neste formato — diferente do Santander, onde o sinal vem depois do
 * valor; nunca assumir a mesma convenção entre formatos). Devolve reais
 * (`number`), igual RegistroExtraido/Proposta dos demais formatos — a
 * conversão para centavos exatos só acontece na promoção para entidade
 * definitiva (`paraDinheiro`, `repositorio-promocao.ts`). `null` quando o
 * documento declara "-" (sem essa evidência).
 */
export function paraValorReais(texto: string): number | null {
  const valor = normalizarTexto(texto)
  if (ehValorAusente(valor)) return null
  const match = /^(-?)R\$\s*([\d.]+,\d{2})$/.exec(valor)
  if (!match) throw new CampoInesperadoErrorAtivos(`valor monetário em formato inesperado: "${valor}"`)
  const sinal = match[1] === '-' ? -1 : 1
  return sinal * Number(match[2]!.replace(/\./g, '').replace(',', '.'))
}

/**
 * Quantidade — precisão arbitrária de casas decimais (cotas de fundo, ex.:
 * "8.214,31872906"), nunca arredondada para centavos (não é valor
 * monetário). Aceita inteiro simples ("44", "-100") e negativo (posição
 * vendida/a descoberto). `null` quando o documento declara "-" (renda fixa
 * real onde "quantidade de cotas" não se aplica — comprovado no exemplar
 * real, nunca aproximado por 0/1).
 */
export function paraQuantidade(texto: string): number | null {
  const valor = normalizarTexto(texto)
  if (ehValorAusente(valor)) return null
  // Agrupamento brasileiro comprovado nas exportações ("1.175", "8.214,31872906").
  // Sem vírgula, um único grupo de três dígitos mantém essa convenção; "0.001" é decimal.
  if (/^-?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/.test(valor)) {
    return numeroFinito(Number(valor.replace(/\./g, '').replace(',', '.')), 'quantidade')
  }
  // Inteiros e decimais sem agrupamento, com separador explícito (ponto OU vírgula).
  if (/^-?\d+(?:[.,]\d+)?$/.test(valor)) {
    return numeroFinito(Number(valor.replace(',', '.')), 'quantidade')
  }
  throw new CampoInesperadoErrorAtivos(`quantidade em formato inesperado: "${valor}"`)
}

/** "2,86 %" -> 2.86; "-8,78 %" -> -8.78 (espaço antes do "%" — diferente da XP, que não tem espaço). */
export function paraPercentual(texto: string): number {
  const valor = normalizarTexto(texto)
  const match = /^(-?[\d.]+(?:,\d+)?)\s*%$/.exec(valor)
  if (!match) throw new CampoInesperadoErrorAtivos(`percentual em formato inesperado: "${valor}"`)
  return Number(match[1]!.replace(/\./g, '').replace(',', '.'))
}

/** `null` quando a célula está vazia (coluna opcional sem valor nesta linha) — nunca string vazia. */
export function paraTextoOuNull(texto: string): string | null {
  const valor = normalizarTexto(texto)
  return valor === '' ? null : valor
}

function numeroFinito(valor: number, nomeCampo: string): number {
  if (!Number.isFinite(valor)) throw new CampoInesperadoErrorAtivos(`${nomeCampo} numérico não finito`)
  return valor
}

/** Adapta células OOXML nativas ao mesmo contrato lógico do HTML existente. */
export function paraValorReaisCelula(valor: CelulaAtivos, nomeCampo: string): number | null {
  if (valor === null) return null
  if (typeof valor === 'number') return numeroFinito(valor, nomeCampo)
  return paraValorReais(valor)
}

export function paraQuantidadeCelula(valor: CelulaAtivos): number | null {
  if (valor === null) return null
  if (typeof valor === 'number') return numeroFinito(valor, 'quantidade')
  return paraQuantidade(valor)
}

/** OOXML armazena 2,86% como 0,0286; o contrato Ativos preserva pontos percentuais (2,86). */
export function paraPercentualCelula(valor: CelulaAtivos, percentualOoxml: boolean): number {
  if (typeof valor === 'number') return numeroFinito(valor, 'percentual') * (percentualOoxml ? 100 : 1)
  if (typeof valor === 'string') return paraPercentual(valor)
  throw new CampoInesperadoErrorAtivos('percentual ausente')
}

export function paraTextoCelulaOuNull(valor: CelulaAtivos, nomeCampo: string): string | null {
  if (valor === null) return null
  if (typeof valor !== 'string') throw new CampoInesperadoErrorAtivos(`${nomeCampo} textual em formato inesperado`)
  return paraTextoOuNull(valor)
}
