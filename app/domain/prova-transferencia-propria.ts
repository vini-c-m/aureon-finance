import { createHmac } from 'node:crypto'
import { extrairContraparteDoLancamento } from './pix-proprio.js'

/**
 * Prova DOCUMENTAL de transferência entre contas do mesmo titular — domínio puro. Substitui o antigo cadastro de identidade: o Aureon não pergunta
 * "quem é você"; ele só reconhece uma transferência como própria quando DOIS fatos documentais concordam:
 *
 *  1. o NOME da contraparte do lançamento é o do titular de uma conta que o próprio usuário importou (a Capa do extrato BTG traz o nome completo),
 *     inteiro ou, quando o banco corta o campo (Santander: exatamente 25 caracteres; BB: detalhe de ~38), o prefixo comprovado do corte;
 *  2. existe a OUTRA PERNA da transferência, única e inequívoca: o mesmo valor, em sentido oposto, no mesmo dia (±1), numa conta daquele titular —
 *     ou no extrato BTG (cuja linha cita o PRÓPRIO titular como contraparte) ou no outro extrato (Santander × BB), também com contraparte desse titular.
 *
 * Nome sozinho nunca basta (homônimo, terceiro com o mesmo nome cortado). Par ambíguo (duas pernas possíveis para uma, ou duas linhas para uma perna)
 * não prova nada: fica pendente. Transferência entre pessoas DIFERENTES (ex.: pai e filha) nunca é própria: a contraparte de uma é titular da outra,
 * e a perna BTG da outra cita o primeiro como contraparte, não ela mesma.
 *
 * Privacidade: o nome do titular nunca é persistido; guarda-se só HMAC-SHA256 com a chave da instalação (`hmacDeNome`), que não se reverte por tentativa
 * sem a chave. Esta camada só recebe os fingerprints já calculados.
 */

/** Prefixo mínimo (caracteres do nome) para aceitar nome cortado: evita casar com "EDUARDO" sozinho. Mesmo valor do BB (`pix-proprio.ts`). */
export const MINIMO_PREFIXO_PROVA = 11
/** O Santander corta a coluna de complemento sempre em exatamente 25 caracteres (comprovado pelo formato). */
export const LARGURA_CORTE_SANTANDER = 25

