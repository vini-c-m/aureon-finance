/**
 * Mapeamento Código Ativo/nome → Categoria/Subcategoria patrimonial (Fase
 * 4). Mesmo
 * mecanismo de `app/domain/mapeamento-emissor-c6.ts` (chave exata,
 * reconciliada contra a taxonomia real via `reconciliarRegras`), aplicado
 * a um domínio diferente — nunca compartilha tabela nem taxonomia com
 * Despesas/categoriaEmissor. Diferença deliberada: não existe aqui uma
 * lista hand-curated como `MAPEAMENTO_CATEGORIA_EMISSOR_C6` — o mapeamento
 * inteiro vem de "Banco de Dados Investimentos.xlsx"
 * (`app/ingestion/taxonomia-investimentos/extrair.ts`), planilha real do
 * usuário com 242 linhas, não uma curadoria manual sobre poucos valores
 * distintos.
 */

export interface MapeamentoAtivoAtivo {
  id: number
  chaveNormalizada: string
  categoria: string
  subcategoria: string
  versao: number
}

export type ResultadoMapeamentoAtivo =
  | { tipo: 'sem_correspondencia' }
  | { tipo: 'correspondencia_unica'; categoria: string; subcategoria: string; mapeamentoId: number; mapeamentoVersao: number }
  | { tipo: 'conflito'; candidatos: ReadonlyArray<{ categoria: string; subcategoria: string; mapeamentoId: number }> }

function chaveAlvo(categoria: string, subcategoria: string): string {
  return `${categoria} ${subcategoria}`
}

/**
 * Sufixo comprovado no formato "Ativos" (auditoria de saneamento pós-Fase
 * 4, corpus real Fev/Mar/Abr): marca posição encerrada/vendida
 * ("GGRC11 (vendido)"), nunca parte da identidade do ativo — o próprio
 * `RegistroExtraidoAtivo.ativo` preserva o sufixo tal como o documento
 * declara (evidência íntegra), mas a CHAVE usada para resolução de
 * Categoria/Subcategoria remove esse sufixo especificamente, nunca um
 * "contains"/prefixo genérico. Suporta variação de caixa (o texto já chega
 * normalizado para minúsculas antes desta checagem).
 */
const SUFIXO_POSICAO_ENCERRADA = ' (vendido)'

/**
 * Exportada para reaproveitamento por outras regras determinísticas que
 * precisem da MESMA chave normalizada (ex.: detecção de código de opção
 * B3 em `app/domain/opcoes.ts`) — nunca duplicar a lógica de remoção do
 * sufixo em outro lugar.
 */
export function normalizarChaveObservada(chaveObservada: string): string {
  const chave = chaveObservada.trim().toLowerCase()
  if (chave.endsWith(SUFIXO_POSICAO_ENCERRADA)) {
    return chave.slice(0, chave.length - SUFIXO_POSICAO_ENCERRADA.length).trim()
  }
  return chave
}

const dobrarTexto = (texto: string) => texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

/** Palavras mínimas do nome da posição para ser reconhecido como forma ABREVIADA de uma entrada do catálogo; e palavras mínimas de uma entrada do catálogo para ser reconhecida como INÍCIO do nome da posição. */
const MINIMO_PALAVRAS_POSICAO_ABREVIADA = 3
const MINIMO_PALAVRAS_ENTRADA_ESPECIFICA = 4

/**
 * Nome abreviado ou com sufixo a mais (S7): o catálogo do usuário guarda o nome de um fundo de um jeito e o documento traz o mesmo nome mais curto
 * ("Arca Grão Previdência Access" × "arca grao previdencia access fic fim") ou mais longo ("… Advisory FIP Multiest" × "… advisory"). Casa só por PALAVRAS INTEIRAS, do início, sem acento:
 *  - a) o nome da posição (>= 3 palavras) é o início de uma entrada mais longa; ou
 *  - b) uma entrada específica (>= 4 palavras) é o início do nome da posição, que tem palavras a mais.
 * Todas as entradas que casam precisam apontar para o MESMO par (senão é conflito: nada é classificado). Igualdade exata fica com `resolverCategoriaAtivo` — nunca fuzzy, nunca substring no meio.
 */
export function resolverCategoriaAtivoPorNomeAbreviado(chaveObservada: string | null, mapeamentosAtivos: readonly MapeamentoAtivoAtivo[]): ResultadoMapeamentoAtivo {
  if (chaveObservada === null) return { tipo: 'sem_correspondencia' }
  const posicao = dobrarTexto(normalizarChaveObservada(chaveObservada)).split(' ').filter((p) => p !== '')
  if (posicao.length < MINIMO_PALAVRAS_POSICAO_ABREVIADA) return { tipo: 'sem_correspondencia' }
  const iniciaCom = (longo: readonly string[], inicio: readonly string[]) => longo.length > inicio.length && inicio.every((p, i) => longo[i] === p)

  const correspondencias = mapeamentosAtivos.filter((m) => {
    const entrada = dobrarTexto(m.chaveNormalizada).split(' ').filter((p) => p !== '')
    if (iniciaCom(entrada, posicao)) return true
    return entrada.length >= MINIMO_PALAVRAS_ENTRADA_ESPECIFICA && iniciaCom(posicao, entrada)
  })
  if (correspondencias.length === 0) return { tipo: 'sem_correspondencia' }

  const porAlvo = new Map<string, MapeamentoAtivoAtivo>()
  for (const m of correspondencias) {
    const alvo = chaveAlvo(m.categoria, m.subcategoria)
    if (!porAlvo.has(alvo)) porAlvo.set(alvo, m)
  }
  if (porAlvo.size === 1) {
    const m = [...porAlvo.values()][0]!
    return { tipo: 'correspondencia_unica', categoria: m.categoria, subcategoria: m.subcategoria, mapeamentoId: m.id, mapeamentoVersao: m.versao }
  }
  return { tipo: 'conflito', candidatos: [...porAlvo.values()].map((m) => ({ categoria: m.categoria, subcategoria: m.subcategoria, mapeamentoId: m.id })) }
}

/**
 * Resolução por IGUALDADE exata (nunca substring/fuzzy) — Código Ativo e
 * nome de ativo são identificadores de vocabulário fechado por documento,
 * nunca texto livre onde "contém" faria sentido. `chaveObservada` é
 * normalizada (trim + lowercase + remoção do sufixo comprovado
 * " (vendido)") antes da comparação, mesmo princípio de
 * `resolverCategoriaEmissor`.
 */
export function resolverCategoriaAtivo(
  chaveObservada: string | null,
  mapeamentosAtivos: readonly MapeamentoAtivoAtivo[]
): ResultadoMapeamentoAtivo {
  if (chaveObservada === null) return { tipo: 'sem_correspondencia' }
  const chave = normalizarChaveObservada(chaveObservada)
  if (chave === '') return { tipo: 'sem_correspondencia' }

  const correspondencias = mapeamentosAtivos.filter((m) => m.chaveNormalizada === chave)
  if (correspondencias.length === 0) return { tipo: 'sem_correspondencia' }

  const porAlvo = new Map<string, MapeamentoAtivoAtivo>()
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
