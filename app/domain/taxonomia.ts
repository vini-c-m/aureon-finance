/**
 * Taxonomia Categoria/Subcategoria — referência de domínio do
 * usuário (Plano de Contas), nunca hardcoded no código
 * (já registrava isso como
 * pendente). Reconciliação de TabRegras contra essa taxonomia é
 * determinística: sem fuzzy matching, sem similaridade, sem heurística
 * nova — só igualdade literal (após trim) de `categoria`/`subcategoria`.
 */

export interface EntradaTaxonomia {
  categoria: string
  subcategoria: string
}

export interface EntradaRegra {
  palavraChave: string
  categoria: string
  subcategoria: string
}

export type EstadoRegra = 'ativa' | 'necessita_revisao'

/**
 * Motivo de revisão — os quatro tipos originais observados na auditoria
 * (tarefa F3-E §2): placeholder humano ("Analisar"), categoria
 * inteira fora do Plano, par categoria/subcategoria divergente (grafia
 * inconsistente ou subcategoria na categoria errada) e keyword que aponta
 * para mais de um alvo distinto dentro da própria TabRegras. Mais
 * `contraparte_divergente` (correção pós-demo, auditoria "Pagamento de
 * Cartões"/"Mesada de Fulano R$60.000"): keyword mais curta é substring de
 * outra keyword ativa que aponta para alvo diferente — mesmo tipo de
 * conflito do `keyword_conflitante`, só que entre chaves textualmente
 * distintas que ainda assim casariam com a MESMA Transacao real (ver
 * `encontrarCorrespondencia`, que usa substring nos dois sentidos).
 */
export type MotivoRevisao =
  | 'placeholder'
  | 'categoria_fora_do_plano'
  | 'subcategoria_fora_do_plano'
  | 'keyword_conflitante'
  | 'contraparte_divergente'

export interface RegraReconciliada {
  chaveNormalizada: string
  palavraChave: string
  categoria: string
  subcategoria: string
  estado: EstadoRegra
  motivoRevisao: MotivoRevisao | null
}

/** Placeholders humanos conhecidos — nunca uma categoria/subcategoria real (tarefa F3-E §2). */
const PLACEHOLDERS = new Set(['analisar'])

/**
 * Trim + minúsculas + colapso de espaços internos (correção pós-demo, auditoria "TIM"): o
 * histórico classificado do usuário traz descrições de largura fixa com múltiplos espaços entre o
 * meio observado e a contraparte (ex.: "PIX ENVIADO                        Tim S A"), enquanto o
 * texto real observado num documento como o Santander chega com espaço único ("PIX ENVIADO Tim S
 * A"). Sem colapsar, as duas nunca se equivalem por substring — a mesma regra do usuário, já
 * correta e suficiente, ficava permanentemente inerte contra qualquer documento de espaçamento
 * diferente. Nunca casefold/accent-fold de categoria/subcategoria (ver docstring da função
 * acima) — só a PALAVRA-CHAVE (texto observado) é normalizada assim.
 */
export function normalizarPalavraChave(valor: string): string {
  return valor.trim().toLowerCase().replace(/\s+/g, ' ')
}

function ehPlaceholder(valor: string): boolean {
  return PLACEHOLDERS.has(valor.trim().toLowerCase())
}

function chaveAlvo(categoria: string, subcategoria: string): string {
  return `${categoria} ${subcategoria}`
}