export function normalizarNomeProva(nome: string): string {
  return nome
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

export interface VarianteTitular {
  texto: string
  /** O nome inteiro (`true`) ou um prefixo (`false`) — prefixo só vale quando a contraparte observada pode estar cortada. */
  completa: boolean
}

const PARTICULAS_NOME = new Set(['de', 'da', 'do', 'das', 'dos', 'e'])
const MAXIMO_NOMES_DO_MEIO = 4

/**
 * Formas ABREVIADAS do nome que os bancos e o PIX usam (nome do meio reduzido à inicial e/ou sem a partícula): primeiro e último nome sempre inteiros, cada nome do meio inteiro ou a
 * inicial, partículas (de/da/do/das/dos/e) omitidas. Nunca só o primeiro e o último, nunca um nome do meio diferente. Nome com menos de três partes não tem forma abreviada.
 */
function formasAbreviadas(n: string): string[] {
  const partes = n.split(' ')
  if (partes.length < 3) return []
  const meio = partes.slice(1, -1).filter((p) => !PARTICULAS_NOME.has(p))
  if (meio.length === 0 || meio.length > MAXIMO_NOMES_DO_MEIO) return []
  const formas: string[] = []
  for (let mascara = 0; mascara < 1 << meio.length; mascara++) {
    const nomesDoMeio = meio.map((p, i) => ((mascara >> i) & 1 ? p.slice(0, 1) : p))
    formas.push([partes[0]!, ...nomesDoMeio, partes[partes.length - 1]!].join(' '))
  }
  return formas
}

/**
 * O nome inteiro, suas formas abreviadas (também "completas": o banco não cortou o campo, escreveu assim) e todos os prefixos de MINIMO_PREFIXO_PROVA caracteres.
 * Nome menor que o mínimo só tem a forma completa.
 */
export function variantesDoTitular(nome: string): VarianteTitular[] {
  const n = normalizarNomeProva(nome)
  if (n === '') return []
  const variantes: VarianteTitular[] = [{ texto: n, completa: true }]
  for (const forma of formasAbreviadas(n)) if (!variantes.some((v) => v.texto === forma)) variantes.push({ texto: forma, completa: true })
  for (let k = MINIMO_PREFIXO_PROVA; k < n.length; k++) {
    const prefixo = n.slice(0, k).trimEnd()
    if (prefixo.length >= MINIMO_PREFIXO_PROVA && !variantes.some((v) => v.texto === prefixo)) variantes.push({ texto: prefixo, completa: false })
  }
  return variantes
}

/**
 * Prefixos do nome da Capa BTG POR PALAVRAS INTEIRAS (duas ou mais palavras, o nome inteiro incluso), em namespace próprio: servem a UMA pergunta — "este nome (ex.: o rótulo do
 * titular no XP, que pode vir cortado) é o início do nome do titular desta conta?". O texto leva o marcador `capa-palavras`, que nenhum nome de pessoa
 * normalizado pode ter, então nunca colide com as variantes de prova de transferência (que não mudam).
 */
export function variantesPalavrasDoTitular(nome: string): string[] {
  const palavras = normalizarNomeProva(nome).split(' ').filter((p) => p !== '')
  const textos: string[] = []
  for (let k = 2; k <= palavras.length; k++) textos.push(textoVarianteCapaPalavras(palavras.slice(0, k).join(' ')))
  return textos
}

export function textoVarianteCapaPalavras(nomeNormalizado: string): string {
  return `capa-palavras ${nomeNormalizado}`
}

/** O CPF do titular (Capa BTG) entra na mesma tabela de fingerprints, com texto que nenhum nome de pessoa pode ter. Só os 11 dígitos; nunca em claro. */
export function textoVarianteCpf(cpf: string): string {
  return `documento-cpf ${cpf.replace(/\D/g, '')}`
}

/** Fingerprint de um nome já normalizado: HMAC-SHA256 (hex) com a chave da instalação, em namespace próprio. */
export function hmacDeNome(chave: Uint8Array, nomeNormalizado: string): string {
  return createHmac('sha256', Buffer.from(chave)).update(`titular-prova|${nomeNormalizado}`).digest('hex')
}

export type DirecaoProva = 'enviado' | 'recebido'

export interface ContraparteParaProva {
  direcao: DirecaoProva
  /** Nome da contraparte normalizado (`normalizarNomeProva`). */
  nome: string
  /** O nome observado pode ser um corte do nome real: só então um prefixo do titular serve. */
  permitePrefixo: boolean
}

/**
 * Origens onde a prova foi medida e o formato da contraparte é comprovado. Outras origens nunca provam transferência própria. O extrato C6 entrou depois (decisão do usuário): nome COMPLETO
 * (o C6 não corta o nome), conta sem identificador no extrato — tratada como o BB (titular único ancorado) —, comprovada só por perna ÚNICA em outra conta.
 */
export const ORIGENS_COM_PROVA = ['lancamento-santander', 'lancamento-banco-a', 'lancamento-c6'] as const
export type OrigemComProva = (typeof ORIGENS_COM_PROVA)[number]

/**
 * A contraparte nomeada de um lançamento, pelos mesmos moldes da classificação (`extrairContraparteDoLancamento`) e coerente com o sinal do valor
 * (enviado = saída, recebido = entrada). `null` quando não há contraparte nomeada, o molde não é reconhecido ou o sinal contradiz o texto — nunca presume.
 */
export function contraparteParaProva(textoObservado: string, origemTipo: string, centavos: number): ContraparteParaProva | null {
  if (!(ORIGENS_COM_PROVA as readonly string[]).includes(origemTipo)) return null
  const cp = extrairContraparteDoLancamento(textoObservado, origemTipo)
  if (cp === null) return null
  if ((cp.direcao === 'enviado' && centavos >= 0) || (cp.direcao === 'recebido' && centavos <= 0)) return null
  const nome = normalizarNomeProva(cp.nomeNormalizado)
  if (nome === '') return null
  const permitePrefixo = origemTipo === 'lancamento-santander' ? nome.length === LARGURA_CORTE_SANTANDER : cp.nomePodeEstarCortado && nome.length >= MINIMO_PREFIXO_PROVA
  return { direcao: cp.direcao, nome, permitePrefixo }
}

// ───────────────────────── pareamento ─────────────────────────

export interface LinhaParaProva {
  entidadeId: number
  origemTipo: OrigemComProva
  /** ISO yyyy-mm-dd. */
  data: string
  direcao: DirecaoProva
  /** Valor absoluto em centavos. */
  centavosAbs: number
  /** Identificador opaco da CONTA do extrato (Santander: `extrato_santander_escopo.conta_id`); `null` onde a conta não é identificada (BB). Âncora de titularidade. */
  contaExtratoId?: string | null
  /** Contas (titulares documentais) cujo nome é compatível com a contraparte. Vazio = a contraparte não é titular de nenhuma conta importada. */
  titulares: readonly string[]
}

export interface PernaBtgParaProva {
  referencia: string
  contaId: string
  data: string
  sentido: 'entrada' | 'saida'
  centavosAbs: number
  meio: string
  /** A linha do BTG cita o PRÓPRIO titular da conta como contraparte (lido da descrição contra a Capa, na importação). */
  contraparteEhTitular: boolean | null
}

export type TipoProva = 'btg' | 'extratos'

export interface ProvaCalculada {
  entidadeId: number
  prova: TipoProva
  titularContaId: string
  /** Referência da outra perna: `referencia` do fluxo BTG ou `entidade:<id>` do outro extrato. */
  parReferencia: string
}

const MS_DIA = 86_400_000
const dia = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / MS_DIA)
const MEIOS_DA_PROVA = new Set(['pix', 'cip'])

