import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import type { DadosReceitaManual, DecisaoAtiva, TipoCandidato, TipoDecisao } from '../domain/receita-manual.js'

/**
 * Persistência da receita manual (migration 22). Nada é apagado: cancelar muda o estado e registra; editar registra o
 * histórico por campo (padrão de `classificacao_historico`). Decisões de coincidência referenciam o candidato documental
 * por identidade (`candidato_ref`) — o crédito documental NUNCA é copiado para cá. Escritas que envolvem mais de uma tabela
 * devem ser chamadas dentro de uma transação (`trx`) pela aplicação.
 */

export class ConflitoVersaoReceitaManualError extends Error {}

export interface ReceitaManualLinha {
  id: number
  descricao: string
  valorCentavos: number
  dataRecebimento: string
  categoria: string
  subcategoria: string | null
  origem: 'manual'
  estado: 'ativa' | 'cancelada'
  chaveSolicitacao: string
  versao: number
  motivoCancelamento: string | null
  criadoEm: string
  atualizadoEm: string
  canceladoEm: string | null
}

type LinhaBruta = Awaited<ReturnType<typeof selecionar>>[number]
function selecionar(db: Kysely<Database>) {
  return db.selectFrom('receita_manual').selectAll().orderBy('id').execute()
}
function paraLinha(l: LinhaBruta): ReceitaManualLinha {
  return {
    id: l.id,
    descricao: l.descricao,
    valorCentavos: l.valor_centavos,
    dataRecebimento: l.data_recebimento,
    categoria: l.categoria,
    subcategoria: l.subcategoria,
    origem: 'manual',
    estado: l.estado as 'ativa' | 'cancelada',
    chaveSolicitacao: l.chave_solicitacao,
    versao: l.versao,
    motivoCancelamento: l.motivo_cancelamento,
    criadoEm: l.criado_em,
    atualizadoEm: l.atualizado_em,
    canceladoEm: l.cancelado_em
  }
}

export async function obterReceitaPorId(db: Kysely<Database>, id: number): Promise<ReceitaManualLinha | undefined> {
  const l = await db.selectFrom('receita_manual').selectAll().where('id', '=', id).executeTakeFirst()
  return l ? paraLinha(l) : undefined
}

export async function obterReceitaPorChave(db: Kysely<Database>, chave: string): Promise<ReceitaManualLinha | undefined> {
  const l = await db.selectFrom('receita_manual').selectAll().where('chave_solicitacao', '=', chave).executeTakeFirst()
  return l ? paraLinha(l) : undefined
}

export async function listarReceitas(db: Kysely<Database>, incluirCanceladas: boolean): Promise<ReceitaManualLinha[]> {
  let q = db.selectFrom('receita_manual').selectAll().orderBy('data_recebimento').orderBy('id')
  if (!incluirCanceladas) q = q.where('estado', '=', 'ativa')
  return (await q.execute()).map(paraLinha)
}

/** Meses (ano, mês) com pelo menos uma receita manual ATIVA, pela data efetiva de recebimento — alimenta o seletor de meses do Financeiro. */
export async function listarMesesComReceitaManual(db: Kysely<Database>): Promise<{ ano: number; mes: number }[]> {
  const linhas = await db.selectFrom('receita_manual').select('data_recebimento').where('estado', '=', 'ativa').execute()
  const vistos = new Map<number, { ano: number; mes: number }>()
  for (const l of linhas) {
    const ano = Number(l.data_recebimento.slice(0, 4))
    const mes = Number(l.data_recebimento.slice(5, 7))
    vistos.set(ano * 12 + mes, { ano, mes })
  }
  return [...vistos.entries()].sort(([a], [b]) => a - b).map(([, p]) => p)
}

