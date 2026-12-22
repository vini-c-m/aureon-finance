import type { EstadoEscopoFatura } from './escopo-fatura.js'

/**
 * Elegibilidade da ESCOLHA HUMANA de um documento dentro de um grupo de faturas Itaú (mesma identidade e referência declarada).
 * Só existe para grupos com mais de um documento, todos avaliados (`equivalente`, `conteudo-distinto` ou `conflito`). Grupo com
 * qualquer documento `indeterminado` (dígitos parciais colidentes ou sem portador para corroborar) NUNCA é resolvido: falta um
 * identificador estável da fatura. Não escolhe nada sozinha, não copia nem apaga classificações e não filtra transações.
 */

export interface DocumentoParaEscolhaFatura {
  documentoFisicoId: string
  estado: EstadoEscopoFatura
  itensDigests: readonly string[]
}

export type MotivoNaoElegivelFatura = 'grupo-sem-escolha' | 'grupo-indeterminado' | 'documento-fora-do-grupo' | 'menor-conteudo'

function contar(digests: readonly string[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const d of digests) m.set(d, (m.get(d) ?? 0) + 1)
  return m
}

/** `a` está estritamente contido em `b` (todo item de `a` está em `b` e `b` tem itens a mais). */
export function estritamenteContido(a: readonly string[], b: readonly string[]): boolean {
  if (a.length >= b.length) return false
  const cb = contar(b)
  for (const [d, n] of contar(a)) if ((cb.get(d) ?? 0) < n) return false
  return true
}

const AVALIADOS: readonly EstadoEscopoFatura[] = ['equivalente', 'conteudo-distinto', 'conflito']

export function avaliarElegibilidadeEscolhaFatura(
  documentos: readonly DocumentoParaEscolhaFatura[],
  escolhidoId: string
): { elegivel: true } | { elegivel: false; motivo: MotivoNaoElegivelFatura } {
  if (documentos.length < 2) return { elegivel: false, motivo: 'grupo-sem-escolha' }
  if (!documentos.some((d) => d.documentoFisicoId === escolhidoId)) return { elegivel: false, motivo: 'documento-fora-do-grupo' }
  if (documentos.some((d) => !AVALIADOS.includes(d.estado))) return { elegivel: false, motivo: 'grupo-indeterminado' }
  const escolhido = documentos.find((d) => d.documentoFisicoId === escolhidoId)!
  // Escolher um documento com MENOS itens que outro tiraria compras dos totais de um futuro filtro: recusado (análogo à menor cobertura).
  if (documentos.some((d) => d.documentoFisicoId !== escolhidoId && estritamenteContido(escolhido.itensDigests, d.itensDigests))) {
    return { elegivel: false, motivo: 'menor-conteudo' }
  }
  return { elegivel: true }
}
