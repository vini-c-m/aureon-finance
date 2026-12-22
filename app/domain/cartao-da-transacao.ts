/**
 * Final do cartão, rótulo do portador e parcela de uma compra de fatura, lidos do que o PRÓPRIO documento traz (payload imutável).
 * Nunca o número completo do cartão: só os 4 últimos dígitos, quando o documento os imprime. O portador é só o primeiro nome observado (rótulo, não
 * identidade). Ausência = null (nunca inferido). Módulo puro; não é regra financeira.
 */
export interface CartaoDaTransacao {
  final4: string | null
  portador: string | null
  parcela: { atual: number; total: number } | null
}

const quatroFinais = (texto: unknown): string | null => {
  if (typeof texto !== 'string') return null
  const m = /(\d{4})\D*$/.exec(texto.trim())
  return m ? m[1]! : null
}

/** AUR-GEN-03: o cabeçalho de portador da fatura Itaú imprime "NOME (final 1234)". Só esse marcador explícito vale; sem ele, null (nunca inferido de outro bloco). */
const finalDoPortadorItau = (texto: unknown): string | null => {
  if (typeof texto !== 'string') return null
  const m = /\(\s*final\s*(\d{4})\s*\)/i.exec(texto)
  return m ? m[1]! : null
}

const primeiroNome = (texto: unknown): string | null => {
  if (typeof texto !== 'string') return null
  const nome = texto.trim().split(/\s+/)[0] ?? ''
  if (!/^[\p{L}]{2,}$/u.test(nome)) return null
  return nome.charAt(0).toUpperCase() + nome.slice(1).toLowerCase()
}

function parcelaDe(v: unknown): CartaoDaTransacao['parcela'] {
  if (typeof v !== 'object' || v === null) return null
  const p = v as { parcelaAtual?: unknown; totalParcelas?: unknown; tipo?: unknown }
  if (typeof p.parcelaAtual !== 'number' || typeof p.totalParcelas !== 'number' || p.totalParcelas < 2) return null
  return { atual: p.parcelaAtual, total: p.totalParcelas }
}

export function cartaoDaTransacao(origemTipo: string, payloadEntidade: Record<string, unknown>, payloadRegistro: Record<string, unknown> | null): CartaoDaTransacao | null {
  if (origemTipo === 'lancamento-fatura-santander') {
    return { final4: quatroFinais(payloadEntidade['cartaoObservado']), portador: primeiroNome(payloadEntidade['titularObservado']), parcela: parcelaDe(payloadEntidade['parcela']) }
  }
  if (origemTipo === 'lancamento-fatura-itau') {
    return { final4: finalDoPortadorItau(payloadEntidade['portadorObservado']), portador: primeiroNome(payloadEntidade['portadorObservado']), parcela: parcelaDe(payloadEntidade['parcela']) }
  }
  if (origemTipo === 'lancamento-fatura-c6') {
    return { final4: quatroFinais(payloadRegistro?.['finalCartao']), portador: null, parcela: parcelaDe(payloadEntidade['parcela']) }
  }
  return null
}
