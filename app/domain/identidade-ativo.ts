/**
 * Identidade do ativo para a classificação patrimonial manual com
 * aprendizado (F5, seção "Identidade do ativo — forte
 * vs. nome livre"). Decisão aprovada: nome livre é escopado por
 * `origemTipo` (o mesmo nome em fontes diferentes nunca é considerado
 * automaticamente o mesmo investimento); identificador forte (hoje: só
 * `codigoAtivo`/código B3, único caso com evidência de correspondência
 * entre fontes) pode ser compartilhado
 * entre fontes. Nunca generalizar identificador forte sem evidência
 * equivalente.
 */
import { normalizarChaveObservada } from './mapeamento-categoria-ativo.js'

export type IdentidadeAtivo =
  | { readonly tipo: 'forte'; readonly codigoNormalizado: string }
  | { readonly tipo: 'nomeLivre'; readonly nomeNormalizado: string; readonly origemTipo: string }

/**
 * `origemTipo`s cuja chave observada já é o código de negociação B3
 * (`codigoAtivo`, ver `extrairChaveClassificacaoPatrimonial` em
 * `app/persistence/repositorio-consulta.ts`) — único identificador forte
 * com evidência de correspondência entre fontes comprovada até hoje.
 * Qualquer `origemTipo` fora desta lista é tratado como nome livre.
 */
const ORIGENS_TIPO_IDENTIFICADOR_FORTE: ReadonlySet<string> = new Set(['posicao-btg', 'posicao-btg-renda-fixa'])

/**
 * `origemTipo`s cujo NOME de ativo é, quando tem o formato inteiro de um código de negociação B3, esse código (S6): a planilha Ativos lista ações e FIIs
 * pelo próprio ticker (evidência de correspondência com o BTG Ações pelo código, valor e quantidade:). Só vale para o nome INTEIRO no formato — nunca um código dentro de
 * um nome livre, e nunca para outras fontes sem a mesma evidência (XP, BTG Fundos).
 */
const ORIGENS_TIPO_NOME_PODE_SER_CODIGO: ReadonlySet<string> = new Set(['posicao-ativos'])

/** Formato inteiro de código de negociação B3 (quatro letras e um ou dois dígitos), já normalizado (minúsculo). */
export function ehCodigoNegociacaoB3(chaveNormalizada: string): boolean {
  return /^[a-z]{4}\d{1,2}$/.test(chaveNormalizada)
}

/**
 * Deriva a identidade do ativo a partir da chave observada (Código
 * Ativo/nome, já normalizada pela mesma regra segura de
 * `resolverCategoriaAtivo` — trim, casefold, remoção do sufixo
 * `" (vendido)"`) e do `origemTipo` que a produziu. Nunca reconhece um código B3 embutido
 * dentro de um nome livre — só o nome INTEIRO no formato de código, e só para a planilha Ativos (S6); o resto segue o `origemTipo` de origem.
 */
export function identificarAtivo(chaveObservada: string, origemTipo: string): IdentidadeAtivo {
  const chave = normalizarChaveObservada(chaveObservada)
  if (ORIGENS_TIPO_IDENTIFICADOR_FORTE.has(origemTipo) || (ORIGENS_TIPO_NOME_PODE_SER_CODIGO.has(origemTipo) && ehCodigoNegociacaoB3(chave))) {
    return { tipo: 'forte', codigoNormalizado: chave }
  }
  return { tipo: 'nomeLivre', nomeNormalizado: chave, origemTipo }
}

function ehNomeLivreDeCodigoDeAtivos(i: { origemTipo: string; nomeNormalizado: string }): boolean {
  return ORIGENS_TIPO_NOME_PODE_SER_CODIGO.has(i.origemTipo) && ehCodigoNegociacaoB3(i.nomeNormalizado)
}

/**
 * Igualdade de identidade — nunca fuzzy. Identificador forte compara só o
 * código normalizado (compartilhado entre fontes, por desenho). Nome livre
 * exige nome normalizado E `origemTipo` idênticos — normalização de texto
 * nunca cria equivalência entre `origemTipo`s diferentes.
 */
export function identidadesEquivalentes(a: IdentidadeAtivo, b: IdentidadeAtivo): boolean {
  // Regra aprendida ANTES da S6 para um nome de Ativos no formato de código ficou gravada como nome livre; é o mesmo ativo do código (preserva a decisão da pessoa).
  if (a.tipo === 'forte' && b.tipo === 'nomeLivre') return ehNomeLivreDeCodigoDeAtivos(b) && b.nomeNormalizado === a.codigoNormalizado
  if (a.tipo === 'nomeLivre' && b.tipo === 'forte') return ehNomeLivreDeCodigoDeAtivos(a) && a.nomeNormalizado === b.codigoNormalizado
  if (a.tipo !== b.tipo) return false
  if (a.tipo === 'forte' && b.tipo === 'forte') return a.codigoNormalizado === b.codigoNormalizado
  if (a.tipo === 'nomeLivre' && b.tipo === 'nomeLivre') {
    return a.nomeNormalizado === b.nomeNormalizado && a.origemTipo === b.origemTipo
  }
  return false
}
