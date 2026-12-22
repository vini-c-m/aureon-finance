import type { EntradaRegra } from './taxonomia.js'

/**
 * Mapeamento `categoriaEmissor` (C6 Fatura) → Categoria/Subcategoria: o CONTEÚDO do mapeamento é conhecimento de uma referência local
 * (configuração local, `ComplementoReferenciaLocal.mapeamentoCategoriaEmissor`) reconciliado em runtime contra a taxonomia real antes de
 * ativar — nunca embutido no código distribuído.
 */

export interface MapeamentoEmissorAtivo {
  id: number
  chaveNormalizada: string
  categoria: string
  subcategoria: string
  versao: number
}

export type ResultadoMapeamentoEmissor =
  | { tipo: 'sem_correspondencia' }
  | { tipo: 'correspondencia_unica'; categoria: string; subcategoria: string; mapeamentoId: number; mapeamentoVersao: number }
  | { tipo: 'conflito'; candidatos: ReadonlyArray<{ categoria: string; subcategoria: string; mapeamentoId: number }> }

function chaveAlvo(categoria: string, subcategoria: string): string {
  return `${categoria} ${subcategoria}`
}

/**
 * Resolução por IGUALDADE exata (nunca substring) — `categoriaEmissor` é
 * um valor de vocabulário fechado do emissor, não um texto livre onde
 * "contém" faria sentido (diferente de `encontrarCorrespondencia`, que
 * casa palavra-chave dentro de uma descrição inteira).
 */
export function resolverCategoriaEmissor(
  categoriaEmissor: string | null,
  mapeamentosAtivos: readonly MapeamentoEmissorAtivo[]
): ResultadoMapeamentoEmissor {
  if (categoriaEmissor === null) return { tipo: 'sem_correspondencia' }
  const chave = categoriaEmissor.trim().toLowerCase()
  if (chave === '') return { tipo: 'sem_correspondencia' }

  const correspondencias = mapeamentosAtivos.filter((m) => m.chaveNormalizada === chave)
  if (correspondencias.length === 0) return { tipo: 'sem_correspondencia' }

  const porAlvo = new Map<string, MapeamentoEmissorAtivo>()
  for (const m of correspondencias) {
    const alvo = chaveAlvo(m.categoria, m.subcategoria)
    if (!porAlvo.has(alvo)) porAlvo.set(alvo, m)
  }

  if (porAlvo.size === 1) {
    const m = [...porAlvo.values()][0]!
    return { tipo: 'correspondencia_unica', categoria: m.categoria, subcategoria: m.subcategoria, mapeamentoId: m.id, mapeamentoVersao: m.versao }
  }
  return {
    tipo: 'conflito',
    candidatos: [...porAlvo.values()].map((m) => ({ categoria: m.categoria, subcategoria: m.subcategoria, mapeamentoId: m.id }))
  }
}
