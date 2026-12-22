/**
 * Regra aprendida reaproveitável — quando uma
 * classificação manual é registrada para uma Posição sem cobertura
 * automática, ela vira um mapeamento reaproveitável por `IdentidadeAtivo`
 * (`app/domain/identidade-ativo.ts`), para qualquer posição futura com a
 * MESMA identidade — nunca por substring/nome comercial/similaridade.
 * Mesmo mecanismo de resolução exata já usado por `resolverCategoriaAtivo`
 * (`app/domain/mapeamento-categoria-ativo.ts`), aplicado a uma chave de
 * identidade diferente (forte vs. nome livre + origemTipo) em vez de uma
 * chave textual única. Módulo puro — sem acesso a banco; a persistência
 * (tabela, upsert por identidade, wiring em `corrigirClassificacao`/
 * `aplicarClassificacaoPatrimonialPorRegra`) é fatia futura, não esta.
 */
import { identidadesEquivalentes, type IdentidadeAtivo } from './identidade-ativo.js'

export interface RegraAprendidaClassificacaoPatrimonial {
  readonly id: number
  readonly identidade: IdentidadeAtivo
  readonly categoria: string
  readonly subcategoria: string
  readonly versao: number
}

export type ResultadoRegraAprendida =
  | { readonly tipo: 'sem_correspondencia' }
  | { readonly tipo: 'correspondencia_unica'; readonly categoria: string; readonly subcategoria: string; readonly regraId: number; readonly regraVersao: number }
  | { readonly tipo: 'conflito'; readonly candidatos: ReadonlyArray<{ readonly categoria: string; readonly subcategoria: string; readonly regraId: number }> }

function chaveAlvo(categoria: string, subcategoria: string): string {
  return `${categoria} ${subcategoria}`
}

/**
 * Resolve a regra aprendida aplicável a uma identidade, por igualdade
 * exata de `IdentidadeAtivo` (nunca fuzzy). Duas entradas apontando para o
 * MESMO alvo (categoria/subcategoria) nunca geram conflito — só alvos
 * DIFERENTES para a mesma identidade geram `conflito`, situação que não
 * deveria surgir em uso normal (uma nova correção manual substitui o
 * mapeamento anterior para a mesma chave) mas que este
 * resolver nunca decide sozinho quando ocorrer.
 */
export function resolverRegraAprendida(
  identidade: IdentidadeAtivo,
  regras: readonly RegraAprendidaClassificacaoPatrimonial[]
): ResultadoRegraAprendida {
  const correspondencias = regras.filter((r) => identidadesEquivalentes(r.identidade, identidade))
  if (correspondencias.length === 0) return { tipo: 'sem_correspondencia' }

  const porAlvo = new Map<string, RegraAprendidaClassificacaoPatrimonial>()
  for (const r of correspondencias) {
    const alvo = chaveAlvo(r.categoria, r.subcategoria)
    if (!porAlvo.has(alvo)) porAlvo.set(alvo, r)
  }

  if (porAlvo.size === 1) {
    const r = [...porAlvo.values()][0]!
    return { tipo: 'correspondencia_unica', categoria: r.categoria, subcategoria: r.subcategoria, regraId: r.id, regraVersao: r.versao }
  }
  return {
    tipo: 'conflito',
    candidatos: [...porAlvo.values()].map((r) => ({ categoria: r.categoria, subcategoria: r.subcategoria, regraId: r.id }))
  }
}

/**
 * Estado final de classificação patrimonial — os quatro estados
 * distintos do contrato, nunca confundidos entre si
 * manual direto na ocorrência, manual reaplicada automaticamente (regra
 * aprendida), cobertura automática (regra estrutural/BDI, resolvida fora
 * deste módulo e passada já pronta) e sem classificação identificada.
 * `falha_ingestao` é um quinto estado de nível de DOCUMENTO (não desta
 * posição — uma posição só existe para este resolver quando a ingestão já
 * teve sucesso), incluído aqui só para preservar o vocabulário completo do
 * contrato; o chamador nunca invoca este resolver para um documento que
 * falhou a extrair.
 */
export type EstadoClassificacaoPatrimonial =
  | { readonly estado: 'manual_ocorrencia'; readonly categoria: string; readonly subcategoria: string }
  | { readonly estado: 'manual_aprendida'; readonly categoria: string; readonly subcategoria: string; readonly regraId: number; readonly regraVersao: number }
  | { readonly estado: 'automatica'; readonly categoria: string; readonly subcategoria: string }
  | { readonly estado: 'sem_classificacao' }
  | { readonly estado: 'falha_ingestao' }

export interface EntradaResolucaoClassificacaoPatrimonial {
  /** Classificação manual já gravada nesta ocorrência (`origem: 'manual'` direto), quando existir. */
  readonly manualExistente: { readonly categoria: string; readonly subcategoria: string } | null
  /** `null` quando a posição não tem chave observada utilizável (nunca força identidade). */
  readonly identidade: IdentidadeAtivo | null
  readonly regrasAprendidas: readonly RegraAprendidaClassificacaoPatrimonial[]
  /** Resultado já resolvido por regra estrutural (Opções) ou BDI — fora do escopo deste módulo. */
  readonly resultadoAutomatico: { readonly categoria: string; readonly subcategoria: string } | null
  readonly falhaIngestao: boolean
}

/**
 * Combina os quatro estados na precedência vinculante
 * manual da ocorrência / regra manual aprendida > regra estrutural
 * comprovada > classificação BDI > sem classificação. Automática nunca
 * sobrescreve manual por CONSTRUÇÃO — os ramos de manual retornam antes de
 * qualquer verificação de `resultadoAutomatico`, nunca por convenção do
 * chamador. Conflito em regra aprendida nunca é decidido silenciosamente
 * aqui — cai para automática/sem classificação, igual a "sem correspondência".
 */
export function resolverEstadoClassificacaoPatrimonial(
  entrada: EntradaResolucaoClassificacaoPatrimonial
): EstadoClassificacaoPatrimonial {
  if (entrada.falhaIngestao) {
    return { estado: 'falha_ingestao' }
  }

  if (entrada.manualExistente) {
    return { estado: 'manual_ocorrencia', categoria: entrada.manualExistente.categoria, subcategoria: entrada.manualExistente.subcategoria }
  }

  if (entrada.identidade) {
    const regra = resolverRegraAprendida(entrada.identidade, entrada.regrasAprendidas)
    if (regra.tipo === 'correspondencia_unica') {
      return {
        estado: 'manual_aprendida',
        categoria: regra.categoria,
        subcategoria: regra.subcategoria,
        regraId: regra.regraId,
        regraVersao: regra.regraVersao
      }
    }
  }

  if (entrada.resultadoAutomatico) {
    return { estado: 'automatica', categoria: entrada.resultadoAutomatico.categoria, subcategoria: entrada.resultadoAutomatico.subcategoria }
  }

  return { estado: 'sem_classificacao' }
}