function mesmoPeriodo(a: string, b: string): boolean {
  return Math.abs(dia(a) - dia(b)) <= 1
}

/** Pares 1–1: só vira prova o par em que cada lado tem exatamente UM candidato (e o candidato do outro é ele). */
function pareamentoUnico<A, B>(as: readonly A[], bs: readonly B[], casa: (a: A, b: B) => boolean): Array<[A, B]> {
  const candidatosDeA = new Map<A, B[]>(as.map((a) => [a, bs.filter((b) => casa(a, b))]))
  const candidatosDeB = new Map<B, A[]>(bs.map((b) => [b, as.filter((a) => casa(a, b))]))
  const pares: Array<[A, B]> = []
  for (const a of as) {
    const bsDeA = candidatosDeA.get(a)!
    if (bsDeA.length !== 1) continue
    const b = bsDeA[0]!
    if (candidatosDeB.get(b)!.length === 1) pares.push([a, b])
  }
  return pares
}

/**
 * Calcula as provas. Primeiro a perna BTG (cita o próprio titular); o que sobrar tenta o outro extrato (Santander × BB). Determinístico e puro.
 * O pareamento Santander × BB só vale quando a conta Santander da linha tem a titularidade PROVADA pela perna BTG daquele mesmo titular (âncora por conta:
 * ao menos uma linha da MESMA conta Santander provada pelo BTG com esse titular). Conta sem âncora, ou ancorada em outro titular, deixa o par pendente —
 * é o que impede neutralizar um PIX entre pessoas diferentes (ex.: pai ↔ filha) cujos nomes casam nos dois extratos.
 * Uma linha com mais de um titular compatível, ou cuja perna aponta para outra conta, não prova nada.
 */
