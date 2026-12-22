import { createHash } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import {
  contarRendasExtraidasDoDocumento,
  decidirConflitoVigenciaBtg,
  DecisaoVigenciaBtgRecusadaError,
  listarConflitosVigenciaBtg,
  type CodigoRecusaDecisaoVigenciaBtg,
  type ConflitoVigenciaBtg
} from '../persistence/repositorio-vigencia-extrato-conta.js'
import type { AplicarVigenciaBtgInput, ConflitoVigenciaBtgIpc, PendenciasVigenciaBtgIpc, ResultadoVigenciaBtgIpc } from './ipc-contract.js'

/**
 * Pendências de vigência da Conta Corrente BTG (QA-BTG-01) — camada de aplicação sobre `extrato_conta_escopo` (estado
 * `conflito`). Reaproveita o modelo das pendências Santander: ordinal opaco (`c1`…), impressão do estado (o servidor recompara
 * com o estado ATUAL dentro da transação) e nenhuma conta/hash/valor na tela. O extrato em conflito NUNCA soma: a decisão é
 * humana (adotar este em lugar do vigente, ou descartá-lo) e nada é apagado.
 */

const PADRAO_REF = /^c([1-9]\d{0,3})$/
const PADRAO_IMPRESSAO = /^[0-9a-f]{32}$/

export class EntradaVigenciaBtgInvalidaError extends Error {}

type MotivoConflito = ConflitoVigenciaBtgIpc['motivo']

function motivoConhecido(m: string | null): MotivoConflito {
  return m === 'emissao-empatada' || m === 'sobreposicao-parcial' || m === 'sobreposicao-multipla' || m === 'emenda-de-saldo-incompativel-com-vizinhos' || m === 'continuidade-de-chave-nao-comprovada' ? m : 'outro'
}

function impressaoDe(c: ConflitoVigenciaBtg): string {
  const estado = JSON.stringify([c.documentoFisicoId, c.versao, c.sobrepostos.map((s) => [s.documentoFisicoId, s.versao]).sort()])
  return createHash('sha256').update(estado).digest('hex').slice(0, 32)
}

export async function obterPendenciasVigenciaBtg(db: Kysely<Database>): Promise<PendenciasVigenciaBtgIpc> {
  try {
    const conflitos = await listarConflitosVigenciaBtg(db)
    const contas = [...new Set(conflitos.map((c) => c.contaId))].sort()
    const saida: ConflitoVigenciaBtgIpc[] = []
    for (const [i, c] of conflitos.entries()) {
      saida.push({
        ref: `c${i + 1}`,
        conta: `Conta BTG ${contas.indexOf(c.contaId) + 1}`,
        periodoInicio: c.periodoInicio,
        periodoFim: c.periodoFim,
        emitidoEm: c.emitidoEm,
        motivo: motivoConhecido(c.motivo),
        creditosNoExtrato: await contarRendasExtraidasDoDocumento(db, c.documentoFisicoId),
        diasDivergentes: c.diasDivergentes,
        vigentesSobrepostos: c.sobrepostos.map((s) => ({ periodoInicio: s.periodoInicio, periodoFim: s.periodoFim, emitidoEm: s.emitidoEm })),
        podeAdotar: c.recusaAdocao === null,
        motivoNaoAdotar: c.recusaAdocao,
        impressao: impressaoDe(c)
      })
    }
    return { estado: 'ok', conflitos: saida }
  } catch {
    console.error('[aureon] não foi possível ler os conflitos de vigência BTG.')
    return { estado: 'erro' } // falha de leitura NUNCA vira "nenhuma pendência"
  }
}

export function validarAplicarVigenciaBtgInput(bruto: unknown): AplicarVigenciaBtgInput {
  if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) throw new EntradaVigenciaBtgInvalidaError('payload')
  const o = bruto as Record<string, unknown>
  if (typeof o['ref'] !== 'string' || !PADRAO_REF.test(o['ref'])) throw new EntradaVigenciaBtgInvalidaError('ref')
  if (typeof o['impressao'] !== 'string' || !PADRAO_IMPRESSAO.test(o['impressao'])) throw new EntradaVigenciaBtgInvalidaError('impressao')
  if (o['decisao'] !== 'adotar' && o['decisao'] !== 'descartar') throw new EntradaVigenciaBtgInvalidaError('decisao')
  return { ref: o['ref'], impressao: o['impressao'], decisao: o['decisao'] }
}

const MENSAGENS: Record<CodigoRecusaDecisaoVigenciaBtg, { mensagem: string; revisao: boolean }> = {
  'conflito-inexistente': { mensagem: 'Este conflito não existe mais. Atualize a tela.', revisao: true },
  'estado-antigo': { mensagem: 'Os extratos mudaram desde que você abriu esta decisão. Revise as informações e decida de novo.', revisao: true },
  'sobreposicao-parcial-com-vigente': { mensagem: 'Este extrato não cobre por inteiro o extrato em uso: adotá-lo deixaria dias sem cobertura. Nada foi alterado.', revisao: false },
  'emenda-de-saldo-incompativel': { mensagem: 'O saldo deste extrato não encadeia com os extratos vizinhos. Nada foi alterado.', revisao: false },
  'continuidade-nao-comprovada': { mensagem: 'Falta comprovar a continuidade desta conta com o histórico por um documento original. Nada foi alterado.', revisao: false }
}

export async function aplicarVigenciaBtg(db: Kysely<Database>, input: AplicarVigenciaBtgInput): Promise<ResultadoVigenciaBtgIpc> {
  try {
    const conflitos = await listarConflitosVigenciaBtg(db)
    const c = conflitos[Number(PADRAO_REF.exec(input.ref)![1]) - 1]
    if (!c) throw new DecisaoVigenciaBtgRecusadaError('conflito-inexistente')
    if (impressaoDe(c) !== input.impressao) throw new DecisaoVigenciaBtgRecusadaError('estado-antigo')
    await decidirConflitoVigenciaBtg(db, {
      documentoFisicoId: c.documentoFisicoId,
      versaoEsperada: c.versao,
      vigentesEsperados: c.sobrepostos.map((s) => ({ documentoFisicoId: s.documentoFisicoId, versao: s.versao })),
      decisao: input.decisao
    })
    return { resultado: 'aplicado' }
  } catch (erro) {
    if (erro instanceof DecisaoVigenciaBtgRecusadaError) {
      const m = MENSAGENS[erro.codigo]
      return { resultado: 'recusado', motivo: erro.codigo === 'estado-antigo' ? 'estado-antigo' : 'recusada', mensagem: m.mensagem, requerRevisao: m.revisao }
    }
    console.error('[aureon] falha ao aplicar decisão de vigência BTG.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível registrar a decisão. Nada foi alterado. Tente de novo.', requerRevisao: true }
  }
}
