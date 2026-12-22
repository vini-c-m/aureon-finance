import { createHash } from 'node:crypto'

/**
 * Correspondências CANDIDATAS entre documentos (PO: opção C).
 *
 * Uma candidata é só uma COINCIDÊNCIA OBSERVÁVEL entre dois lançamentos documentais — mesmo valor,
 * mesma data e sentidos opostos. Nunca é prova de que os dois movimentos são o mesmo fato econômico,
 * nunca classifica o fluxo (aporte, retirada, transferência interna ou entre titulares) e nunca altera
 * nem apaga a evidência. Esta versão NÃO oferece confiança "alta": a confirmação de uma correspondência
 * é uma decisão humana ou depende de evidência adicional que ainda não é lida (ex.: nome da
 * contraparte), de modo que o máximo aqui é `media` (coincidência única dos dois lados).
 */

export type TipoCorrespondencia = 'btg-santander' | 'btg-btg'

/** `media`: o par é a única alternativa dos dois lados. `baixa`: há mais de uma alternativa em algum dos lados (ambiguidade real). */
export type ConfiancaCandidata = 'media' | 'baixa'

export type SentidoFluxo = 'entrada' | 'saida'

export interface LadoCorrespondencia {
  /** Referência estável da evidência documental (documento + linha). */
  referencia: string
  /** Identificador técnico opaco da conta de origem do documento (nunca titular). */
  contaId: string
  /** ISO yyyy-mm-dd */
  data: string
  sentido: SentidoFluxo
  valorCentavos: number
}

export interface FluxoBtgParaCorrespondencia extends LadoCorrespondencia {
  meio: string
}

export interface CandidataCorrespondencia {
  /** Determinístico: depende só do tipo e das duas referências. Reprocessar nunca cria outra. */
  id: string
  tipo: TipoCorrespondencia
  referenciaBtg: string
  /** Referência do outro lado (Santander ou a outra conta BTG). */
  referenciaContraparte: string
  confianca: ConfiancaCandidata
  criterios: {
    valorIgual: true
    dataIgual: true
    sentidosOpostos: true
    alternativasDoLadoBtg: number
    alternativasDoLadoContraparte: number
  }
}

export function idCandidata(tipo: TipoCorrespondencia, referenciaBtg: string, referenciaContraparte: string): string {
  return createHash('sha256').update(`${tipo}\u0000${referenciaBtg}\u0000${referenciaContraparte}`).digest('hex').slice(0, 32)
}

const oposto = (s: SentidoFluxo): SentidoFluxo => (s === 'entrada' ? 'saida' : 'entrada')
const chaveCasamento = (l: { data: string; valorCentavos: number; sentido: SentidoFluxo }) => `${l.data}|${l.valorCentavos}|${l.sentido}`

function montar(
  tipo: TipoCorrespondencia,
  btg: readonly FluxoBtgParaCorrespondencia[],
  contrapartes: readonly LadoCorrespondencia[],
  ehMesmoConta: (a: FluxoBtgParaCorrespondencia, b: LadoCorrespondencia) => boolean
): CandidataCorrespondencia[] {
  const indice = new Map<string, LadoCorrespondencia[]>()
  for (const c of contrapartes) {
    const k = chaveCasamento(c)
    indice.set(k, [...(indice.get(k) ?? []), c])
  }
  const pares: Array<{ b: FluxoBtgParaCorrespondencia; c: LadoCorrespondencia }> = []
  for (const b of btg) {
    const alvo = indice.get(chaveCasamento({ data: b.data, valorCentavos: b.valorCentavos, sentido: oposto(b.sentido) })) ?? []
    for (const c of alvo) {
      if (c.referencia === b.referencia) continue
      if (ehMesmoConta(b, c)) continue
      pares.push({ b, c })
    }
  }
  const porBtg = new Map<string, number>()
  const porContraparte = new Map<string, number>()
  for (const { b, c } of pares) {
    porBtg.set(b.referencia, (porBtg.get(b.referencia) ?? 0) + 1)
    porContraparte.set(c.referencia, (porContraparte.get(c.referencia) ?? 0) + 1)
  }
  return pares.map(({ b, c }) => {
    const alternativasDoLadoBtg = porBtg.get(b.referencia)!
    const alternativasDoLadoContraparte = porContraparte.get(c.referencia)!
    return {
      id: idCandidata(tipo, b.referencia, c.referencia),
      tipo,
      referenciaBtg: b.referencia,
      referenciaContraparte: c.referencia,
      confianca: alternativasDoLadoBtg === 1 && alternativasDoLadoContraparte === 1 ? 'media' : 'baixa',
      criterios: { valorIgual: true, dataIgual: true, sentidosOpostos: true, alternativasDoLadoBtg, alternativasDoLadoContraparte }
    }
  })
}

/**
 * Calcula TODAS as candidatas a partir da evidência atual (função pura, determinística, sem ordem
 * dependente). Só PIX e CIP da Conta Corrente são candidatos ao extrato Santander; só envio ×
 * recebimento entre contas BTG são candidatos entre si (e só entre contas técnicas DIFERENTES).
 */
export function calcularCandidatas(
  fluxosBtg: readonly FluxoBtgParaCorrespondencia[],
  lancamentosSantander: readonly LadoCorrespondencia[]
): CandidataCorrespondencia[] {
  const comSantander = montar(
    'btg-santander',
    fluxosBtg.filter((f) => f.meio === 'pix' || f.meio === 'cip'),
    lancamentosSantander,
    () => false
  )
  const envios = fluxosBtg.filter((f) => f.meio === 'transferencia-btg-envio')
  const recebimentos = fluxosBtg.filter((f) => f.meio === 'transferencia-btg-recebimento')
  const entreContasBtg = montar('btg-btg', envios, recebimentos, (a, b) => a.contaId === b.contaId)
  return [...comSantander, ...entreContasBtg].sort((a, b) => a.id.localeCompare(b.id))
}
