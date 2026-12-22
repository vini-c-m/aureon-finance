import { createHash } from 'node:crypto'
import type { CandidataCorrespondencia, SentidoFluxo } from './correspondencia-fluxo.js'

/**
 * Decisão HUMANA sobre a natureza de um fluxo de fronteira, SEMPRE vinculada a um escopo
 * explícito de cálculo (conjunto de contas técnicas). A mesma transferência pode ser externa ao escopo
 * de uma conta BTG individual e interna ao escopo do conjunto de contas BTG: por isso a decisão não
 * guarda "interno/externo" de forma absoluta — guarda a natureza afirmada pelo humano e o escopo ao
 * qual ela vale; o efeito no cálculo é DERIVADO por `resolverEfeitoNoEscopo`.
 *
 * A decisão nunca modifica a evidência documental, nunca cria lançamento nem fato contabilizado e, sem
 * decisão (ou sem prova suficiente), o fluxo permanece `nao-resolvido`.
 */

export const NATUREZAS_DECISAO_FLUXO = [
  'aporte-externo',
  'retirada-externa',
  'transferencia-interna',
  'transferencia-entre-titulares',
  'nao-identificado'
] as const
export type NaturezaDecisaoFluxo = (typeof NATUREZAS_DECISAO_FLUXO)[number]

export interface FluxoParaDecisao {
  referencia: string
  contaId: string
  meio: string
  sentido: SentidoFluxo
}

export type EfeitoNoEscopo =
  | { efeito: 'externo-entrada' }
  | { efeito: 'externo-saida' }
  | { efeito: 'interno' }
  | { efeito: 'nao-resolvido'; motivo: 'temporariamente-suspenso' | 'sem-decisao' | 'nao-identificado' | 'sem-prova-de-contraparte' | 'contradiz-evidencia-de-contraparte' }

export type CodigoRecusaDecisaoFluxo =
  | 'escopo-vazio'
  | 'fluxo-fora-do-escopo'
  | 'natureza-incompativel-com-o-sentido'
  | 'interna-exige-contraparte-provada-no-escopo'
  | 'contraparte-dentro-do-escopo'
  | 'meio-sem-contraparte-possivel'

/** Meios que movem dinheiro entre contas/pessoas; fundo e renda fixa são aplicação/resgate do próprio saldo, não aporte nem retirada. */
const MEIOS_DE_TRANSFERENCIA = new Set(['pix', 'cip', 'transferencia-btg-envio', 'transferencia-btg-recebimento'])

/** Chave canônica do escopo: independe da ordem e de repetições das contas técnicas. */
export function chaveEscopo(contas: readonly string[]): string {
  const canonico = [...new Set(contas)].sort()
  return createHash('sha256').update(canonico.join('\u0000')).digest('hex').slice(0, 32)
}

export function contasCanonicas(contas: readonly string[]): string[] {
  return [...new Set(contas)].sort()
}

/**
 * Contraparte PROVADA no escopo: só uma candidata btg-btg (evidência dos dois lados) cujas duas contas
 * estão no escopo prova que o outro lado é uma conta do escopo. Candidata é coincidência, não prova
 * definitiva; por isso uma decisão "interna" é recusada sem ela, mas nunca é gerada por ela.
 */
export function contrapartesNoEscopo(
  fluxo: FluxoParaDecisao,
  candidatas: readonly CandidataCorrespondencia[],
  contaDoFluxoPorReferencia: ReadonlyMap<string, string>,
  escopo: ReadonlySet<string>
): { dentro: boolean; foraDeBtg: boolean } {
  let dentro = false
  let foraDeBtg = false
  for (const c of candidatas) {
    if (c.referenciaBtg !== fluxo.referencia && c.referenciaContraparte !== fluxo.referencia) continue
    if (c.tipo === 'btg-santander') {
      foraDeBtg = true
      continue
    }
    const outra = c.referenciaBtg === fluxo.referencia ? c.referenciaContraparte : c.referenciaBtg
    const contaOutra = contaDoFluxoPorReferencia.get(outra)
    if (contaOutra !== undefined && escopo.has(contaOutra)) dentro = true
  }
  return { dentro, foraDeBtg }
}

/** Valida uma decisão ANTES de persistir. `null` = aceita. */
export function validarDecisaoFluxo(
  entrada: {
    fluxo: FluxoParaDecisao
    natureza: NaturezaDecisaoFluxo
    escopo: readonly string[]
    candidatas: readonly CandidataCorrespondencia[]
    contaDoFluxoPorReferencia: ReadonlyMap<string, string>
  }
): CodigoRecusaDecisaoFluxo | null {
  const { fluxo, natureza, escopo, candidatas, contaDoFluxoPorReferencia } = entrada
  if (escopo.length === 0) return 'escopo-vazio'
  const conjunto = new Set(escopo)
  if (!conjunto.has(fluxo.contaId)) return 'fluxo-fora-do-escopo'
  if (natureza === 'nao-identificado') return null
  if (!MEIOS_DE_TRANSFERENCIA.has(fluxo.meio)) return 'meio-sem-contraparte-possivel'
  if (natureza === 'aporte-externo' && fluxo.sentido !== 'entrada') return 'natureza-incompativel-com-o-sentido'
  if (natureza === 'retirada-externa' && fluxo.sentido !== 'saida') return 'natureza-incompativel-com-o-sentido'

  const { dentro } = contrapartesNoEscopo(fluxo, candidatas, contaDoFluxoPorReferencia, conjunto)
  if (natureza === 'transferencia-interna') return dentro ? null : 'interna-exige-contraparte-provada-no-escopo'
  if ((natureza === 'aporte-externo' || natureza === 'retirada-externa') && dentro) return 'contraparte-dentro-do-escopo'
  return null
}