/**
 * Reconcilia entradas de TabRegras contra a taxonomia (Plano de Contas) já
 * conhecida. Determinístico e puro — mesma entrada sempre produz o mesmo
 * resultado, nenhuma normalização além de trim (nunca casefold/accent-fold
 * de categoria/subcategoria, que mascararia divergência real do usuário).
 *
 * Ordem de checagem por linha: placeholder → categoria fora do Plano →
 * par fora do Plano → (tentativamente) ativa. Depois, uma segunda
 * passada agrupa por `chaveNormalizada` e rebaixa para
 * `keyword_conflitante` qualquer grupo cujas linhas ainda ativas apontem
 * para mais de um alvo (categoria, subcategoria) distinto — "múltiplos
 * matches conflitantes" nunca decidido sozinho pelo sistema.
 *
 * Terceira passada (correção pós-demo — "mesma contraparte, finalidade
 * diferente", ver docs da auditoria): restrita a `contrapartesSensiveis`
 * (correção de regressão — a versão original comparava TODAS as chaves
 * ativas entre si por substring e derrubava em massa keywords de merchant
 * legítimas — ex.: "uber", "carrefour", "atacadao" — só por coincidência
 * textual com uma linha não relacionada do histórico. Uma chave só entra na comparação de
 * contenção quando ELA MESMA está na lista curada — nunca qualquer chave
 * ativa por padrão. Quando uma chave sensível e outra chave (sensível ou
 * não) são TEXTUALMENTE DISTINTAS, uma é substring da outra (nos dois
 * sentidos, mesma semântica de `encontrarCorrespondencia`) e apontam para
 * alvos diferentes, ambas viram `necessita_revisao`/`contraparte_divergente`
 * — porque a chave sensível (tipicamente um nome de contraparte isolado) vai
 * casar em produção com QUALQUER texto que contenha ou seja contido por ela,
 * mesmo que as duas nunca fossem comparadas na passada anterior por terem
 * strings diferentes. "Mesma pessoa" não implica "mesma finalidade": uma
 * regra aprendida a partir de contraparte não pode generalizar
 * silenciosamente para toda transação futura que mencione o mesmo nome
 * quando o próprio histórico do usuário já mostra mais de um desfecho real
 * para essa contraparte — mesmo princípio de C4 (divergência bloqueia, nunca
 * é resolvida por maioria). A lista em si é decisão humana explícita, nunca
 * hardcoded em código/comentário/teste (nome real de pessoa — dado sensível
 * do usuário): vem de armazenamento local seguro (DPAPI
 * `app/secrets/contrapartes-sensiveis-dev.ts`), nunca inferida por formato
 * de nome, contagem de colisões ou qualquer heurística/fuzzy nova.
 *
 * Linhas idênticas (mesma chave normalizada + mesmo alvo) colapsam em uma
 * só — import idempotente nunca duplica regra real do usuário.
 */
