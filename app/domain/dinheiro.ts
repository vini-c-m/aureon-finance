/**
 * Representação monetária canônica exata: inteiro de centavos.
 * Substitui `number`/IEEE-754 fracionário como forma de PERSISTIR/comparar
 * dinheiro nas entidades definitivas — inteiros até 2^53 são exatos em
 * JS/SQLite/JSON, então nunca há erro de ponto flutuante em soma/round-trip.
 * `RegistroExtraido`/Proposta continuam com `number` fracionário
 * inalterado — a conversão acontece só na fronteira de promoção (§1/§ ponto
 * "não converter legado silenciosamente"), validada, nunca em massa.
 */

export class ValorMonetarioInvalidoError extends Error {}

export interface Dinheiro {
  readonly centavos: number
}

/**
 * Converte um `number` fracionário existente (Proposta) para centavos
 * exatos. `toFixed(2)` faz o arredondamento decimal correto (garantido
 * pela spec de JS) antes de qualquer conversão para inteiro — nunca
 * multiplica o float diretamente por 100. Rejeita valores cuja diferença
 * para o centavo mais próximo exceda ruído de ponto flutuante plausível
 * (não é uma correção silenciosa de dado genuinamente impreciso).
 */
export function paraDinheiro(valorDecimal: number): Dinheiro {
  if (!Number.isFinite(valorDecimal)) {
    throw new ValorMonetarioInvalidoError(`valor monetário não finito: ${valorDecimal}`)
  }
  const textoFixo = valorDecimal.toFixed(2)
  if (Math.abs(Number(textoFixo) - valorDecimal) > 0.005) {
    throw new ValorMonetarioInvalidoError(`valor monetário com precisão além de centavos: ${valorDecimal}`)
  }
  return dinheiroDeTextoDecimal(textoFixo)
}

/** Parse de string decimal exata (ex.: "0.10", "-50.50") — nunca passa por multiplicação de float. */
export function dinheiroDeTextoDecimal(texto: string): Dinheiro {
  const match = /^(-?)(\d+)\.(\d{2})$/.exec(texto.trim())
  if (!match) {
    throw new ValorMonetarioInvalidoError(`formato de valor monetário inválido: "${texto}"`)
  }
  const [, sinal, inteiro, centavosStr] = match
  const centavos = Number(inteiro) * 100 + Number(centavosStr)
  return { centavos: sinal === '-' ? -centavos : centavos }
}

export function paraNumero(dinheiro: Dinheiro): number {
  return dinheiro.centavos / 100
}

/**
 * Preço UNITÁRIO (cotação, preço médio, preço de aquisição...) — pós-homologação 2027. Total/saldo continuam exigindo centavos exatos (`paraDinheiro`); preço unitário
 * pode ter meio centavo no documento (ex.: 54,265) e isso NÃO pode impedir a posição de entrar. Representável em centavos: idêntico a hoje (`centavos`, sem campo extra).
 * Não representável: `centavos: null` e a forma decimal EXATA observada em `exato` (nunca arredondada, nunca usada em conta).
 */
export function precoUnitarioParaPayload(valorDecimal: number): { centavos: number | null; exato: string | null } {
  if (!Number.isFinite(valorDecimal)) throw new Error('preço unitário inválido (não finito)')
  try {
    return { centavos: paraDinheiro(valorDecimal).centavos, exato: null }
  } catch {
    const texto = String(valorDecimal)
    if (!/^-?\d+(\.\d+)?$/.test(texto)) throw new Error('preço unitário inválido (notação não decimal)')
    return { centavos: null, exato: texto }
  }
}

/** Formatação de leitura: centavos quando existem; senão a forma exata (decimal com ponto, como o resto do contrato IPC). */
export function formatarPrecoUnitario(centavos: number | null | undefined, exato: string | null | undefined): string | null {
  if (typeof centavos === 'number') return formatarDinheiro({ centavos })
  return typeof exato === 'string' && exato.length > 0 ? exato : null
}

export function formatarDinheiro(dinheiro: Dinheiro): string {
  const sinal = dinheiro.centavos < 0 ? '-' : ''
  const absoluto = Math.abs(dinheiro.centavos)
  const reais = Math.floor(absoluto / 100)
  const centavos = absoluto % 100
  return `${sinal}${reais}.${String(centavos).padStart(2, '0')}`
}

export function somarDinheiro(a: Dinheiro, b: Dinheiro): Dinheiro {
  return { centavos: a.centavos + b.centavos }
}

export type DirecaoObservada = 'entrada' | 'saida'

/**
 * Direção observável de uma Transacao (organização
 * financeira): puro sinal do valor já persistido, nunca uma inferência —
 * `valor_principal_centavos` é sempre "entrada positiva, saída negativa"
 * por construção em todos os formatos. Zero-valor conta como
 * entrada por convenção (nunca observado nos formatos atuais).
 */
export function determinarDirecaoObservada(centavos: number): DirecaoObservada {
  return centavos < 0 ? 'saida' : 'entrada'
}
