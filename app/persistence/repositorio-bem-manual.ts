import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import type { DadosBemManual } from '../domain/bem-manual.js'

/**
 * Persistência do bem manual (migration 28). Nada é apagado: remover muda o estado e registra; editar registra o histórico por
 * campo (mesmo padrão de `receita_manual_historico` e `classificacao_historico`). Controle otimista de versão; idempotência pela
 * chave de solicitação (gerada pelo renderer, única).
 */

export class ConflitoVersaoBemManualError extends Error {}

export interface BemManualLinha {
  id: number
  descricao: string
  tipo: string
  valorCentavos: number
  dataReferencia: string
  origem: 'manual'
  estado: 'ativo' | 'removido'
  chaveSolicitacao: string
  versao: number
  motivoRemocao: string | null
  criadoEm: string
  atualizadoEm: string
  removidoEm: string | null
}

type LinhaBruta = Awaited<ReturnType<typeof selecionar>>[number]
function selecionar(db: Kysely<Database>) {
  return db.selectFrom('bem_manual').selectAll().orderBy('id').execute()
}
function paraLinha(l: LinhaBruta): BemManualLinha {
  return {
    id: l.id,
    descricao: l.descricao,
    tipo: l.tipo,
    valorCentavos: l.valor_centavos,
    dataReferencia: l.data_referencia,
    origem: 'manual',
    estado: l.estado as 'ativo' | 'removido',
    chaveSolicitacao: l.chave_solicitacao,
    versao: l.versao,
    motivoRemocao: l.motivo_remocao,
    criadoEm: l.criado_em,
    atualizadoEm: l.atualizado_em,
    removidoEm: l.removido_em
  }
}

export async function obterBemPorChave(db: Kysely<Database>, chave: string): Promise<BemManualLinha | undefined> {
  const l = await db.selectFrom('bem_manual').selectAll().where('chave_solicitacao', '=', chave).executeTakeFirst()
  return l ? paraLinha(l) : undefined
}

export async function listarBens(db: Kysely<Database>, incluirRemovidos: boolean): Promise<BemManualLinha[]> {
  let q = db.selectFrom('bem_manual').selectAll().orderBy('data_referencia', 'desc').orderBy('id')
  if (!incluirRemovidos) q = q.where('estado', '=', 'ativo')
  return (await q.execute()).map(paraLinha)
}

export async function inserirBem(db: Kysely<Database>, dados: DadosBemManual, chave: string, agora: string): Promise<number> {
  const r = await db
    .insertInto('bem_manual')
    .values({
      descricao: dados.descricao,
      tipo: dados.tipo,
      valor_centavos: dados.valorCentavos,
      data_referencia: dados.dataReferencia,
      origem: 'manual',
      estado: 'ativo',
      chave_solicitacao: chave,
      versao: 1,
      motivo_remocao: null,
      criado_em: agora,
      atualizado_em: agora,
      removido_em: null
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  await db.insertInto('bem_manual_historico').values({ bem_id: r.id, campo: 'registro', valor_anterior: null, valor_novo: 'criado', alterado_em: agora }).execute()
  return r.id
}

const CAMPOS: readonly { campo: keyof DadosBemManual; coluna: 'descricao' | 'tipo' | 'valor_centavos' | 'data_referencia' }[] = [
  { campo: 'descricao', coluna: 'descricao' },
  { campo: 'tipo', coluna: 'tipo' },
  { campo: 'valorCentavos', coluna: 'valor_centavos' },
  { campo: 'dataReferencia', coluna: 'data_referencia' }
]

const texto = (v: string | number | null) => (v === null ? null : String(v))

/** Atualiza com controle otimista de versão; registra UMA linha de histórico por campo que mudou. Devolve os campos alterados (vazio = nada mudou, nada escrito). */
export async function atualizarBem(db: Kysely<Database>, atual: BemManualLinha, versaoEsperada: number, novos: DadosBemManual, agora: string): Promise<string[]> {
  if (atual.versao !== versaoEsperada) throw new ConflitoVersaoBemManualError('versão do bem mudou')
  const alterados = CAMPOS.filter(({ campo }) => atual[campo] !== novos[campo]).map(({ campo }) => campo as string)
  if (alterados.length === 0) return []
  const r = await db
    .updateTable('bem_manual')
    .set({
      descricao: novos.descricao,
      tipo: novos.tipo,
      valor_centavos: novos.valorCentavos,
      data_referencia: novos.dataReferencia,
      versao: atual.versao + 1,
      atualizado_em: agora
    })
    .where('id', '=', atual.id)
    .where('versao', '=', versaoEsperada)
    .where('estado', '=', 'ativo')
    .executeTakeFirst()
  if (Number(r.numUpdatedRows) !== 1) throw new ConflitoVersaoBemManualError('bem mudou durante a edição')
  for (const { campo } of CAMPOS.filter(({ campo }) => alterados.includes(campo))) {
    await db
      .insertInto('bem_manual_historico')
      .values({ bem_id: atual.id, campo, valor_anterior: texto(atual[campo]), valor_novo: texto(novos[campo]), alterado_em: agora })
      .execute()
  }
  return alterados
}

export async function removerBemNoBanco(db: Kysely<Database>, atual: BemManualLinha, versaoEsperada: number, motivo: string | null, agora: string): Promise<void> {
  if (atual.versao !== versaoEsperada) throw new ConflitoVersaoBemManualError('versão do bem mudou')
  const r = await db
    .updateTable('bem_manual')
    .set({ estado: 'removido', versao: atual.versao + 1, motivo_remocao: motivo, atualizado_em: agora, removido_em: agora })
    .where('id', '=', atual.id)
    .where('versao', '=', versaoEsperada)
    .where('estado', '=', 'ativo')
    .executeTakeFirst()
  if (Number(r.numUpdatedRows) !== 1) throw new ConflitoVersaoBemManualError('bem mudou durante a remoção')
  await db.insertInto('bem_manual_historico').values({ bem_id: atual.id, campo: 'estado', valor_anterior: 'ativo', valor_novo: 'removido', alterado_em: agora }).execute()
}

export interface HistoricoBemLinha {
  campo: string
  valorAnterior: string | null
  valorNovo: string | null
  alteradoEm: string
}

export async function historicoDoBem(db: Kysely<Database>, bemId: number): Promise<HistoricoBemLinha[]> {
  const linhas = await db.selectFrom('bem_manual_historico').selectAll().where('bem_id', '=', bemId).orderBy('id').execute()
  return linhas.map((h) => ({ campo: h.campo, valorAnterior: h.valor_anterior, valorNovo: h.valor_novo, alteradoEm: h.alterado_em }))
}
