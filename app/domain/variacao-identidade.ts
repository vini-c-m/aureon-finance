import { normalizarIdentidade } from './pix-proprio.js'

/**
 * Variações de identidade — domínio puro. O usuário cadastra o nome que conhece ("CARLOS ALBERTO"); os bancos gravam o mesmo titular de
 * formas diferentes (nome mais completo, cortado numa largura fixa). O Aureon NUNCA presume que um nome que apenas COMEÇA igual é a mesma pessoa:
 * ele só PROPÕE o vínculo, com a evidência observada, e o usuário confirma, rejeita ou deixa pendente. Só uma variação CONFIRMADA entra como
 * identidade própria (igualdade exata contra o nome observado, como qualquer identidade).
 *
 * Quando uma variação é sugerida: o nome observado na contraparte de um PIX/TED começa, em fronteira de palavra, por uma identidade cadastrada
 * e é mais longo que ela ("CARLOS ALBERTO" → "CARLOS ALBERTO PEREIRA DE"). A identidade precisa ter pelo menos duas palavras — "CARLOS" sozinho
 * casaria com qualquer homônimo e nunca gera sugestão. Nome igual ao cadastrado (já reconhecido) não é sugestão. Nome de terceiro que só compartilha
 * o primeiro nome nunca é sugerido.
 */

export const MINIMO_PALAVRAS_IDENTIDADE = 2
export const MAXIMO_PALAVRAS_EXTRAS = 6

export interface ObservacaoContraparteNomeada {
  nomeNormalizado: string
  direcao: 'enviado' | 'recebido'
  origemTipo: string
  /** AAAA-MM do lançamento (competência já resolvida), ou `null`. */
  mes: string | null
}

export interface SugestaoVariacaoIdentidade {
  nomeNormalizado: string
  /** A identidade cadastrada da qual este nome é uma extensão. */
  identidadeRelacionada: string
  ocorrencias: number
  enviadas: number
  recebidas: number
  origens: string[]
  meses: string[]
  /** O emissor corta o nome numa largura fixa (Santander: 25): o nome visto pode ser parte de um nome maior. */
  possivelmenteCortado: boolean
}

export interface DecisaoVariacao {
  nomeNormalizado: string
  decisao: 'confirmada' | 'rejeitada'
  ocorrenciasNaDecisao: number
}

const palavras = (s: string): string[] => s.split(' ').filter((p) => p !== '')

/** Palavras do nome sem números nem símbolos: um nome de pessoa/empresa observado, não um texto qualquer. */
function ehNomeLimpo(nome: string): boolean {
  return /^[\p{L}][\p{L}' .-]*$/u.test(nome)
}

/** `nome` é uma extensão em fronteira de palavra da `identidade` (ambas normalizadas), e mais longa. */
export function ehExtensaoDaIdentidade(nome: string, identidade: string): boolean {
  if (palavras(identidade).length < MINIMO_PALAVRAS_IDENTIDADE) return false
  if (!nome.startsWith(`${identidade} `)) return false
  const extras = palavras(nome.slice(identidade.length))
  return extras.length >= 1 && extras.length <= MAXIMO_PALAVRAS_EXTRAS && ehNomeLimpo(nome)
}

/** Nova evidência = pelo menos o dobro das ocorrências vistas quando o usuário rejeitou (nunca insiste com a mesma evidência). */
export function haNovaEvidencia(ocorrenciasAgora: number, ocorrenciasNaRejeicao: number): boolean {
  return ocorrenciasAgora >= Math.max(2, ocorrenciasNaRejeicao * 2)
}

export function sugerirVariacoes(
  observacoes: readonly ObservacaoContraparteNomeada[],
  identidades: readonly string[],
  decisoes: readonly DecisaoVariacao[],
  larguraCorteConhecida = 25
): SugestaoVariacaoIdentidade[] {
  const proprias = [...new Set(identidades.map(normalizarIdentidade).filter((i) => i !== ''))]
  const jaTratadas = new Set(proprias)
  const decididas = new Map(decisoes.map((d) => [d.nomeNormalizado, d]))
  const porNome = new Map<string, { identidade: string; obs: ObservacaoContraparteNomeada[] }>()
  for (const o of observacoes) {
    const nome = normalizarIdentidade(o.nomeNormalizado)
    if (jaTratadas.has(nome)) continue
    // a mais específica (maior) das identidades da qual o nome é extensão
    const relacionada = proprias.filter((i) => ehExtensaoDaIdentidade(nome, i)).sort((a, b) => b.length - a.length)[0]
    if (relacionada === undefined) continue
    const atual = porNome.get(nome) ?? { identidade: relacionada, obs: [] }
    atual.obs.push(o)
    porNome.set(nome, atual)
  }
  const sugestoes: SugestaoVariacaoIdentidade[] = []
  for (const [nome, { identidade, obs }] of porNome) {
    const decisao = decididas.get(nome)
    if (decisao?.decisao === 'confirmada') continue
    if (decisao?.decisao === 'rejeitada' && !haNovaEvidencia(obs.length, decisao.ocorrenciasNaDecisao)) continue
    sugestoes.push({
      nomeNormalizado: nome,
      identidadeRelacionada: identidade,
      ocorrencias: obs.length,
      enviadas: obs.filter((o) => o.direcao === 'enviado').length,
      recebidas: obs.filter((o) => o.direcao === 'recebido').length,
      origens: [...new Set(obs.map((o) => o.origemTipo))].sort(),
      meses: [...new Set(obs.map((o) => o.mes).filter((m): m is string => m !== null))].sort(),
      possivelmenteCortado: nome.length === larguraCorteConhecida
    })
  }
  return sugestoes.sort((a, b) => b.ocorrencias - a.ocorrencias || a.nomeNormalizado.localeCompare(b.nomeNormalizado))
}

/** Uma variação só pode ser decidida se for uma extensão REAL de uma identidade cadastrada (nunca um texto arbitrário vindo da interface). */
export function variacaoValidaParaDecisao(nome: string, identidades: readonly string[]): boolean {
  const n = normalizarIdentidade(nome)
  return identidades.map(normalizarIdentidade).some((i) => ehExtensaoDaIdentidade(n, i))
}
