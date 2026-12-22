import { createHmac } from 'node:crypto'

/**
 * Escopo e vigência das faturas de cartão (C6 e Itaú) — contrato PRÓPRIO, não uma extensão do escopo de extrato:
 * uma fatura NÃO tem a cobertura de um extrato (não declara um intervalo de dias nem um mês de competência), e o que cada
 * instituição declara é diferente (evidência auditada).
 *
 * Este módulo é puro (só HMAC com a chave da instalação). Nada aqui decide mês, competência, parcela nem número
 * financeiro: o escopo só descreve QUAL fatura o documento é (identidade + referência declarada) e como o conteúdo se
 * relaciona com outros documentos da MESMA identidade e referência. Nenhuma leitura financeira usa isto.
 */

/**
 * Bump para 2 (achado de auditori): a partir daqui, `secoesNaoExtraidas` é preenchido de verdade pela
 * extração (nunca `[]` por omissão do código) — `contrato_versao` persistido por documento é o único jeito
 * confiável de diferenciar "genuinamente sem seções não extraídas" (contrato >= 2) de "escopo registrado
 * antes desta evidência existir, real valor desconhecido" (contrato < 2, sempre `[]` só pelo DEFAULT da
 * coluna, nunca uma confirmação).
 */
export const VERSAO_CONTRATO_ESCOPO_FATURA = 2

export type InstituicaoFatura = 'c6' | 'itau'

/** Quão bem o documento prova um campo: `explicita` (dito pelo documento), `parcial` (dito pela metade), `ambigua` (contraditório/repetido) ou `ausente`. Nunca há `inferida`: inferência não é prova. */
export type EvidenciaCampoFatura = 'explicita' | 'parcial' | 'ambigua' | 'ausente'

/**
 * - `registrado`: identidade e referência comprovadas, ainda não avaliado contra outros documentos;
 * - `unico` | `equivalente` | `conteudo-distinto` | `conflito`: resultado da avaliação do GRUPO (identidade + referência).
 *   Nenhum estado significa "vigente": nenhum vencedor é escolhido;
 * - `indeterminado`: o documento não prova identidade ou referência suficiente — nunca avaliado, nunca deduplicado;
 * - `bloqueado`: o documento traz evidência ambígua ou contraditória (ex.: duas datas de emissão) — nunca avaliado.
 */
export type EstadoEscopoFatura = 'registrado' | 'unico' | 'equivalente' | 'conteudo-distinto' | 'conflito' | 'indeterminado' | 'bloqueado'

export type MotivoEscopoFatura =
  // indeterminado: o documento não prova o suficiente
  | 'periodo-sem-ano'
  | 'periodo-ausente'
  | 'identidade-ausente'
  // bloqueado: o documento traz evidência ambígua ou contraditória
  | 'emissao-ambigua'
  | 'vencimento-ambiguo'
  | 'datas-incoerentes'
  | 'cartao-ambiguo'
  | 'cartao-ilegivel'
  | 'sem-lancamentos'
  | 'falha-extracao'
  // indeterminado por identidade PARCIAL: os dígitos parciais do cartão não bastam para juntar documentos
  | 'identidade-colidente'
  | 'identidade-insuficiente'
  // avaliação do grupo
  | 'mesmo-conteudo'
  | 'contido-em-outro'
  | 'divergencia-no-conteudo'

