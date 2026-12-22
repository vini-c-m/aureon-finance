/**
 * Motor de correspondência — aplica só a semântica realmente
 * observada na TabRegras do usuário: palavra-chave → correspondência
 * textual explícita e determinística (substring, case-insensitive) contra
 * o texto observado de uma Transacao. Sem fuzzy matching, sem similaridade,
 * sem ML, sem heurística nova (tarefa F3-E §4).
 *
 * Zero correspondências válidas → não classifica. Uma única correspondência
 * válida (mesmo que várias regras apontem para o MESMO alvo
 * categoria/subcategoria) → pode ser aplicada deterministicamente.
 * Correspondências que apontam para alvos DISTINTOS → conflito; o sistema
 * nunca escolhe sozinho, sempre exige revisão humana.
 */

import { normalizarPalavraChave } from './taxonomia.js'

export interface RegraAtiva {
  id: number
  chaveNormalizada: string
  categoria: string
  subcategoria: string
  versao: number
}

export type ResultadoCorrespondencia =
  | { tipo: 'sem_correspondencia' }
  | { tipo: 'correspondencia_unica'; categoria: string; subcategoria: string; regraId: number; regraVersao: number }
  | { tipo: 'conflito'; candidatos: ReadonlyArray<{ categoria: string; subcategoria: string; regraId: number }> }

function chaveAlvo(categoria: string, subcategoria: string): string {
  return `${categoria} ${subcategoria}`
}

export function encontrarCorrespondencia(
  textoObservado: string,
  regrasAtivas: readonly RegraAtiva[]
): ResultadoCorrespondencia {
  // Mesma normalização de `chaveNormalizada` (trim + minúsculas + colapso de espaços internos) —
  // correção pós-demo: sem isto, uma regra correta com espaçamento de largura fixa (histórico do
  // usuário) nunca bate contra um texto real de espaço único, mesmo quando ambos representam a
  // mesma descrição.
  const textoNormalizado = normalizarPalavraChave(textoObservado)
  const correspondencias = regrasAtivas.filter(
    (regra) => regra.chaveNormalizada.length > 0 && textoNormalizado.includes(regra.chaveNormalizada)
  )

  if (correspondencias.length === 0) return { tipo: 'sem_correspondencia' }

  const alvosDistintos = new Map<string, RegraAtiva>()
  for (const regra of correspondencias) {
    const chave = chaveAlvo(regra.categoria, regra.subcategoria)
    if (!alvosDistintos.has(chave)) alvosDistintos.set(chave, regra)
  }

  if (alvosDistintos.size === 1) {
    const regra = [...alvosDistintos.values()][0]!
    return {
      tipo: 'correspondencia_unica',
      categoria: regra.categoria,
      subcategoria: regra.subcategoria,
      regraId: regra.id,
      regraVersao: regra.versao
    }
  }

  return {
    tipo: 'conflito',
    candidatos: [...alvosDistintos.values()].map((regra) => ({
      categoria: regra.categoria,
      subcategoria: regra.subcategoria,
      regraId: regra.id
    }))
  }
}