export function calcularProvasTransferenciaPropria(linhas: readonly LinhaParaProva[], pernasBtg: readonly PernaBtgParaProva[]): ProvaCalculada[] {
  const provas: ProvaCalculada[] = []
  const comTitularUnico = linhas.filter((l) => l.titulares.length === 1)

  const pernasValidas = pernasBtg.filter((p) => MEIOS_DA_PROVA.has(p.meio) && p.contraparteEhTitular === true)
  const casaBtg = (l: LinhaParaProva, p: PernaBtgParaProva) =>
    l.titulares[0] === p.contaId &&
    p.centavosAbs === l.centavosAbs &&
    ((l.direcao === 'enviado' && p.sentido === 'entrada') || (l.direcao === 'recebido' && p.sentido === 'saida')) &&
    mesmoPeriodo(l.data, p.data)
  const provadasPorBtg = new Set<number>()
  for (const [l, p] of pareamentoUnico(comTitularUnico, pernasValidas, casaBtg)) {
    provas.push({ entidadeId: l.entidadeId, prova: 'btg', titularContaId: p.contaId, parReferencia: p.referencia })
    provadasPorBtg.add(l.entidadeId)
  }

  const ancoras = new Set<string>()
  for (const l of comTitularUnico) {
    if (l.origemTipo === 'lancamento-santander' && provadasPorBtg.has(l.entidadeId) && l.contaExtratoId) ancoras.add(`${l.contaExtratoId}|${l.titulares[0]}`)
  }
  const santanderAncorada = (l: LinhaParaProva) => !!l.contaExtratoId && ancoras.has(`${l.contaExtratoId}|${l.titulares[0]}`)

  const restantes = comTitularUnico.filter((l) => !provadasPorBtg.has(l.entidadeId))
  const santander = restantes.filter((l) => l.origemTipo === 'lancamento-santander' && santanderAncorada(l))
  const bb = restantes.filter((l) => l.origemTipo === 'lancamento-banco-a')
  const casaExtratos = (a: LinhaParaProva, b: LinhaParaProva) =>
    a.titulares[0] === b.titulares[0] && a.centavosAbs === b.centavosAbs && a.direcao !== b.direcao && mesmoPeriodo(a.data, b.data)
  for (const [a, b] of pareamentoUnico(santander, bb, casaExtratos)) {
    provas.push({ entidadeId: a.entidadeId, prova: 'extratos', titularContaId: a.titulares[0]!, parReferencia: `entidade:${b.entidadeId}` })
    provas.push({ entidadeId: b.entidadeId, prova: 'extratos', titularContaId: b.titulares[0]!, parReferencia: `entidade:${a.entidadeId}` })
  }
  // C6 × (Santander ancorado | BB): segunda passada, só com o que a primeira NÃO provou — as provas já existentes nunca mudam por causa do C6.
  const jaProvadas = new Set(provas.map((p) => p.entidadeId))
  const c6 = comTitularUnico.filter((l) => l.origemTipo === 'lancamento-c6' && !jaProvadas.has(l.entidadeId) && !temOutraPernaAmbigua(l, linhas))
  const outras = comTitularUnico.filter((l) => !jaProvadas.has(l.entidadeId) && ((l.origemTipo === 'lancamento-santander' && santanderAncorada(l)) || l.origemTipo === 'lancamento-banco-a'))
  for (const [a, b] of pareamentoUnico(c6, outras, casaExtratos)) {
    provas.push({ entidadeId: a.entidadeId, prova: 'extratos', titularContaId: a.titulares[0]!, parReferencia: `entidade:${b.entidadeId}` })
    provas.push({ entidadeId: b.entidadeId, prova: 'extratos', titularContaId: b.titulares[0]!, parReferencia: `entidade:${a.entidadeId}` })
  }
  return provas.sort((x, y) => x.entidadeId - y.entidadeId)
}

// ───────────────────────── presunção ─────────────────────────

export interface PresuncaoCalculada {
  entidadeId: number
  titularContaId: string
}

/**
 * Transferência PRESUMIDA entre contas do MESMO titular. Decisão de produto: o dinheiro que sai da conta do titular para uma conta com o NOME dele é o mesmo dinheiro
 * mudando de conta — não é receita nem despesa — mesmo quando o extrato da conta de destino não foi importado (não há a outra perna para provar). Por isso a linha é
 * neutralizada como transferência própria, mas fica registrada como **presumida** (a **comprovada** exige a outra perna, ver `calcularProvasTransferenciaPropria`).
 *
 * Só presume quando a identidade é a do TITULAR DA PRÓPRIA CONTA do extrato, nunca de outra pessoa (pai ↔ filha é outro caso: `identificarTransferenciasEntreTitulares`)
 *  - Santander: a conta do extrato tem a titularidade PROVADA pela perna BTG daquele mesmo titular (âncora por conta, como no pareamento Santander × BB);
 *  - BB (sem identificador de conta no extrato): só quando há UM único titular ancorado na instalação — o titular dos extratos bancários importados.
 * Exige contraparte nomeada de molde reconhecido e nome compatível com UM só titular (homônimo/nome cortado ambíguo não presume). Quem já tem prova não é presumido.
 * Puro e determinístico; a decisão manual é protegida pelo motor de classificação, não aqui.
 */
/** Duas ou mais linhas de OUTRA conta que poderiam ser a outra perna (valor igual, sentido oposto, ±1 dia), qualquer que seja o nome: ambíguo, não presume. */
function temOutraPernaAmbigua(l: LinhaParaProva, linhas: readonly LinhaParaProva[]): boolean {
  return linhas.filter((o) => o.origemTipo !== l.origemTipo && o.centavosAbs === l.centavosAbs && o.direcao !== l.direcao && mesmoPeriodo(o.data, l.data)).length >= 2
}

/**
 * Titulares DONOS da conta do extrato de uma linha, pela âncora documental (a mesma da presunção e do pareamento Santander × BB):
 *  - Santander: os titulares cuja perna BTG provou alguma linha da MESMA conta Santander;
 *  - BB e C6 (sem identificador de conta no extrato): o titular ancorado da instalação, só quando é UM só.
 * Conjunto vazio = dono desconhecido.
 */