/**
 * Fluxo cujo outro lado é PROVADO FORA do BTG por documentos (S5): a linha BTG cita como contraparte o próprio titular da conta E a prova de
 * transferência própria (v6: nome do titular + mesmo valor, sentido oposto, mesmo dia ±1) pareou esta linha com a outra perna num extrato de OUTRA instituição (Santander/BB),
 * da mesma conta; e nenhuma outra conta BTG tem a perna oposta. Candidata de coincidência sozinha NUNCA basta. Transferência entre titulares A e B nunca entra aqui: a contraparte
 * não é o titular da conta, então não há prova de transferência própria.
 */
export function fluxoExternoComprovado(
  fluxo: { referencia: string; contaId: string; contraparteEhTitular: boolean | null },
  provaBtg: { titularContaId: string } | undefined,
  candidatas: readonly CandidataCorrespondencia[]
): boolean {
  if (provaBtg === undefined || provaBtg.titularContaId !== fluxo.contaId || fluxo.contraparteEhTitular !== true) return false
  return !candidatas.some((c) => c.tipo === 'btg-btg' && (c.referenciaBtg === fluxo.referencia || c.referenciaContraparte === fluxo.referencia))
}

/**
 * Efeito DERIVADO da decisão sobre o cálculo do escopo. Sem decisão, ou `nao-identificado`, o fluxo
 * permanece `nao-resolvido` — nunca é tratado como zero, como aporte nem como interno por omissão.
 * EXCEÇÃO documentada: sem decisão humana, um fluxo com `comprovadoExterno` (ver `fluxoExternoComprovado`) é externo (entrada/saída de fora do BTG) por prova documental; decisão
 * humana ativa sempre prevalece sobre a prova.
 * `comprovadoEntreTitulares` (prova de transferência entre titulares DISTINTOS, `prova-transferencia-entre-titulares.ts`): o fluxo é interno SÓ quando o outro lado é uma conta BTG
 * provada que está no escopo (visão consolidada das duas contas); em qualquer outra seleção — incluindo cada titular sozinho — é externo, nunca neutralizado.
 * `transferencia-entre-titulares` é interna quando a contraparte está provadamente no escopo, externa
 * quando a candidata mostra que o outro lado é outra instituição, e `nao-resolvido` sem essa prova.
 */
export function resolverEfeitoNoEscopo(
  entrada: {
    fluxo: FluxoParaDecisao
    natureza: NaturezaDecisaoFluxo | null
    escopo: readonly string[]
    candidatas: readonly CandidataCorrespondencia[]
    contaDoFluxoPorReferencia: ReadonlyMap<string, string>
    comprovadoExterno?: boolean
    comprovadoEntreTitulares?: { contaContraparteId: string | null }
  }
): EfeitoNoEscopo {
  const { fluxo, natureza, escopo, candidatas, contaDoFluxoPorReferencia, comprovadoExterno, comprovadoEntreTitulares } = entrada
  if (natureza === null) {
    if (comprovadoExterno === true) return fluxo.sentido === 'entrada' ? { efeito: 'externo-entrada' } : { efeito: 'externo-saida' }
    if (comprovadoEntreTitulares !== undefined) {
      if (comprovadoEntreTitulares.contaContraparteId !== null && escopo.includes(comprovadoEntreTitulares.contaContraparteId) && escopo.includes(fluxo.contaId)) return { efeito: 'interno' }
      return fluxo.sentido === 'entrada' ? { efeito: 'externo-entrada' } : { efeito: 'externo-saida' }
    }
    return { efeito: 'nao-resolvido', motivo: 'sem-decisao' }
  }
  if (natureza === 'nao-identificado') return { efeito: 'nao-resolvido', motivo: 'nao-identificado' }
  const externo: EfeitoNoEscopo = fluxo.sentido === 'entrada' ? { efeito: 'externo-entrada' } : { efeito: 'externo-saida' }
  const { dentro, foraDeBtg } = contrapartesNoEscopo(fluxo, candidatas, contaDoFluxoPorReferencia, new Set(escopo))
  switch (natureza) {
    case 'transferencia-interna':
      return dentro ? { efeito: 'interno' } : { efeito: 'nao-resolvido', motivo: 'sem-prova-de-contraparte' }
    case 'aporte-externo':
    case 'retirada-externa':
      // Evidência posterior (outro documento) pode mostrar a contraparte DENTRO do escopo: a decisão antiga não vira cálculo errado em silêncio.
      return dentro ? { efeito: 'nao-resolvido', motivo: 'contradiz-evidencia-de-contraparte' } : externo
    case 'transferencia-entre-titulares':
      if (dentro) return { efeito: 'interno' }
      return foraDeBtg ? externo : { efeito: 'nao-resolvido', motivo: 'sem-prova-de-contraparte' }
  }
}
