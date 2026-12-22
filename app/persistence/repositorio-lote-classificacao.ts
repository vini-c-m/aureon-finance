import type { Kysely, Transaction } from 'kysely'
import type { Database } from './schema.js'
import { aplicarCorrecaoClassificacaoNaTransacao, type OpcoesVigenciaCorrecao } from './repositorio-classificacao.js'
import type { AlvoLote } from '../domain/revisao-lote-classificacao.js'
import type { AcoesCorrecaoClassificacao } from '../domain/classificacao.js'
import { aplicarAlias, mapaDeAliases } from './repositorio-categoria-alias.js'
import { tipoLogicoDaLinha } from './repositorio-classificacao.js'

/**
 * Persistência do lote de classificação (Pacote 2B, migration 38). Uma escrita ATÔMICA (tudo ou nada) que passa por
 * `aplicarCorrecaoClassificacaoNaTransacao` — a MESMA correção humana individual (versão própria lida na hora, histórico por campo) —
 * e guarda o snapshot de cada item antes da escrita para reversão. Reverter nunca sobrescreve um movimento alterado depois do lote.
 */

export class RecusaLoteError extends Error {
  constructor(public readonly motivo: 'conflito_versao' | 'vigencia' | 'invalido') {
    super(motivo)
  }
}
export class ChaveLoteReutilizadaError extends Error {}
export class LoteInexistenteError extends Error {}
export class LoteJaRevertidoError extends Error {}

export interface ItemLoteEntrada {
  entidadeDefinitivaId: number
  versaoEsperada: number
}

type Trx = Transaction<Database>

/**
 * Aprendizado OPT-IN ("lembrar esta escolha"): o lote em si NUNCA ensina; só quando a pessoa pede, o PRIMEIRO item (o exemplo da decisão) passa pelo mesmo caminho
 * de uma correção individual — UMA decisão, nunca uma por movimento. `contexto` lê a proveniência ANTES da escrita (ela a limpa); `aplicar` roda DEPOIS, na mesma
 * transação (falha desfaz o lote inteiro).
 */
export interface EnsinoDoLote<C> {
  contexto: (trx: Trx, entidadeDefinitivaId: number) => Promise<C>
  /** Devolve o que o aprendizado realmente fez (o lote informa o resultado verdadeiro, e a prévia o simula pelo mesmo caminho). */
  aplicar: (trx: Trx, contexto: C, args: { entidadeDefinitivaId: number; alterado: boolean }) => Promise<unknown>
}

export interface EntradaRegistrarLote {
  chaveSolicitacao: string
  rotulo: string
  origemTipo: string
  sentido: string
  alvo: AlvoLote
  itens: readonly ItemLoteEntrada[]
  vigencia?: OpcoesVigenciaCorrecao
  ensinar?: EnsinoDoLote<unknown>
}

function acoesDoAlvo(alvo: AlvoLote): AcoesCorrecaoClassificacao {
  const a: AcoesCorrecaoClassificacao = {}
  if (alvo.tipoEconomico !== null) a.tipoEconomico = { acao: 'definir', valor: alvo.tipoEconomico }
  if (alvo.categoria !== null && alvo.subcategoria !== null) {
    a.categoria = { acao: 'definir', valor: alvo.categoria }
    a.subcategoria = { acao: 'definir', valor: alvo.subcategoria }
  }
  return a
}

export async function registrarLote(db: Kysely<Database>, e: EntradaRegistrarLote): Promise<{ loteId: number; aplicados: number; aprendizado?: unknown }> {
  if (e.itens.length === 0) throw new RecusaLoteError('invalido')
  return db.transaction().execute((trx) => registrarLoteNaTransacao(trx, e))
}

class SimulacaoDesfeita extends Error {
  constructor(public readonly resultado: { loteId: number; aplicados: number; aprendizado?: unknown }) {
    super('simulacao')
  }
}

/**
 * A PRÉVIA do lote roda exatamente a mesma gravação (`registrarLoteNaTransacao`) e DESFAZ a transação no fim — nada persiste, e o que ela anuncia é
 * o que a gravação faria naquele estado (inclusive conflito, regra suspensa ou esquecida). Recusas (versão, vigência) propagam como na gravação real.
 */
