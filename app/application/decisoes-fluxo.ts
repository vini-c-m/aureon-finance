import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { calcularCandidatas, type CandidataCorrespondencia } from '../domain/correspondencia-fluxo.js'
import {
  fluxoExternoComprovado,
  resolverEfeitoNoEscopo,
  validarDecisaoFluxo,
  type CodigoRecusaDecisaoFluxo,
  type EfeitoNoEscopo,
  type NaturezaDecisaoFluxo
} from '../domain/decisao-fluxo.js'
import { listarFluxosContaVigentes, type FluxoContaVigente } from '../persistence/repositorio-vigencia-extrato-conta.js'
import { listarCandidatas, listarLancamentosSantanderVigentes } from '../persistence/repositorio-correspondencia-fluxo.js'
import { leituraBtg, type LeituraBtg } from '../persistence/repositorio-identidade-conta.js'
import { listarProvasBtgPorFluxo, listarProvasEntreTitularesPorFluxo } from '../persistence/repositorio-prova-transferencia.js'
import {
  desfazerDecisaoFluxo,
  listarDecisoesDoEscopo,
  registrarDecisaoFluxo,
  type DecisaoFluxoPersistida
} from '../persistence/repositorio-decisao-fluxo.js'

/**
 * Decisões humanas sobre a natureza dos fluxos de fronteira, vinculadas a um ESCOPO de cálculo.
 * Só valida contra a evidência vigente e grava a decisão; nunca altera a evidência, nunca cria lançamento
 * nem fato contabilizado, e não publica rentabilidade. O efeito sobre o escopo é derivado, não gravado.
 */

export class DecisaoFluxoRecusadaError extends Error {
  constructor(readonly codigo: CodigoRecusaDecisaoFluxo | 'fluxo-inexistente-ou-nao-vigente' | 'temporariamente-suspenso') {
    super(codigo)
  }
}

export async function contextoDeEvidencia(db: Kysely<Database>): Promise<{
  fluxos: FluxoContaVigente[]
  candidatas: CandidataCorrespondencia[]
  contaPorReferencia: Map<string, string>
  contasSuspensas: string[]
  referenciasSuspensas: Set<string>
  /** Referências dos fluxos com o outro lado provado fora do BTG por documentos (efeito derivado, sem decisão humana). */
  comprovadosExternos: Set<string>
  /** Fluxos com a outra perna provada em documento de OUTRO titular (referência → conta BTG do outro lado, ou `null` se o outro lado é um extrato fora do BTG). */
  comprovadosEntreTitulares: Map<string, { contaContraparteId: string | null }>
}> {
  const fluxos = await listarFluxosContaVigentes(db)
  const santander = await listarLancamentosSantanderVigentes(db)
  const candidatas = calcularCandidatas(fluxos, santander)
  const suspensas = (await listarCandidatas(db)).filter(c => c.estadoEvidencia === 'temporariamente-suspenso')
  const provasBtg = await listarProvasBtgPorFluxo(db)
  const vigentes = new Set(fluxos.map((f) => f.referencia))
  const comprovadosEntreTitulares = new Map([...(await listarProvasEntreTitularesPorFluxo(db))].filter(([ref]) => vigentes.has(ref)).map(([ref, p]) => [ref, { contaContraparteId: p.contaContraparteId }] as const))
  const comprovadosExternos = new Set(fluxos.filter((f) => fluxoExternoComprovado(f, provasBtg.get(f.referencia), candidatas)).map((f) => f.referencia))
  return { fluxos, candidatas, contaPorReferencia: new Map(fluxos.map((f) => [f.referencia, f.contaId])), comprovadosExternos, comprovadosEntreTitulares,
    contasSuspensas: fluxos.contasSuspensas,
    referenciasSuspensas: new Set(suspensas.flatMap(c => [c.referenciaBtg, c.referenciaContraparte])) }
}

export async function decidirFluxo(
  db: Kysely<Database>,
  entrada: { fluxoReferencia: string; escopoContas: readonly string[]; natureza: NaturezaDecisaoFluxo; chaveSolicitacao: string }
) {
  const { fluxos, candidatas, contaPorReferencia, contasSuspensas, referenciasSuspensas } = await contextoDeEvidencia(db)
  if (entrada.escopoContas.some(c => contasSuspensas.includes(c)) || referenciasSuspensas.has(entrada.fluxoReferencia)) throw new DecisaoFluxoRecusadaError('temporariamente-suspenso')
  const fluxo = fluxos.find((f) => f.referencia === entrada.fluxoReferencia)
  if (!fluxo) throw new DecisaoFluxoRecusadaError('fluxo-inexistente-ou-nao-vigente')
  const recusa = validarDecisaoFluxo({ fluxo, natureza: entrada.natureza, escopo: entrada.escopoContas, candidatas, contaDoFluxoPorReferencia: contaPorReferencia })
  if (recusa) throw new DecisaoFluxoRecusadaError(recusa)
  return registrarDecisaoFluxo(db, entrada)
}

export async function desfazerDecisao(db: Kysely<Database>, entrada: { fluxoReferencia: string; escopoContas: readonly string[]; chaveSolicitacao: string }) {
  return desfazerDecisaoFluxo(db, entrada)
}

export interface FluxoDoEscopo {
  referencia: string
  contaId: string
  documentoFisicoId: string
  meio: string
  data: string
  sentido: 'entrada' | 'saida'
  valorCentavos: number
  natureza: NaturezaDecisaoFluxo | null
  efeito: EfeitoNoEscopo
}

/**
 * Todos os fluxos vigentes das contas do escopo, cada um com a decisão ATIVA do escopo (ou `null`) e o efeito
 * derivado. Sem decisão, o fluxo aparece como `nao-resolvido` — nunca é omitido nem tratado como zero.
 */
export async function resolverFluxosDoEscopo(db: Kysely<Database>, escopoContas: readonly string[]): Promise<LeituraBtg<FluxoDoEscopo>> {
  const { fluxos, candidatas, contaPorReferencia, contasSuspensas, referenciasSuspensas, comprovadosExternos, comprovadosEntreTitulares } = await contextoDeEvidencia(db)
  const conjunto = new Set(escopoContas)
  const decisoes = new Map((await listarDecisoesDoEscopo(db, escopoContas, { apenasAtivas: true })).map((d: DecisaoFluxoPersistida) => [d.fluxoReferencia, d.natureza]))
  return leituraBtg(fluxos
    .filter((f) => conjunto.has(f.contaId))
    .map((f) => {
      const natureza = decisoes.get(f.referencia) ?? null
      return {
        referencia: f.referencia,
        contaId: f.contaId,
        documentoFisicoId: f.documentoFisicoId,
        meio: f.meio,
        data: f.data,
        sentido: f.sentido,
        valorCentavos: f.valorCentavos,
        natureza,
        efeito: referenciasSuspensas.has(f.referencia) ? { efeito: 'nao-resolvido' as const, motivo: 'temporariamente-suspenso' as const } : resolverEfeitoNoEscopo({ fluxo: f, natureza, escopo: escopoContas, candidatas, contaDoFluxoPorReferencia: contaPorReferencia, comprovadoExterno: comprovadosExternos.has(f.referencia), comprovadoEntreTitulares: comprovadosEntreTitulares.get(f.referencia) })
      }
    }), new Map(contasSuspensas.filter(c => conjunto.has(c)).map(c => [c, 'continuidade-btg-pendente' as const])))
}