function donosDasContas(linhas: readonly LinhaParaProva[], provas: readonly ProvaCalculada[]): (l: LinhaParaProva) => ReadonlySet<string> {
  const provadasPorBtg = new Set(provas.filter((p) => p.prova === 'btg').map((p) => p.entidadeId))
  const porConta = new Map<string, Set<string>>()
  const titularesAncorados = new Set<string>()
  for (const l of linhas) {
    if (l.titulares.length === 1 && l.origemTipo === 'lancamento-santander' && provadasPorBtg.has(l.entidadeId) && l.contaExtratoId) {
      const donos = porConta.get(l.contaExtratoId) ?? new Set<string>()
      donos.add(l.titulares[0]!)
      porConta.set(l.contaExtratoId, donos)
      titularesAncorados.add(l.titulares[0]!)
    }
  }
  const vazio: ReadonlySet<string> = new Set()
  return (l) => (l.origemTipo === 'lancamento-santander' ? (l.contaExtratoId ? (porConta.get(l.contaExtratoId) ?? vazio) : vazio) : titularesAncorados.size === 1 ? titularesAncorados : vazio)
}

export function calcularPresuncoesTransferenciaPropria(linhas: readonly LinhaParaProva[], provas: readonly ProvaCalculada[]): PresuncaoCalculada[] {
  const provadas = new Set(provas.map((p) => p.entidadeId))
  const comTitularUnico = linhas.filter((l) => l.titulares.length === 1)
  const donos = donosDasContas(linhas, provas)
  const presuncoes: PresuncaoCalculada[] = []
  for (const l of comTitularUnico) {
    if (provadas.has(l.entidadeId)) continue
    const titular = l.titulares[0]!
    const ehDaPropriaConta = donos(l).has(titular)
    // C6: se existe MAIS DE UMA possível outra perna (mesmo valor, sentido oposto, ±1 dia, em outra conta), a transferência fica pendente — nem comprovada nem presumida.
    if (ehDaPropriaConta && l.origemTipo === 'lancamento-c6' && temOutraPernaAmbigua(l, linhas)) continue
    if (ehDaPropriaConta) presuncoes.push({ entidadeId: l.entidadeId, titularContaId: titular })
  }
  return presuncoes.sort((a, b) => a.entidadeId - b.entidadeId)
}

// ───────────────────────── entre titulares do Aureon ─────────────────────────

export interface TransferenciaEntreTitularesIdentificada {
  entidadeId: number
  /** Conta (titular documental) da CONTRAPARTE citada na linha — nunca o nome. */
  titularContraparteContaId: string
}

/**
 * Transferência entre contas de titulares DISTINTOS do Aureon (usuário): o dinheiro que vai de uma conta do titular para uma conta de OUTRO titular
 * acompanhado no Aureon (ex.: pai → filha), ou volta, é transferência entre contas — não é Saída nem Entrada. A linha continua inteira (valor, data, documento); só sai dos totais.
 *
 * Identificação pela contraparte reconhecida, sem exigir a outra perna, nem valor, data ou lançamento correspondente:
 *  - a linha cita, por nome (inteiro, ou o corte comprovado do banco), o titular de UMA só conta importada (`titulares.length === 1`; homônimo/corte ambíguo não identifica);
 *  - a conta do extrato tem dono ÚNICO ancorado por documento (mesma âncora da presunção) e ele é OUTRO titular — conta sem dono conhecido não identifica nada;
 *  - a linha não é transferência própria provada.
 * Nome parecido (outra pessoa com um dos nomes) nunca casa: a comparação é do nome inteiro do titular da Capa, por fingerprint. Puro e determinístico.
 */
export function identificarTransferenciasEntreTitulares(linhas: readonly LinhaParaProva[], provas: readonly ProvaCalculada[]): TransferenciaEntreTitularesIdentificada[] {
  const provadas = new Set(provas.map((p) => p.entidadeId))
  const donos = donosDasContas(linhas, provas)
  const identificadas: TransferenciaEntreTitularesIdentificada[] = []
  for (const l of linhas) {
    if (l.titulares.length !== 1 || provadas.has(l.entidadeId)) continue
    const citado = l.titulares[0]!
    const donosDaConta = donos(l)
    if (donosDaConta.size === 1 && !donosDaConta.has(citado)) identificadas.push({ entidadeId: l.entidadeId, titularContraparteContaId: citado })
  }
  return identificadas.sort((a, b) => a.entidadeId - b.entidadeId)
}