export async function inserirReceita(db: Kysely<Database>, dados: DadosReceitaManual, chave: string, agora: string): Promise<number> {
  const r = await db
    .insertInto('receita_manual')
    .values({
      descricao: dados.descricao,
      valor_centavos: dados.valorCentavos,
      data_recebimento: dados.dataRecebimento,
      categoria: dados.categoria,
      subcategoria: dados.subcategoria,
      origem: 'manual',
      estado: 'ativa',
      chave_solicitacao: chave,
      versao: 1,
      motivo_cancelamento: null,
      criado_em: agora,
      atualizado_em: agora,
      cancelado_em: null
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  await db.insertInto('receita_manual_historico').values({ receita_id: r.id, campo: 'registro', valor_anterior: null, valor_novo: 'criada', alterado_em: agora }).execute()
  return r.id
}

const CAMPOS: readonly { campo: keyof DadosReceitaManual; coluna: 'descricao' | 'valor_centavos' | 'data_recebimento' | 'categoria' | 'subcategoria' }[] = [
  { campo: 'descricao', coluna: 'descricao' },
  { campo: 'valorCentavos', coluna: 'valor_centavos' },
  { campo: 'dataRecebimento', coluna: 'data_recebimento' },
  { campo: 'categoria', coluna: 'categoria' },
  { campo: 'subcategoria', coluna: 'subcategoria' }
]

const texto = (v: string | number | null) => (v === null ? null : String(v))

/** Atualiza com controle otimista de versão; registra UMA linha de histórico por campo que mudou. Devolve os campos alterados (vazio = nada mudou, nada escrito). */
export async function atualizarReceita(db: Kysely<Database>, atual: ReceitaManualLinha, versaoEsperada: number, novos: DadosReceitaManual, agora: string): Promise<string[]> {
  if (atual.versao !== versaoEsperada) throw new ConflitoVersaoReceitaManualError('versão da receita mudou')
  const alterados = CAMPOS.filter(({ campo }) => atual[campo] !== novos[campo]).map(({ campo }) => campo as string)
  if (alterados.length === 0) return []
  const r = await db
    .updateTable('receita_manual')
    .set({
      descricao: novos.descricao,
      valor_centavos: novos.valorCentavos,
      data_recebimento: novos.dataRecebimento,
      categoria: novos.categoria,
      subcategoria: novos.subcategoria,
      versao: atual.versao + 1,
      atualizado_em: agora
    })
    .where('id', '=', atual.id)
    .where('versao', '=', versaoEsperada)
    .where('estado', '=', 'ativa')
    .executeTakeFirst()
  if (Number(r.numUpdatedRows) !== 1) throw new ConflitoVersaoReceitaManualError('receita mudou durante a edição')
  for (const { campo } of CAMPOS.filter(({ campo }) => alterados.includes(campo))) {
    await db
      .insertInto('receita_manual_historico')
      .values({ receita_id: atual.id, campo, valor_anterior: texto(atual[campo]), valor_novo: texto(novos[campo]), alterado_em: agora })
      .execute()
  }
  return alterados
}

export async function cancelarReceitaNoBanco(db: Kysely<Database>, atual: ReceitaManualLinha, versaoEsperada: number, motivo: string | null, agora: string): Promise<void> {
  if (atual.versao !== versaoEsperada) throw new ConflitoVersaoReceitaManualError('versão da receita mudou')
  const r = await db
    .updateTable('receita_manual')
    .set({ estado: 'cancelada', versao: atual.versao + 1, motivo_cancelamento: motivo, atualizado_em: agora, cancelado_em: agora })
    .where('id', '=', atual.id)
    .where('versao', '=', versaoEsperada)
    .where('estado', '=', 'ativa')
    .executeTakeFirst()
  if (Number(r.numUpdatedRows) !== 1) throw new ConflitoVersaoReceitaManualError('receita mudou durante o cancelamento')
  await db.insertInto('receita_manual_historico').values({ receita_id: atual.id, campo: 'estado', valor_anterior: 'ativa', valor_novo: 'cancelada', alterado_em: agora }).execute()
}

export interface HistoricoReceitaManualLinha {
  campo: string
  valorAnterior: string | null
  valorNovo: string | null
  alteradoEm: string
}
export async function listarHistoricoReceita(db: Kysely<Database>, receitaId: number): Promise<HistoricoReceitaManualLinha[]> {
  const l = await db.selectFrom('receita_manual_historico').selectAll().where('receita_id', '=', receitaId).orderBy('id').execute()
  return l.map((x) => ({ campo: x.campo, valorAnterior: x.valor_anterior, valorNovo: x.valor_novo, alteradoEm: x.alterado_em }))
}

// ---------------------------------------------------------------------------------------------- decisões

export interface DecisaoLinha extends DecisaoAtiva {
  receitaId: number
  candidatoDocumentoId: string | null
  estado: string
  motivoEstado: string | null
  chaveSolicitacao: string
  versao: number
  criadoEm: string
  atualizadoEm: string
}

function paraDecisao(l: {
  id: number
  receita_id: number
  candidato_ref: string
  candidato_tipo: string
  candidato_documento_id: string | null
  tipo: string
  estado: string
  motivo_estado: string | null
  chave_solicitacao: string
  versao: number
  criado_em: string
  atualizado_em: string
}): DecisaoLinha {
  return {
    id: l.id,
    receitaId: l.receita_id,
    candidatoRef: l.candidato_ref,
    candidatoTipo: l.candidato_tipo as TipoCandidato,
    candidatoDocumentoId: l.candidato_documento_id,
    tipo: l.tipo as TipoDecisao,
    estado: l.estado,
    motivoEstado: l.motivo_estado,
    chaveSolicitacao: l.chave_solicitacao,
    versao: l.versao,
    criadoEm: l.criado_em,
    atualizadoEm: l.atualizado_em
  }
}

export async function listarDecisoes(db: Kysely<Database>, receitaId: number, somenteAtivas: boolean): Promise<DecisaoLinha[]> {
  let q = db.selectFrom('receita_manual_decisao').selectAll().where('receita_id', '=', receitaId).orderBy('id')
  if (somenteAtivas) q = q.where('estado', '=', 'ativa')
  return (await q.execute()).map(paraDecisao)
}

export async function obterDecisaoPorId(db: Kysely<Database>, id: number): Promise<DecisaoLinha | undefined> {
  const l = await db.selectFrom('receita_manual_decisao').selectAll().where('id', '=', id).executeTakeFirst()
  return l ? paraDecisao(l) : undefined
}

export async function obterDecisaoPorChave(db: Kysely<Database>, chave: string): Promise<DecisaoLinha | undefined> {
  const l = await db.selectFrom('receita_manual_decisao').selectAll().where('chave_solicitacao', '=', chave).executeTakeFirst()
  return l ? paraDecisao(l) : undefined
}

/** Outra receita ATIVA já vinculou este candidato documental? (um crédito documental é o mesmo fato de no máximo UMA receita manual). */
export async function receitaQueVinculouCandidato(db: Kysely<Database>, candidatoRef: string): Promise<number | null> {
  const l = await db.selectFrom('receita_manual_decisao').select('receita_id').where('candidato_ref', '=', candidatoRef).where('estado', '=', 'ativa').where('tipo', '=', 'vincular').executeTakeFirst()
  return l?.receita_id ?? null
}

export async function inserirDecisao(
  db: Kysely<Database>,
  d: { receitaId: number; candidatoRef: string; candidatoTipo: TipoCandidato; candidatoDocumentoId: string | null; tipo: TipoDecisao; chave: string },
  agora: string
): Promise<number> {
  const r = await db
    .insertInto('receita_manual_decisao')
    .values({
      receita_id: d.receitaId,
      candidato_ref: d.candidatoRef,
      candidato_tipo: d.candidatoTipo,
      candidato_documento_id: d.candidatoDocumentoId,
      tipo: d.tipo,
      estado: 'ativa',
      motivo_estado: null,
      chave_solicitacao: d.chave,
      versao: 1,
      criado_em: agora,
      atualizado_em: agora
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  await db.insertInto('receita_manual_decisao_historico').values({ decisao_id: r.id, estado_anterior: null, estado_novo: 'ativa', motivo: d.tipo, alterado_em: agora }).execute()
  return r.id
}

export async function mudarEstadoDecisao(db: Kysely<Database>, decisao: DecisaoLinha, para: 'revogada' | 'invalidada' | 'substituida', motivo: string, agora: string): Promise<boolean> {
  const r = await db
    .updateTable('receita_manual_decisao')
    .set({ estado: para, motivo_estado: motivo, versao: decisao.versao + 1, atualizado_em: agora })
    .where('id', '=', decisao.id)
    .where('estado', '=', 'ativa')
    .where('versao', '=', decisao.versao)
    .executeTakeFirst()
  if (Number(r.numUpdatedRows) !== 1) return false
  await db.insertInto('receita_manual_decisao_historico').values({ decisao_id: decisao.id, estado_anterior: 'ativa', estado_novo: para, motivo, alterado_em: agora }).execute()
  return true
}

export interface HistoricoDecisaoLinha {
  estadoAnterior: string | null
  estadoNovo: string
  motivo: string | null
  alteradoEm: string
}
export async function listarHistoricoDecisao(db: Kysely<Database>, decisaoId: number): Promise<HistoricoDecisaoLinha[]> {
  const l = await db.selectFrom('receita_manual_decisao_historico').selectAll().where('decisao_id', '=', decisaoId).orderBy('id').execute()
  return l.map((x) => ({ estadoAnterior: x.estado_anterior, estadoNovo: x.estado_novo, motivo: x.motivo, alteradoEm: x.alterado_em }))
}
