import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import {
  listarPosicoesConfirmadas,
  listarReceitasConfirmadas,
  listarTransacoesConfirmadas, buscarIdsDeTransacoes } from '../persistence/repositorio-consulta.js'
import { obterIdsClassificadosPorRegraAprendidaPatrimonial, obterOrigensClassificacao } from '../persistence/repositorio-classificacao.js'
import { excluirBtgAcoesQuandoAtivosPresente, origemDeOrigemTipo } from '../domain/resumo-carteira.js'
import { aindaSemPeriodoResolvido } from './resumo-carteira.js'
import { lerNoRegime, avaliarIndeterminacaoC6, type RegimeLeitura } from './regime-leitura-santander.js'
import { obterVigenciaSantanderParaMovimentacoes, vigenciaIndeterminada } from './vigencia-santander-leitura.js'
import { anexarSugestoesAprendidas } from './aprendizado-despesas.js'
import type { MovimentacaoIpc, PeriodoIpc, PosicaoIpc, ReceitaIpc } from './ipc-contract.js'

/**
 * Orquestração read-only — traduz consultas de entidade definitiva
 * para o contrato seguro de IPC. Erro técnico nunca vaza: devolve lista
 * vazia e loga só no processo principal, mesmo padrão dos demais handlers.
 *
 * `periodo` opcional (Fase 1 — "mês como contexto"): mesmo shape de
 * `Periodo` (app/domain/periodo.ts), redeclarado como `PeriodoIpc` para
 * manter a fronteira de IPC desacoplada do domínio interno. Omitido,
 * preserva o comportamento anterior sem filtro.
 */
export async function consultarMovimentacoes(
  db: Kysely<Database>,
  periodo?: PeriodoIpc,
  /** Regime de vigência Santander: mesma fonte e mesma regra de Home e Financeiro. */
  opcoes: RegimeLeitura = {}
): Promise<MovimentacaoIpc[]> {
  const lista = (await lerNoRegime(db, opcoes, (o) => listarTransacoesConfirmadas(db, periodo, o))).valor
  // Sugestões de regras candidatas (N2/N3): enriquecimento best-effort — nunca derruba a lista nem classifica nada.
  return anexarSugestoesAprendidas(db, lista).catch(() => lista)
}

/** Ids das movimentações que casam com o termo, no MESMO regime de leitura da lista (o texto completo nunca sai do processo principal). */
export async function buscarMovimentacoes(db: Kysely<Database>, termo: string, periodo?: PeriodoIpc, opcoes: RegimeLeitura = {}): Promise<number[]> {
  if (typeof termo !== 'string' || termo.trim() === '' || termo.length > 120) return []
  return (await lerNoRegime(db, opcoes, (o) => buscarIdsDeTransacoes(db, termo, periodo, o))).valor
}

/**
 * Estado da leitura da decisão C6 para Movimentações (`repositorio-decisao-fatura-c6.ts`) — falha aqui já
 * excluiu TODA compra C6 da lista acima (fail-closed, `regime-leitura-santander.ts`); esta consulta só
 * DECLARA o motivo, para a tela nunca apresentar um mês vazio (ou uma lista sem C6) como se fosse um fato
 * confirmado. Sem período: a falha de leitura da tabela de decisão não é específica de um mês.
 */
export async function consultarCompetenciaC6Movimentacoes(db: Kysely<Database>): Promise<{ indeterminado: boolean }> {
  return { indeterminado: await avaliarIndeterminacaoC6(db) }
}

/**
 * Estado de vigência para Movimentações, coerente com a lista: se a guarda falhou (`santanderIndeterminado`) o Santander
 * está fora da lista e o estado é indeterminado — nunca o estado "sem problema" do regime sem filtro.
 */
export async function consultarVigenciaMovimentacoes(db: Kysely<Database>, periodo: PeriodoIpc | undefined, opcoes: RegimeLeitura = {}) {
  const filtro = opcoes.filtroVigenciaSantander === true
  if (filtro && opcoes.santanderIndeterminado === true) return { ...vigenciaIndeterminada(true), totaisNaoConfirmados: true }
  return obterVigenciaSantanderParaMovimentacoes(db, periodo, filtro)
}

/**
 *  (confirmação do usuário
 * "a planilha Ativos é um consolidado"): esta é a lista COMBINADA usada
 * pela tela de Patrimônio (composição/treemap/insights) — nunca decide
 * quais posições entram, mas precisa excluir a duplicação PROVADA (BTG
 * Ações dentro de "Ativos", evidência real de código+valor) antes de
 * qualquer soma usuário-side. `origemTipo`/`documentoFisicoId` nunca saem
 * por IPC (não declarados em `PosicaoIpc`) — só existem para esta exclusão.
 */
export async function consultarPosicoes(db: Kysely<Database>, periodo?: PeriodoIpc): Promise<PosicaoIpc[]> {
  const posicoes = excluirBtgAcoesQuandoAtivosPresente(await listarPosicoesConfirmadas(db, periodo))
  // Origem e proveniência de aprendizado das classificações (selo "Aprendido da sua decisão anterior" em Patrimônio): leitura em lote.
  const ids = posicoes.map((p) => p.id)
  const [origens, aprendidas] = await Promise.all([obterOrigensClassificacao(db, ids), obterIdsClassificadosPorRegraAprendidaPatrimonial(db, ids)])
  return posicoes.map((p) => {
    const { origemTipo: _origemTipo, documentoFisicoId: _documentoFisicoId, ...ipc } = p
    const fonte = origemDeOrigemTipo(p.origemTipo)
    return { ...ipc, ...(fonte ? { fonte } : {}), origem: origens.get(p.id) ?? null, aprendidaDeDecisaoAnterior: aprendidas.has(p.id), aindaSemPeriodoResolvido: aindaSemPeriodoResolvido(p) }
  })
}

export async function consultarReceitas(db: Kysely<Database>, periodo?: PeriodoIpc): Promise<ReceitaIpc[]> {
  return listarReceitasConfirmadas(db, periodo)
}