export function reconciliarRegras(
  entradas: readonly EntradaRegra[],
  taxonomia: readonly EntradaTaxonomia[],
  /** Decisão humana explícita — nunca inferida. Vazio por padrão: sem lista, a 3ª passada não roda. */
  contrapartesSensiveis: readonly string[] = []
): RegraReconciliada[] {
  const categoriasValidas = new Set(taxonomia.map((t) => t.categoria.trim()))
  const paresValidos = new Set(taxonomia.map((t) => chaveAlvo(t.categoria.trim(), t.subcategoria.trim())))

  const reconciliadas: RegraReconciliada[] = entradas.map((entrada) => {
    const categoria = entrada.categoria.trim()
    const subcategoria = entrada.subcategoria.trim()
    const palavraChave = entrada.palavraChave.trim()
    const chaveNormalizada = normalizarPalavraChave(palavraChave)

    if (ehPlaceholder(categoria) || ehPlaceholder(subcategoria)) {
      return { chaveNormalizada, palavraChave, categoria, subcategoria, estado: 'necessita_revisao', motivoRevisao: 'placeholder' }
    }
    if (!categoriasValidas.has(categoria)) {
      return { chaveNormalizada, palavraChave, categoria, subcategoria, estado: 'necessita_revisao', motivoRevisao: 'categoria_fora_do_plano' }
    }
    if (!paresValidos.has(chaveAlvo(categoria, subcategoria))) {
      return { chaveNormalizada, palavraChave, categoria, subcategoria, estado: 'necessita_revisao', motivoRevisao: 'subcategoria_fora_do_plano' }
    }
    return { chaveNormalizada, palavraChave, categoria, subcategoria, estado: 'ativa', motivoRevisao: null }
  })

  const porChaveEAlvo = new Map<string, RegraReconciliada>()
  for (const regra of reconciliadas) {
    const chave = `${regra.chaveNormalizada} ${chaveAlvo(regra.categoria, regra.subcategoria)}`
    if (!porChaveEAlvo.has(chave)) porChaveEAlvo.set(chave, regra)
  }
  const deduplicadas = [...porChaveEAlvo.values()]

  const alvosPorChaveAtiva = new Map<string, Set<string>>()
  for (const regra of deduplicadas) {
    if (regra.estado !== 'ativa') continue
    if (!alvosPorChaveAtiva.has(regra.chaveNormalizada)) alvosPorChaveAtiva.set(regra.chaveNormalizada, new Set())
    alvosPorChaveAtiva.get(regra.chaveNormalizada)!.add(chaveAlvo(regra.categoria, regra.subcategoria))
  }
  const chavesConflitantes = new Set(
    [...alvosPorChaveAtiva.entries()].filter(([, alvos]) => alvos.size > 1).map(([chave]) => chave)
  )

  // Terceira passada (correção pós-demo): evidência de divergência considera TODA entrada
  // reconciliada — inclusive as já rebaixadas por outro motivo (ex.: `categoria_fora_do_plano`) —
  // exceto placeholder ("Analisar" não é uma finalidade real, não conta como alvo concorrente.
  // Auditoria real mostrou o caso motivador (contraparte sensível configurada localmente, ver
  // `app/secrets/contrapartes-sensiveis-dev.ts`): a maioria dos registros de histórico que discordam
  // da regra curta usa uma categoria com erro de grafia
  // ("Pagamentos e Transferências", fora do Plano) — se essa evidência fosse ignorada só por já
  // estar `necessita_revisao` por outro motivo, a divergência real passaria despercebida e a
  // regra curta permaneceria ativa sem justificativa suficiente.
  const alvosPorChaveTodas = new Map<string, Set<string>>()
  for (const regra of deduplicadas) {
    if (regra.motivoRevisao === 'placeholder') continue
    if (!alvosPorChaveTodas.has(regra.chaveNormalizada)) alvosPorChaveTodas.set(regra.chaveNormalizada, new Set())
    alvosPorChaveTodas.get(regra.chaveNormalizada)!.add(chaveAlvo(regra.categoria, regra.subcategoria))
  }
  const chavesTodas = [...alvosPorChaveTodas.keys()]
  const sensiveis = new Set(contrapartesSensiveis)
  const chavesContraparteDivergente = new Set<string>()
  for (let i = 0; i < chavesTodas.length; i++) {
    const chaveA = chavesTodas[i]!
    if (chaveA.length === 0) continue
    const alvosA = alvosPorChaveTodas.get(chaveA)!
    for (let j = i + 1; j < chavesTodas.length; j++) {
      const chaveB = chavesTodas[j]!
      if (chaveB.length === 0) continue
      // Só compara contenção quando pelo menos um lado é uma contraparte sensível conhecida —
      // nunca todas as chaves entre si (isso é o que causava a queda em massa de merchants legítimos).
      if (!sensiveis.has(chaveA) && !sensiveis.has(chaveB)) continue
      if (!chaveA.includes(chaveB) && !chaveB.includes(chaveA)) continue
      const alvosB = alvosPorChaveTodas.get(chaveB)!
      const divergem = [...alvosA].some((alvo) => !alvosB.has(alvo)) || [...alvosB].some((alvo) => !alvosA.has(alvo))
      if (divergem) {
        chavesContraparteDivergente.add(chaveA)
        chavesContraparteDivergente.add(chaveB)
      }
    }
  }

  return deduplicadas.map((regra) => {
    if (regra.estado !== 'ativa') return regra
    if (chavesConflitantes.has(regra.chaveNormalizada)) {
      return { ...regra, estado: 'necessita_revisao' as const, motivoRevisao: 'keyword_conflitante' as const }
    }
    if (chavesContraparteDivergente.has(regra.chaveNormalizada)) {
      return { ...regra, estado: 'necessita_revisao' as const, motivoRevisao: 'contraparte_divergente' as const }
    }
    return regra
  })
}