/** Escopo extraído do documento, ainda com o material bruto de identidade (só em memória, até virar HMAC). */
export interface EscopoFaturaExtraido {
  instituicao: InstituicaoFatura
  estado: 'registrado' | 'indeterminado' | 'bloqueado'
  motivo: MotivoEscopoFatura | null
  identidadeEvidencia: EvidenciaCampoFatura
  periodoEvidencia: EvidenciaCampoFatura
  /** Tipo da referência declarada (hoje só o vencimento explícito do Itaú); `null` quando não há. */
  periodoTipo: 'vencimento' | null
  /** ISO da referência declarada (com ano). `null` quando o documento não a declara por inteiro. */
  periodoReferencia: string | null
  /** Referência DECLARADA pela metade (ex.: nome da aba C6 "dd de mês", sem ano): `MM-DD`. Evidência informativa, nunca competência. */
  periodoParcial: string | null
  /** Data de emissão declarada (ISO) — evidência informativa: NUNCA critério de escolha nem de ordenação. */
  emissaoDeclarada: string | null
  itensQuantidade: number
  itensTotalCentavos: number
  /** Material bruto de identidade do cartão (ex.: "1234" para C6; "1234.5678" para Itaú): em memória, vira HMAC. */
  cartoesBrutos: readonly string[]
  /** Finais dos portadores observados nos lançamentos (Itaú): corroboram a identidade parcial do cartão; em memória, viram HMAC. */
  portadoresBrutos: readonly string[]
  /** Material por item para o multiconjunto de conteúdo (só quando a referência é comprovada). */
  itensMaterial: readonly string[] | null
  /**
   * Achado de auditori (só Itaú; sempre `` para C6, que não tem este conceito): seções da fatura
   * reconhecidas estruturalmente mas FORA do escopo extraído nesta fatia (`'internacional'`/`'produtosServicos'`)
   * que este documento REALMENTE contém — nunca valor/contagem, só quais seções existem. Persistido para a UI
   * declarar cobertura sem reabrir o PDF; nunca inferido pelo tamanho de nenhuma diferença numérica.
   */
  secoesNaoExtraidas: readonly ('internacional' | 'produtosServicos')[]
}

/** O que é persistido: nenhum identificador em claro, nenhum texto de item. */
export interface EscopoFaturaPersistivel {
  instituicao: InstituicaoFatura
  estado: 'registrado' | 'indeterminado' | 'bloqueado'
  motivo: MotivoEscopoFatura | null
  identidadeEvidencia: EvidenciaCampoFatura
  periodoEvidencia: EvidenciaCampoFatura
  periodoTipo: 'vencimento' | null
  periodoReferencia: string | null
  periodoParcial: string | null
  emissaoDeclarada: string | null
  itensQuantidade: number
  itensTotalCentavos: number
  /** HMAC opaco da identidade do documento (`null` quando a identidade não é comprovada). */
  identidadeId: string | null
  /** HMAC opaco de cada cartão observado (ordenado). */
  cartoesIds: readonly string[]
  /** HMAC opaco de cada final de portador observado (ordenado). */
  portadoresIds: readonly string[]
  /** HMAC (truncado) de cada item, ordenado — multiconjunto de conteúdo; `null` quando o documento não será avaliado. */
  itensDigests: readonly string[] | null
  /** Mesma evidência de `EscopoFaturaExtraido.secoesNaoExtraidas` — nunca identidade, nunca precisa de HMAC. */
  secoesNaoExtraidas: readonly ('internacional' | 'produtosServicos')[]
}

function hmac(chave: Uint8Array, material: string): string {
  return createHmac('sha256', Buffer.from(chave)).update(material).digest('hex')
}

/** Identificador opaco de UM cartão (namespace por instituição): último/primeiro material em claro nunca é persistido. */
export function derivarCartaoIdFatura(chave: Uint8Array, instituicao: InstituicaoFatura, material: string): string {
  return hmac(chave, `${instituicao}-fatura-cartao|${material}`)
}

/** Digest de um item da fatura (HMAC truncado a 32 hex): só compara documentos DA MESMA identidade e referência. */
export function derivarItemDigestFatura(chave: Uint8Array, instituicao: InstituicaoFatura, material: string): string {
  return hmac(chave, `${instituicao}-fatura-item|${material}`).slice(0, 32)
}

export function paraEscopoFaturaPersistivel(e: EscopoFaturaExtraido, chave: Uint8Array): EscopoFaturaPersistivel {
  const cartoesIds = [...new Set(e.cartoesBrutos.map((c) => derivarCartaoIdFatura(chave, e.instituicao, c)))].sort()
  // Identidade do documento: só quando o documento prova UM cartão de forma explícita (Itaú). C6 traz só os quatro últimos
  // dígitos por linha — evidência parcial, insuficiente para identificar uma fatura (identidadeId permanece nulo).
  const identidadeId = e.identidadeEvidencia === 'explicita' && cartoesIds.length === 1 ? cartoesIds[0]! : null
  const portadoresIds = [...new Set(e.portadoresBrutos.map((c) => hmac(chave, `${e.instituicao}-fatura-portador|${c}`)))].sort()
  const itensDigests = e.itensMaterial === null ? null : e.itensMaterial.map((m) => derivarItemDigestFatura(chave, e.instituicao, m)).sort()
  return {
    instituicao: e.instituicao,
    estado: e.estado,
    motivo: e.motivo,
    identidadeEvidencia: e.identidadeEvidencia,
    periodoEvidencia: e.periodoEvidencia,
    periodoTipo: e.periodoTipo,
    periodoReferencia: e.periodoReferencia,
    periodoParcial: e.periodoParcial,
    emissaoDeclarada: e.emissaoDeclarada,
    itensQuantidade: e.itensQuantidade,
    itensTotalCentavos: e.itensTotalCentavos,
    identidadeId,
    cartoesIds,
    portadoresIds,
    itensDigests,
    secoesNaoExtraidas: e.secoesNaoExtraidas
  }
}

