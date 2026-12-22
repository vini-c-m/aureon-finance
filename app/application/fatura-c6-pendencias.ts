import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import {
  declararCompetenciaFaturaC6,
  revogarCompetenciaFaturaC6,
  listarDecisoesFaturaC6,
  listarPendenciasFaturaC6Detalhado,
  sugerirMesDasPendentesC6,
  DecisaoFaturaC6RecusadaError
} from '../persistence/repositorio-decisao-fatura-c6.js'
import { listarSaidasDeExtrato } from './conciliacao-pagamento-fatura.js'
import type { DeclararFaturaC6Input, PendenciasFaturaC6Ipc, ResultadoFaturaC6Ipc, RevogarFaturaC6Input } from './ipc-contract.js'

/**
 * Resolução HUMANA da fatura C6 (Pendências) — camada de IPC. Espelha o contrato de
 * `faturas-itau-pendencias.ts` na forma (leitura que nunca lança, escrita que valida e nunca vaza erro
 * técnico), mas o modelo é outro: aqui o humano declara o conjunto EXATO de documentos e o mês/ano — não
 * escolhe entre documentos já agrupados automaticamente (não existe grupo automático para a fatura C6).
 */

export class PayloadFaturaC6InvalidoError extends Error {}

export function validarDeclararFaturaC6Input(input: unknown): DeclararFaturaC6Input {
  if (typeof input !== 'object' || input === null) throw new PayloadFaturaC6InvalidoError('payload ausente')
  const { documentos, documentoEscolhidoId, ano, mes, chaveSolicitacao } = input as Record<string, unknown>
  if (!Array.isArray(documentos) || documentos.length === 0 || !documentos.every((d) => typeof d === 'string' && d.length > 0)) {
    throw new PayloadFaturaC6InvalidoError('documentos inválidos')
  }
  if (typeof documentoEscolhidoId !== 'string' || documentoEscolhidoId.length === 0) throw new PayloadFaturaC6InvalidoError('documentoEscolhidoId inválido')
  if (typeof ano !== 'number' || !Number.isInteger(ano)) throw new PayloadFaturaC6InvalidoError('ano inválido')
  if (typeof mes !== 'number' || !Number.isInteger(mes)) throw new PayloadFaturaC6InvalidoError('mes inválido')
  // Correção pós-auditoria: identifica a AÇÃO HUMANA (um clique em "Declarar"), gerada pela UI — nunca
  // derivada do conteúdo. Obrigatória nesta fronteira (IPC/UI real): sem ela, uma redeclaração legítima
  // após revogar ficaria indistinguível de uma solicitação atrasada e seria sempre recusada.
  if (typeof chaveSolicitacao !== 'string' || chaveSolicitacao.length === 0) throw new PayloadFaturaC6InvalidoError('chaveSolicitacao inválida')
  return { documentos: documentos as string[], documentoEscolhidoId, ano, mes, chaveSolicitacao }
}

export function validarRevogarFaturaC6Input(input: unknown): RevogarFaturaC6Input {
  if (typeof input !== 'object' || input === null) throw new PayloadFaturaC6InvalidoError('payload ausente')
  const { decisaoId } = input as Record<string, unknown>
  if (typeof decisaoId !== 'number' || !Number.isInteger(decisaoId)) throw new PayloadFaturaC6InvalidoError('decisaoId inválido')
  return { decisaoId }
}

const MENSAGEM_POR_MOTIVO: Record<string, string> = {
  'documentos-vazio': 'Selecione ao menos um documento.',
  'documento-nao-encontrado': 'Um dos documentos selecionados não foi encontrado. Atualize a lista e tente novamente.',
  'documento-nao-e-fatura-c6': 'Um dos documentos selecionados não é uma fatura C6.',
  'ano-mes-invalido': 'Informe um mês e ano válidos.',
  'documento-escolhido-fora-do-conjunto': 'O documento escolhido precisa estar entre os documentos marcados.',
  'decisao-inexistente': 'Esta decisão não foi encontrada. Atualize a lista e tente novamente.',
  'decisao-nao-ativa': 'Esta decisão não está mais ativa — pode ter sido revogada ou substituída. Atualize a lista e tente novamente.',
  'chave-solicitacao-nao-mais-valida':
    'Esta solicitação não é mais válida — a decisão original já foi revogada ou substituída por outra. Atualize a lista e declare de novo.',
  'chave-solicitacao-reutilizada-com-conteudo-diferente': 'Falha interna ao identificar esta solicitação. Atualize a lista e tente novamente.',
  invalido: 'Pedido inválido. Nada foi alterado.'
}