export async function simularLote(db: Kysely<Database>, e: EntradaRegistrarLote): Promise<{ aplicados: number; aprendizado?: unknown }> {
  if (e.itens.length === 0) throw new RecusaLoteError('invalido')
  try {
    await db.transaction().execute(async (trx) => {
      throw new SimulacaoDesfeita(await registrarLoteNaTransacao(trx, e))
    })
  } catch (erro) {
    if (erro instanceof SimulacaoDesfeita) return { aplicados: erro.resultado.aplicados, aprendizado: erro.resultado.aprendizado }
    throw erro
  }
  throw new Error('simulação do lote não desfeita')
}

async function registrarLoteNaTransacao(trx: Trx, e: EntradaRegistrarLote): Promise<{ loteId: number; aplicados: number; aprendizado?: unknown }> {
  {
    const existente = await trx.selectFrom('classificacao_lote').select('id').where('chave_solicitacao', '=', e.chaveSolicitacao).executeTakeFirst()
    if (existente) throw new ChaveLoteReutilizadaError()
    const agora = new Date().toISOString()
    const lote = await trx
      .insertInto('classificacao_lote')
      .values({
        chave_solicitacao: e.chaveSolicitacao,
        rotulo: e.rotulo,
        origem_tipo: e.origemTipo,
        sentido: e.sentido,
        alvo_json: JSON.stringify(e.alvo),
        quantidade: e.itens.length,
        estado: 'aplicado',
        criado_em: agora,
        revertido_em: null,
        chave_reversao: null
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    const acoes = acoesDoAlvo(e.alvo)
    let aprendizado: unknown
    for (const [indice, item] of e.itens.entries()) {
      const antes = await trx.selectFrom('classificacao_financeira').selectAll().where('entidade_definitiva_id', '=', item.entidadeDefinitivaId).executeTakeFirst()
      // Decisão humana prevalece: nunca sobrescreve movimento já com decisão manual (corrida entre a leitura e a escrita).
      if (antes?.origem === 'manual') throw new RecusaLoteError('conflito_versao')
      const contextoEnsino = indice === 0 && e.ensinar ? await e.ensinar.contexto(trx, item.entidadeDefinitivaId) : undefined
      const r = await aplicarCorrecaoClassificacaoNaTransacao(trx, item.entidadeDefinitivaId, item.versaoEsperada, acoes, { origem: 'manual' }, e.vigencia)
      if (!r.sucesso) throw new RecusaLoteError(r.motivo === 'conflito_versao' ? 'conflito_versao' : 'vigencia')
      if (indice === 0 && e.ensinar) aprendizado = await e.ensinar.aplicar(trx, contextoEnsino, { entidadeDefinitivaId: item.entidadeDefinitivaId, alterado: r.alterado })
      await trx
        .insertInto('classificacao_lote_item')
        .values({
          lote_id: lote.id,
          entidade_definitiva_id: item.entidadeDefinitivaId,
          versao_antes: item.versaoEsperada,
          versao_depois: r.versao,
          snapshot_antes_json: antes ? JSON.stringify(antes) : null,
          revertido: 0,
          motivo_nao_revertido: null
        })
        .execute()
    }
    return { loteId: lote.id, aplicados: e.itens.length, ...(e.ensinar ? { aprendizado } : {}) }
  }
}

export interface ResultadoReversao {
  revertidos: number
  naoRevertidos: number
  /** O lote tinha ensinado uma regra ("lembrar") e ela foi desativada junto (nada apagado). */
  regraDesativada?: boolean
}

/** Chamado dentro da transação de reversão, DEPOIS dos itens: recebe o item-exemplo (o primeiro) e quando o lote nasceu. Devolve se desfez um aprendizado. */
export type AoReverterLote = (trx: Trx, args: { entidadeExemploId: number; loteCriadoEm: string }) => Promise<boolean>

const CAMPOS_HISTORICO = ['tipo_economico', 'categoria', 'subcategoria', 'carteira'] as const
const NOME_CAMPO = { tipo_economico: 'tipoEconomico', categoria: 'categoria', subcategoria: 'subcategoria', carteira: 'carteira' } as const

export async function reverterLote(db: Kysely<Database>, loteId: number, chaveReversao: string, aoReverter?: AoReverterLote): Promise<ResultadoReversao> {
  return db.transaction().execute(async (trx) => {
    const lote = await trx.selectFrom('classificacao_lote').selectAll().where('id', '=', loteId).executeTakeFirst()
    if (!lote) throw new LoteInexistenteError()
    if (lote.estado === 'revertido') throw new LoteJaRevertidoError()
    const reutilizada = await trx.selectFrom('classificacao_lote').select('id').where('chave_reversao', '=', chaveReversao).executeTakeFirst()
    if (reutilizada) throw new ChaveLoteReutilizadaError()
    const itens = await trx.selectFrom('classificacao_lote_item').selectAll().where('lote_id', '=', loteId).where('revertido', '=', 0).execute()
    const aliases = await mapaDeAliases(trx) // categoria renomeada depois do lote: restaura pelo nome VIGENTE, nunca ressuscita o antigo
    const agora = new Date().toISOString()
    let revertidos = 0
    let naoRevertidos = 0
    for (const item of itens) {
      const atual = await trx.selectFrom('classificacao_financeira').selectAll().where('entidade_definitiva_id', '=', item.entidade_definitiva_id).executeTakeFirst()
      // Alterado depois do lote (nova correção, regra, outro lote): a decisão posterior vence — nunca é desfeita aqui.
      if (!atual || atual.versao !== item.versao_depois) {
        naoRevertidos++
        await trx.updateTable('classificacao_lote_item').set({ motivo_nao_revertido: 'alterado-depois-do-lote' }).where('id', '=', item.id).execute()
        continue
      }
      const anterior = item.snapshot_antes_json ? (JSON.parse(item.snapshot_antes_json) as typeof atual) : null
      const parAnterior = anterior?.categoria != null && anterior?.subcategoria != null ? aplicarAlias(aliases, { categoria: anterior.categoria, subcategoria: anterior.subcategoria }) : null
      const restaurado = {
        tipo_economico: anterior?.tipo_economico ?? null,
        tratamento: anterior?.tratamento ?? null,
        terceiro: anterior?.terceiro ?? null,
        regra_terceiros_id: anterior?.regra_terceiros_id ?? null,
        regra_terceiros_versao: anterior?.regra_terceiros_versao ?? null,
        categoria: parAnterior?.categoria ?? anterior?.categoria ?? null,
        subcategoria: parAnterior?.subcategoria ?? anterior?.subcategoria ?? null,
        carteira: anterior?.carteira ?? null,
        origem: anterior?.origem ?? null,
        regra_categorizacao_id: anterior?.regra_categorizacao_id ?? null,
        regra_versao_aplicada: anterior?.regra_versao_aplicada ?? null,
        regra_base_id: anterior?.regra_base_id ?? null,
        regra_base_versao: anterior?.regra_base_versao ?? null,
        mapeamento_emissor_id: anterior?.mapeamento_emissor_id ?? null,
        mapeamento_emissor_versao_aplicada: anterior?.mapeamento_emissor_versao_aplicada ?? null,
        mapeamento_ativo_id: anterior?.mapeamento_ativo_id ?? null,
        mapeamento_ativo_versao_aplicada: anterior?.mapeamento_ativo_versao_aplicada ?? null,
        regra_aprendida_patrimonial_id: anterior?.regra_aprendida_patrimonial_id ?? null,
        regra_aprendida_patrimonial_versao_aplicada: anterior?.regra_aprendida_patrimonial_versao_aplicada ?? null,
        regra_aprendida_transacao_id: anterior?.regra_aprendida_transacao_id ?? null,
        regra_aprendida_transacao_versao_aplicada: anterior?.regra_aprendida_transacao_versao_aplicada ?? null,
        regra_padrao_chave: anterior?.regra_padrao_chave ?? null,
        regra_padrao_versao: anterior?.regra_padrao_versao ?? null
      }
      await trx
        .updateTable('classificacao_financeira')
        .set({ ...restaurado, versao: atual.versao + 1, atualizado_em: agora })
        .where('entidade_definitiva_id', '=', item.entidade_definitiva_id)
        .where('versao', '=', atual.versao)
        .execute()
      // O histórico registra o tipo LÓGICO (CompraTerceiros) e o nome do terceiro, não as colunas de armazenamento.
      const antesLogico = { tipo_economico: tipoLogicoDaLinha(atual), categoria: atual.categoria, subcategoria: atual.subcategoria, carteira: atual.carteira, terceiro: atual.terceiro ?? null }
      const depoisLogico = { tipo_economico: tipoLogicoDaLinha(restaurado), categoria: restaurado.categoria, subcategoria: restaurado.subcategoria, carteira: restaurado.carteira, terceiro: restaurado.terceiro ?? null }
      for (const campo of [...CAMPOS_HISTORICO, 'terceiro'] as const) {
        if (antesLogico[campo] === depoisLogico[campo]) continue
        await trx
          .insertInto('classificacao_historico')
          .values({ entidade_definitiva_id: item.entidade_definitiva_id, campo: campo === 'terceiro' ? 'terceiro' : NOME_CAMPO[campo], valor_anterior: antesLogico[campo], valor_novo: depoisLogico[campo], alterado_em: agora })
          .execute()
      }
      await trx.updateTable('classificacao_lote_item').set({ revertido: 1 }).where('id', '=', item.id).execute()
      revertidos++
    }
    await trx.updateTable('classificacao_lote').set({ estado: 'revertido', revertido_em: agora, chave_reversao: chaveReversao }).where('id', '=', loteId).execute()
    // Aprendizado opt-in feito por este lote: desfeito junto, na mesma transação (o item-exemplo é o primeiro do lote).
    let regraDesativada = false
    if (aoReverter) {
      const exemplo = await trx.selectFrom('classificacao_lote_item').select('entidade_definitiva_id').where('lote_id', '=', loteId).orderBy('id').limit(1).executeTakeFirst()
      if (exemplo) regraDesativada = await aoReverter(trx, { entidadeExemploId: exemplo.entidade_definitiva_id, loteCriadoEm: lote.criado_em })
    }
    return { revertidos, naoRevertidos, regraDesativada }
  })
}

export interface LotePersistido {
  id: number
  rotulo: string
  alvo: AlvoLote
  quantidade: number
  estado: 'aplicado' | 'revertido'
  criadoEm: string
  revertidoEm: string | null
  itensNaoRevertidos: number
}

export async function listarLotes(db: Kysely<Database>, limite = 20): Promise<LotePersistido[]> {
  const lotes = await db.selectFrom('classificacao_lote').selectAll().orderBy('id', 'desc').limit(limite).execute()
  const out: LotePersistido[] = []
  for (const l of lotes) {
    const nao = await db
      .selectFrom('classificacao_lote_item')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('lote_id', '=', l.id)
      .where('motivo_nao_revertido', 'is not', null)
      .where('revertido', '=', 0)
      .executeTakeFirstOrThrow()
    out.push({
      id: l.id,
      rotulo: l.rotulo,
      alvo: JSON.parse(l.alvo_json) as AlvoLote,
      quantidade: l.quantidade,
      estado: l.estado as 'aplicado' | 'revertido',
      criadoEm: l.criado_em,
      revertidoEm: l.revertido_em,
      itensNaoRevertidos: Number(nao.n)
    })
  }
  return out
}

export async function obterLote(db: Kysely<Database>, loteId: number) {
  return db.selectFrom('classificacao_lote').selectAll().where('id', '=', loteId).executeTakeFirst()
}

export async function obterLotePorChave(db: Kysely<Database>, chaveSolicitacao: string): Promise<{ id: number; quantidade: number } | undefined> {
  return db.selectFrom('classificacao_lote').select(['id', 'quantidade']).where('chave_solicitacao', '=', chaveSolicitacao).executeTakeFirst()
}