// ---------- avaliação do grupo (identidade + referência) ----------

export type RelacaoFaturas = 'equivalente' | 'contido' | 'conflito'

function contar(digests: readonly string[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const d of digests) m.set(d, (m.get(d) ?? 0) + 1)
  return m
}

function contidoEm(menor: Map<string, number>, maior: Map<string, number>): boolean {
  for (const [d, n] of menor) if ((maior.get(d) ?? 0) < n) return false
  return true
}

/**
 * Relação entre o conteúdo de dois documentos da MESMA identidade e referência, por multiconjunto (dois itens iguais
 * legítimos são dois itens; nunca há deduplicação por descrição, data ou valor):
 * - `equivalente`: multiconjuntos iguais;
 * - `contido`: um está inteiramente dentro do outro (o outro tem itens a mais);
 * - `conflito`: cada um tem itens que o outro não tem.
 * Simétrica: não depende da ordem dos argumentos.
 */
export function relacionarFaturas(a: readonly string[], b: readonly string[]): RelacaoFaturas {
  const ca = contar(a)
  const cb = contar(b)
  const aEmB = contidoEm(ca, cb)
  const bEmA = contidoEm(cb, ca)
  if (aEmB && bEmA) return 'equivalente'
  if (aEmB || bEmA) return 'contido'
  return 'conflito'
}

export interface DocumentoDoGrupoFatura {
  documentoFisicoId: string
  itensDigests: readonly string[]
  /** Finais de portadores (HMAC) observados no documento; corroboram a identidade parcial do cartão. */
  portadoresIds?: readonly string[]
}

export interface AvaliacaoDocumentoFatura {
  estado: 'unico' | 'equivalente' | 'conteudo-distinto' | 'conflito' | 'indeterminado'
  motivo: MotivoEscopoFatura | null
  /** Relação com cada OUTRO documento do grupo (ordenada por id; ids são hashes de bytes já usados como identidade documental). */
  relacoes: { documentoFisicoId: string; relacao: RelacaoFaturas }[]
}

/**
 * Avalia um grupo (mesma identidade e mesma referência declarada). É função do CONJUNTO: não depende da ordem de
 * importação, do nome do arquivo, da data de emissão nem do hash dos bytes (os ids só ordenam a saída). Nenhum documento
 * é escolhido como vigente.
 * - um documento: `unico`;
 * - todos equivalentes: `equivalente` (todos);
 * - algum par em conflito: `conflito` em TODOS (nenhum lado é privilegiado, como no Santander);
 * - sem conflito, mas com conteúdos diferentes (um contido em outro): `conteudo-distinto` em todos.
 */