/** Leitura que nunca lança: falha vira `estado: 'erro'` (nunca "nenhuma pendência" por engano). */
export async function obterPendenciasFaturaC6(db: Kysely<Database>): Promise<PendenciasFaturaC6Ipc> {
  try {
    const [pendentes, decisoes] = await Promise.all([listarPendenciasFaturaC6Detalhado(db), listarDecisoesFaturaC6(db)])
    // A sugestão é um acréscimo — se falhar, a pendência aparece sem ela.
    const sugestoes = pendentes.length === 0 ? new Map() : await listarSaidasDeExtrato(db).then((s) => sugerirMesDasPendentesC6(db, pendentes, s)).catch(() => new Map())
    return {
      estado: 'ok',
      pendentes: pendentes.map((p) => ({
        sugestao: sugestoes.get(p.documentoFisicoId) ?? null,
        ...(p.versao ? { versao: p.versao } : {}),
        documentoFisicoId: p.documentoFisicoId,
        importadoEm: p.criadoEm,
        itens: p.itensQuantidade,
        total: formatarDinheiro({ centavos: p.itensTotalCentavos }),
        compras: formatarDinheiro({ centavos: p.comprasCentavos }),
        creditos: formatarDinheiro({ centavos: p.creditosCentavos }),
        nomeArquivoOriginal: p.nomeArquivoOriginal
      })),
      decisoesAtivas: decisoes
        .filter((d) => d.estado === 'ativa')
        .map((d) => ({ id: d.id, ano: d.ano, mes: d.mes, documentos: d.documentos, documentoEscolhidoId: d.documentoEscolhidoId, estado: d.estado as 'ativa' }))
    }
  } catch (erro) {
    console.error('[aureon] falha ao obter pendências da fatura C6:', erro)
    return { estado: 'erro' }
  }
}

export async function declararFaturaC6(db: Kysely<Database>, input: DeclararFaturaC6Input): Promise<ResultadoFaturaC6Ipc> {
  try {
    const r = await declararCompetenciaFaturaC6(db, input)
    return { resultado: r.reaproveitado ? 'reaproveitado' : 'aplicado', decisaoId: r.decisaoId, invalidadas: r.invalidadas }
  } catch (erro) {
    const motivo = erro instanceof DecisaoFaturaC6RecusadaError ? erro.codigo : 'invalido'
    console.error('[aureon] falha ao declarar competência da fatura C6:', erro)
    return { resultado: 'recusado', motivo, mensagem: MENSAGEM_POR_MOTIVO[motivo] ?? MENSAGEM_POR_MOTIVO['invalido']! }
  }
}

export async function revogarFaturaC6(db: Kysely<Database>, input: RevogarFaturaC6Input): Promise<ResultadoFaturaC6Ipc> {
  try {
    const r = await revogarCompetenciaFaturaC6(db, input)
    return { resultado: r.reaproveitado ? 'reaproveitado' : 'aplicado', decisaoId: r.decisaoId, invalidadas: r.invalidadas }
  } catch (erro) {
    const motivo = erro instanceof DecisaoFaturaC6RecusadaError ? erro.codigo : 'invalido'
    console.error('[aureon] falha ao revogar competência da fatura C6:', erro)
    return { resultado: 'recusado', motivo, mensagem: MENSAGEM_POR_MOTIVO[motivo] ?? MENSAGEM_POR_MOTIVO['invalido']! }
  }
}
