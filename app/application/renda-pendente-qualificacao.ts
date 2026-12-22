import { coberturaBtg } from './suspensao-btg.js'
import { createHash } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import {
  listarPendenciasQualificacaoRenda,
  decidirQualificacaoRenda,
  DecisaoQualificacaoInvalidaError,
  type PendenciaQualificacaoRenda
} from '../persistence/repositorio-renda-pendente-qualificacao.js'
import type {
  AtivoRendaIpc,
  DecidirQualificacaoRendaInput as DecidirQualificacaoRendaInputIpc,
  NaturezaRendaIpc,
  PendenciasQualificacaoRendaIpc,
  ResultadoQualificacaoRendaIpc
} from './ipc-contract.js'

/**
 * F13 (G1a — decisão do usuário, 2026-10-16)
 * orquestração de IPC para as linhas "JUROS S/ CAPITAL S/ {ativo}" pendentes
 * de qualificação (Pendências). `ref` é um token opaco derivado (nunca o
 * documento/aba/linha reais) — resolvido reavaliando as pendências ATUAIS
 * dentro da mesma chamada, nunca reaproveitando uma lista computada antes
 * (mesmo princípio de `aplicarDecisaoEReavaliar`).
 */

export class EntradaQualificacaoRendaInvalidaError extends Error {}

export function validarDecidirQualificacaoRendaInput(bruto: unknown): DecidirQualificacaoRendaInputIpc {
  if (typeof bruto !== 'object' || bruto === null) throw new EntradaQualificacaoRendaInvalidaError('payload ausente')
  const { ref, decisao, evidencia } = bruto as Record<string, unknown>
  if (typeof ref !== 'string' || ref.trim() === '') throw new EntradaQualificacaoRendaInvalidaError('ref inválida')
  if (decisao !== 'a-vista' && decisao !== 'aluguel') throw new EntradaQualificacaoRendaInvalidaError('decisão inválida')
  if (typeof evidencia !== 'string') throw new EntradaQualificacaoRendaInvalidaError('evidência inválida')
  return { ref, decisao, evidencia }
}

function refDaPendencia(p: PendenciaQualificacaoRenda): string {
  return createHash('sha256').update(`${p.documentoFisicoId}|${p.provenancia.aba}|${p.provenancia.linha}`).digest('hex').slice(0, 24)
}

function ativoIpc(p: PendenciaQualificacaoRenda): AtivoRendaIpc {
  return p.ticker !== null ? { tipo: 'ticker', ticker: p.ticker } : { tipo: 'sem-ticker', identificacao: p.descricaoOriginal }
}

export async function obterPendenciasQualificacaoRenda(db: Kysely<Database>): Promise<PendenciasQualificacaoRendaIpc> {
  try {
    const pendentes = await listarPendenciasQualificacaoRenda(db)
    return {
      estado: 'ok',
      coberturaBtg: await coberturaBtg(db, pendentes.contasSuspensas),
      pendentes: pendentes.map((p) => ({
        ref: refDaPendencia(p),
        descricaoOriginal: p.descricaoOriginal,
        naturezaBase: p.naturezaBase as NaturezaRendaIpc,
        dataCredito: p.dataCredito,
        valor: p.valorCreditado,
        ativo: ativoIpc(p)
      }))
    }
  } catch {
    return { estado: 'erro' }
  }
}

const MENSAGEM_REF_INVALIDA = 'Esta pendência não está mais disponível (já decidida ou o documento mudou). Atualize a tela. Nada foi alterado.'

const MENSAGENS: Record<'evidencia-ausente' | 'decisao-ja-ativa', string> = {
  'evidencia-ausente': 'Informe a evidência que justifica a decisão (à vista ou aluguel). Nada foi alterado.',
  'decisao-ja-ativa': 'Esta linha já tem uma decisão ativa. Nada foi alterado.'
}

export async function aplicarDecisaoQualificacaoRenda(db: Kysely<Database>, input: DecidirQualificacaoRendaInputIpc): Promise<ResultadoQualificacaoRendaIpc> {
  try {
    const pendentes = await listarPendenciasQualificacaoRenda(db)
    const alvo = pendentes.find((p) => refDaPendencia(p) === input.ref)
    if (!alvo) return { resultado: 'recusado', motivo: 'ref-invalida', mensagem: MENSAGEM_REF_INVALIDA }
    const r = await decidirQualificacaoRenda(db, {
      documentoFisicoId: alvo.documentoFisicoId,
      provenancia: alvo.provenancia,
      decisao: input.decisao,
      evidencia: input.evidencia
    })
    return { resultado: r.resultado }
  } catch (e) {
    if (e instanceof DecisaoQualificacaoInvalidaError && (e.codigo === 'evidencia-ausente' || e.codigo === 'decisao-ja-ativa')) {
      return { resultado: 'recusado', motivo: e.codigo, mensagem: MENSAGENS[e.codigo] }
    }
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível registrar a decisão. Nada foi alterado.' }
  }
}