export function avaliarGrupoFaturas(documentos: readonly DocumentoDoGrupoFatura[]): Map<string, AvaliacaoDocumentoFatura> {
  const ordenados = [...documentos].sort((x, y) => x.documentoFisicoId.localeCompare(y.documentoFisicoId))
  const resultado = new Map<string, AvaliacaoDocumentoFatura>()
  if (ordenados.length === 1) {
    resultado.set(ordenados[0]!.documentoFisicoId, { estado: 'unico', motivo: null, relacoes: [] })
    return resultado
  }
  // Identidade PARCIAL (primeiros e últimos quatro dígitos do cartão): só junta documentos quando os finais de portador de todos os
  // pares se corroboram (interseção não vazia). Dígitos parciais iguais com portadores disjuntos = colisão; sem portadores para
  // corroborar = identidade insuficiente. Em ambos os casos NENHUM documento do grupo é comparado: todos `indeterminado`.
  const portadores = (d: DocumentoDoGrupoFatura) => new Set(d.portadoresIds ?? [])
  let colisao = false
  let insuficiente = false
  for (let i = 0; i < ordenados.length; i++) {
    for (let j = i + 1; j < ordenados.length; j++) {
      const a = portadores(ordenados[i]!)
      const b = portadores(ordenados[j]!)
      if (a.size === 0 || b.size === 0) insuficiente = true
      else if (![...a].some((x) => b.has(x))) colisao = true
    }
  }
  if (colisao || insuficiente) {
    const motivo: MotivoEscopoFatura = colisao ? 'identidade-colidente' : 'identidade-insuficiente'
    for (const d of ordenados) resultado.set(d.documentoFisicoId, { estado: 'indeterminado', motivo, relacoes: [] })
    return resultado
  }
  const relacoesPorDoc = new Map<string, { documentoFisicoId: string; relacao: RelacaoFaturas }[]>()
  let algumConflito = false
  let algumContido = false
  for (const d of ordenados) relacoesPorDoc.set(d.documentoFisicoId, [])
  for (let i = 0; i < ordenados.length; i++) {
    for (let j = i + 1; j < ordenados.length; j++) {
      const r = relacionarFaturas(ordenados[i]!.itensDigests, ordenados[j]!.itensDigests)
      if (r === 'conflito') algumConflito = true
      if (r === 'contido') algumContido = true
      relacoesPorDoc.get(ordenados[i]!.documentoFisicoId)!.push({ documentoFisicoId: ordenados[j]!.documentoFisicoId, relacao: r })
      relacoesPorDoc.get(ordenados[j]!.documentoFisicoId)!.push({ documentoFisicoId: ordenados[i]!.documentoFisicoId, relacao: r })
    }
  }
  const estado: AvaliacaoDocumentoFatura['estado'] = algumConflito ? 'conflito' : algumContido ? 'conteudo-distinto' : 'equivalente'
  const motivo: MotivoEscopoFatura = algumConflito ? 'divergencia-no-conteudo' : algumContido ? 'contido-em-outro' : 'mesmo-conteudo'
  for (const d of ordenados) {
    resultado.set(d.documentoFisicoId, { estado, motivo, relacoes: relacoesPorDoc.get(d.documentoFisicoId)!.sort((x, y) => x.documentoFisicoId.localeCompare(y.documentoFisicoId)) })
  }
  return resultado
}

/**
 * Vigente automático de um grupo de versões IDÊNTICAS (todas `equivalente`: mesma identidade, mesmo período, mesmo multiconjunto de lançamentos). Não há conteúdo a decidir,
 * mas as decisões manuais da pessoa nunca ficam de fora: se UMA versão tem correções manuais, ela é a vigente; se duas ou mais têm, a pessoa decide (retorna `null`).
 * Sem correções em nenhuma, o menor id (determinístico, independente da ordem de importação). Grupo de 1, ou com qualquer outro estado, não tem vigente automático.
 */
export function escolherVigenteDeVersoesIdenticas(membros: ReadonlyArray<{ documentoFisicoId: string; estado: string; correcoesManuais: number }>): string | null {
  if (membros.length < 2 || !membros.every((m) => m.estado === 'equivalente')) return null
  const comCorrecoes = membros.filter((m) => m.correcoesManuais > 0)
  if (comCorrecoes.length > 1) return null
  const base = comCorrecoes.length === 1 ? comCorrecoes : membros
  return base.map((m) => m.documentoFisicoId).sort()[0]!
}

/**
 * Vigente automático de um grupo SEM conflito: versões idênticas, ou versões que se contêm (parcial → fechada). A versão de maior conteúdo
 * contém todas as outras, então não há o que decidir. A exceção protege o trabalho da pessoa: se alguma versão MENOR tem correção manual, ou se duas versões de maior
 * conteúdo têm, a troca perderia decisão e o grupo continua com a pessoa (`null`). Qualquer conflito, estado indeterminado ou versão única também retorna `null`.
 * Determinístico e independente da ordem de importação (o id é o hash dos bytes).
 */
