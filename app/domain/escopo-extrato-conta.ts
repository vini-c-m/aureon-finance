/**
 * Escopo documental de um extrato da Conta Corrente BTG (de rendas
 * de investimentos, Modelo A — documento inteiro
 * + quarentena). Metadado do DOCUMENTO, nunca de uma linha: identifica a
 * conta por um identificador técnico opaco (HMAC dos campos estruturados da
 * Capa; nada em claro chega aqui), o intervalo declarado, a emissão e um
 * resumo por dia usado só para validação de consistência — NUNCA como
 * identidade de lançamento.
 */

export interface DiaExtratoConta {
  /** ISO yyyy-mm-dd. */
  data: string
  quantidade: number
  /** Soma exata (centavos) dos movimentos datados neste dia. Independe da ordem das linhas. */
  liquidoCentavos: number
  /** Digest (sha256, 16 hex) da lista ORDENADA de valores em centavos do dia — compara multiconjuntos sem guardar cada valor. */
  digestValores: string
  /** Digest da lista ordenada de LANÇAMENTOS do dia (valor + descrição) — prova a equivalência linha a linha. Ausente em escopos gravados antes: nunca resolve sozinho. */
  digestLancamentos?: string
}

export interface IntegridadeExtratoConta {
  /** Impedem o documento de vigorar (fica `rejeitado`). */
  bloqueantes: string[]
  /** Informativos; nunca bloqueiam. */
  alertas: string[]
}

export interface EscopoExtratoContaCorrente {
  /** HMAC-SHA256 (hex) de banco+agência+conta com chave da instalação — nunca implica titularidade. */
  contaId: string
  periodoInicio: string
  periodoFim: string
  /** `yyyy-mm-dd hh:mm` (resolução de minuto, sem fuso — como a Capa declara). */
  emitidoEm: string
  saldoAberturaCentavos: number
  saldoFechamentoCentavos: number
  dias: DiaExtratoConta[]
  integridade: IntegridadeExtratoConta
  /**
   * Fingerprints (HMAC com a chave da instalação) do nome do titular da Capa — inteiro e prefixos —, para reconhecer transferência entre contas do mesmo
   * titular por prova documental. Nunca o nome. Vazio quando a Capa não traz um nome inequívoco.
   */
  titularVariantes?: Array<{ hmac: string; completa: boolean }>
}

const MS_DIA = 86_400_000

export function diaParaNumero(dataIso: string): number {
  const [a, m, d] = dataIso.split('-').map(Number)
  return Math.round(Date.UTC(a!, m! - 1, d!) / MS_DIA)
}

export function numeroParaDia(n: number): string {
  return new Date(n * MS_DIA).toISOString().slice(0, 10)
}

export interface IntervaloDias {
  inicio: string
  fim: string
}

export function intervalosSeSobrepoem(a: IntervaloDias, b: IntervaloDias): boolean {
  return a.inicio <= b.fim && b.inicio <= a.fim
}

export function intervalosIguais(a: IntervaloDias, b: IntervaloDias): boolean {
  return a.inicio === b.inicio && a.fim === b.fim
}

/** Une intervalos que se sobrepõem OU são adjacentes (fim + 1 dia = início). */
export function unirIntervalos(intervalos: readonly IntervaloDias[]): IntervaloDias[] {
  const ordenados = [...intervalos].sort((x, y) => x.inicio.localeCompare(y.inicio))
  const uniao: IntervaloDias[] = []
  for (const atual of ordenados) {
    const ultimo = uniao[uniao.length - 1]
    if (ultimo && diaParaNumero(atual.inicio) <= diaParaNumero(ultimo.fim) + 1) {
      if (atual.fim > ultimo.fim) ultimo.fim = atual.fim
    } else {
      uniao.push({ ...atual })
    }
  }
  return uniao
}

/** Dias de `base` não cobertos por nenhum intervalo de `cobertura`. */
export function diasDescobertos(base: IntervaloDias, cobertura: readonly IntervaloDias[]): IntervaloDias[] {
  const cob = unirIntervalos(cobertura)
  const descobertos: IntervaloDias[] = []
  let cursor = diaParaNumero(base.inicio)
  const fim = diaParaNumero(base.fim)
  for (const c of cob) {
    const ci = diaParaNumero(c.inicio)
    const cf = diaParaNumero(c.fim)
    if (cf < cursor) continue
    if (ci > fim) break
    if (ci > cursor) descobertos.push({ inicio: numeroParaDia(cursor), fim: numeroParaDia(Math.min(ci - 1, fim)) })
    cursor = Math.max(cursor, cf + 1)
    if (cursor > fim) break
  }
  if (cursor <= fim) descobertos.push({ inicio: numeroParaDia(cursor), fim: numeroParaDia(fim) })
  return descobertos
}

/**
 * Saldo ao fim do dia `dia`, RECALCULADO pelos movimentos (abertura + soma dos
 * líquidos dos dias ≤ dia) — nunca lido do saldo por linha, que depende da
 * ordem do arquivo (auditoria de sobreposição). `null` fora da cobertura do
 * documento (antes do dia anterior ao início, depois do fim).
 */
export function saldoAoFimDoDia(
  escopo: Pick<EscopoExtratoContaCorrente, 'periodoInicio' | 'periodoFim' | 'saldoAberturaCentavos' | 'dias'>,
  dia: string
): number | null {
  if (dia < escopo.periodoInicio || dia > escopo.periodoFim) {
    const anteriorAoInicio = numeroParaDia(diaParaNumero(escopo.periodoInicio) - 1)
    return dia === anteriorAoInicio ? escopo.saldoAberturaCentavos : null
  }
  return escopo.saldoAberturaCentavos + escopo.dias.filter((d) => d.data <= dia).reduce((s, d) => s + d.liquidoCentavos, 0)
}
