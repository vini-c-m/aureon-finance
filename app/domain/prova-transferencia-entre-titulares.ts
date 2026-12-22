/**
 * Prova DOCUMENTAL de transferência entre titulares DISTINTOS (ex.: pai e filha) — domínio puro. Irmã de `prova-transferencia-propria.ts`, que só reconhece
 * transferência entre contas do MESMO titular; aqui o dinheiro muda de pessoa, então o resultado NUNCA neutraliza nada nas visões individuais: o fluxo continua
 * entrada/saída externa para cada titular. Só quando as DUAS pernas são contas BTG e ambas estão na seleção (visão consolidada) o efeito é interno.
 *
 * Um fluxo só é comprovado quando TODAS as condições valem ao mesmo tempo:
 *  1. a linha cita, por nome, o titular de OUTRA conta importada (nome inteiro, comparado pelo fingerprint HMAC — o nome nunca é gravado);
 *  2. a outra perna existe em documento de outra conta cujo titular é identificado: outra conta BTG, ou uma conta Santander ANCORADA (titularidade provada pela
 *     perna BTG do mesmo titular) — e ela cita, por nome, o titular da conta do fluxo;
 *  3. mesmo valor em centavos;
 *  4. sentido oposto (quem enviou × quem recebeu);
 *  5. mesmo dia (±1);
 *  e o pareamento é 1–1: cada lado tem exatamente UM candidato (e o candidato do outro é ele). Lançamento já usado como perna de transferência PRÓPRIA não concorre.
 * Nome sozinho, valor sozinho ou data sozinha nunca bastam. Par ambíguo não prova nada: o fluxo continua pendente.
 */

const MS_DIA = 86_400_000
const dia = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / MS_DIA)
const mesmoPeriodo = (a: string, b: string) => Math.abs(dia(a) - dia(b)) <= 1

/** Meios com contraparte nomeada na descrição (PIX, CIP e envio/recebimento entre contas BTG). */
const MEIOS_DA_PROVA = new Set(['pix', 'cip', 'transferencia-btg-envio', 'transferencia-btg-recebimento'])

export interface PernaBtgEntreTitulares {
  referencia: string
  contaId: string
  data: string
  sentido: 'entrada' | 'saida'
  centavosAbs: number
  meio: string
  /** Contas importadas cujo titular tem o nome citado na linha (nome inteiro). Vazio = a linha não cita titular de conta importada; mais de uma = ambíguo. */
  titularesCitados: readonly string[]
}

export interface LinhaExtratoEntreTitulares {
  entidadeId: number
  data: string
  direcao: 'enviado' | 'recebido'
  centavosAbs: number
  /** Conta Santander do lançamento (âncora de titularidade). */
  contaExtratoId: string | null
  /** Contas importadas cujo titular é compatível com a contraparte citada. */
  titulares: readonly string[]
  /** O lançamento já é a perna de uma transferência PRÓPRIA provada: não concorre a este pareamento. */
  jaProvadoComoPropria: boolean
}

export type TipoProvaEntreTitulares = 'btg-btg' | 'btg-extrato'

export interface ProvaEntreTitularesCalculada {
  /** `referencia` do fluxo BTG comprovado. */
  referencia: string
  contaId: string
  /** Conta BTG do outro lado (só em `btg-btg`); `null` quando o outro lado é um extrato fora do BTG. */
  contaContraparteId: string | null
  prova: TipoProvaEntreTitulares
  /** `referencia` do outro fluxo BTG, ou `entidade:<id>` do lançamento do extrato. */
  parReferencia: string
}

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
 * `ancoras`: para cada conta Santander, o conjunto de titulares (contas BTG) que a perna BTG provou como dono dela (prova de transferência própria). Só uma âncora
 * ÚNICA vale; conta sem âncora, ou ancorada em mais de um titular, deixa o par pendente.
 */
export function calcularProvasEntreTitulares(
  pernas: readonly PernaBtgEntreTitulares[],
  linhas: readonly LinhaExtratoEntreTitulares[],
  ancoras: ReadonlyMap<string, ReadonlySet<string>>
): ProvaEntreTitularesCalculada[] {
  const provas: ProvaEntreTitularesCalculada[] = []
  const elegiveis = pernas.filter((p) => MEIOS_DA_PROVA.has(p.meio) && p.titularesCitados.length === 1 && p.titularesCitados[0] !== p.contaId)
  const oposto = (a: { sentido: 'entrada' | 'saida' }, b: { sentido: 'entrada' | 'saida' }) => a.sentido !== b.sentido

  // BTG × BTG: cada linha cita o titular da conta da outra.
  const saidas = elegiveis.filter((p) => p.sentido === 'saida')
  const entradas = elegiveis.filter((p) => p.sentido === 'entrada')
  const casaBtg = (a: PernaBtgEntreTitulares, b: PernaBtgEntreTitulares) =>
    oposto(a, b) && a.contaId === b.titularesCitados[0] && b.contaId === a.titularesCitados[0] && a.centavosAbs === b.centavosAbs && mesmoPeriodo(a.data, b.data)
  const provadas = new Set<string>()
  for (const [a, b] of pareamentoUnico(saidas, entradas, casaBtg)) {
    provas.push({ referencia: a.referencia, contaId: a.contaId, contaContraparteId: b.contaId, prova: 'btg-btg', parReferencia: b.referencia })
    provas.push({ referencia: b.referencia, contaId: b.contaId, contaContraparteId: a.contaId, prova: 'btg-btg', parReferencia: a.referencia })
    provadas.add(a.referencia)
    provadas.add(b.referencia)
  }

  // BTG × extrato Santander ancorado: a linha do extrato cita o titular da conta BTG; a linha BTG cita o titular (ancorado) da conta Santander.
  const donoDaContaSantander = (contaExtratoId: string | null): string | null => {
    const donos = contaExtratoId === null ? undefined : ancoras.get(contaExtratoId)
    return donos !== undefined && donos.size === 1 ? [...donos][0]! : null
  }
  const linhasElegiveis = linhas.filter((l) => !l.jaProvadoComoPropria && l.titulares.length === 1 && donoDaContaSantander(l.contaExtratoId) !== null && donoDaContaSantander(l.contaExtratoId) !== l.titulares[0])
  const pernasLivres = elegiveis.filter((p) => !provadas.has(p.referencia))
  const casaExtrato = (l: LinhaExtratoEntreTitulares, p: PernaBtgEntreTitulares) =>
    p.contaId === l.titulares[0] &&
    p.titularesCitados[0] === donoDaContaSantander(l.contaExtratoId) &&
    p.centavosAbs === l.centavosAbs &&
    ((l.direcao === 'enviado' && p.sentido === 'entrada') || (l.direcao === 'recebido' && p.sentido === 'saida')) &&
    mesmoPeriodo(l.data, p.data)
  for (const [l, p] of pareamentoUnico(linhasElegiveis, pernasLivres, casaExtrato)) {
    provas.push({ referencia: p.referencia, contaId: p.contaId, contaContraparteId: null, prova: 'btg-extrato', parReferencia: `entidade:${l.entidadeId}` })
  }
  return provas.sort((x, y) => (x.referencia < y.referencia ? -1 : x.referencia > y.referencia ? 1 : 0))
}