export function escolherVigenteAutomaticoDeVersoes(
  membros: ReadonlyArray<{ documentoFisicoId: string; estado: string; correcoesManuais: number; itensDigests: readonly string[] }>
): string | null {
  if (membros.length < 2) return null
  if (membros.every((m) => m.estado === 'equivalente')) return escolherVigenteDeVersoesIdenticas(membros)
  if (!membros.every((m) => m.estado === 'equivalente' || m.estado === 'conteudo-distinto')) return null
  const maior = Math.max(...membros.map((m) => m.itensDigests.length))
  const maiores = membros.filter((m) => m.itensDigests.length === maior)
  const todasContidas = membros.every((m) => maiores.every((x) => x === m || ['equivalente', 'contido'].includes(relacionarFaturas(m.itensDigests, x.itensDigests))))
  if (!todasContidas) return null
  if (membros.some((m) => m.itensDigests.length < maior && m.correcoesManuais > 0)) return null
  if (maiores.length === 1) return maiores[0]!.documentoFisicoId
  return escolherVigenteDeVersoesIdenticas(maiores.map((m) => ({ ...m, estado: 'equivalente' })))
}

export interface SugestaoMesFatura {
  ano: number
  mes: number
  origem: 'vencimento' | 'sequencia' | 'pagamento'
}

/**
 * Sugestão de mês e ano para uma fatura C6 pendente. Só pré-preenche o formulário; nada vale sem a confirmação da pessoa. Ordem: o vencimento já derivado
 * o único ano em que o dia/mês da aba continua a sequência das faturas C6 de ano provado (vizinho de um mês, sem repetir mês já existente); o único ano com saída de
 * valor exato a até 7 dias do vencimento. Sem resposta única: `null`.
 */
export function sugerirMesFaturaC6(entrada: {
  periodoParcial: string | null
  vencimento: string | null
  vencimentosProvados: readonly string[]
  valoresCentavos: readonly number[]
  saidas: ReadonlyArray<{ data: string; centavos: number }>
}): SugestaoMesFatura | null {
  const de = (iso: string, origem: SugestaoMesFatura['origem']): SugestaoMesFatura => ({ ano: Number(iso.slice(0, 4)), mes: Number(iso.slice(5, 7)), origem })
  if (entrada.vencimento !== null) return de(entrada.vencimento, 'vencimento')
  const parcial = entrada.periodoParcial
  if (parcial === null || !/^\d{2}-\d{2}$/.test(parcial)) return null
  const indice = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1
  const provados = new Set(entrada.vencimentosProvados.map(indice))
  const anos = (referencias: readonly string[]) => [...new Set(referencias.flatMap((r) => [-1, 0, 1].map((d) => Number(r.slice(0, 4)) + d)))]
  const sequencia = anos(entrada.vencimentosProvados).filter((ano) => {
    const i = indice(`${ano}-${parcial}`)
    return !provados.has(i) && (provados.has(i - 1) || provados.has(i + 1))
  })
  if (sequencia.length === 1) return de(`${sequencia[0]}-${parcial}`, 'sequencia')
  const dia = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000
  const pagas = entrada.saidas.filter((s) => entrada.valoresCentavos.includes(s.centavos) && /^\d{4}-\d{2}-\d{2}$/.test(s.data))
  const porPagamento = anos(pagas.map((s) => s.data)).filter((ano) => !provados.has(indice(`${ano}-${parcial}`)) && pagas.some((s) => Math.abs(dia(s.data) - dia(`${ano}-${parcial}`)) <= 7))
  return porPagamento.length === 1 ? de(`${porPagamento[0]}-${parcial}`, 'pagamento') : null
}

/**
 * Mês sugerido para uma fatura Itaú sem vencimento no documento. É o único mês que falta entre dois meses vizinhos já conhecidos do MESMO cartão e, quando o
 * documento declara a emissão, o mês dela ou o seguinte. Só pré-preenche o campo. Sem resposta única: `null`.
 */
export function sugerirMesPorSequenciaItau(entrada: { mesesConhecidos: ReadonlyArray<{ ano: number; mes: number }>; emissaoDeclarada: string | null }): { ano: number; mes: number } | null {
  const conhecidos = new Set(entrada.mesesConhecidos.map((m) => m.ano * 12 + m.mes - 1))
  const emissao = entrada.emissaoDeclarada === null ? null : Number(entrada.emissaoDeclarada.slice(0, 4)) * 12 + Number(entrada.emissaoDeclarada.slice(5, 7)) - 1
  const lacunas = [...conhecidos].map((i) => i + 1).filter((i) => !conhecidos.has(i) && conhecidos.has(i + 1) && (emissao === null || i === emissao || i === emissao + 1))
  return lacunas.length === 1 ? { ano: Math.floor(lacunas[0]! / 12), mes: (lacunas[0]! % 12) + 1 } : null
}
