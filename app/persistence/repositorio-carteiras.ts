import type { Kysely } from 'kysely'
import type { Database } from './schema.js'

/**
 * Persistência de carteiras do usuário e declarações por ativo (migration 32). A unicidade do nome (sem caixa/acento) é garantida
 * pelo banco, não só pela checagem prévia.
 */
export class CarteiraError extends Error {
  constructor(readonly codigo: 'ja-existe' | 'nao-existe' | 'em-uso') {
    super(`carteira: ${codigo}`)
  }
}

export interface CarteiraLinha {
  chave: string
  nome: string
  quantidadeAtivos: number
}

export interface DeclaracaoAtivoLinha {
  chaveAtivo: string
  carteiraChave: string | null
  participacaoPontosBase: number | null
}

export async function listarCarteiras(db: Kysely<Database>): Promise<CarteiraLinha[]> {
  const carteiras = await db.selectFrom('carteira_usuario').selectAll().orderBy('nome_chave').execute()
  const uso = await db
    .selectFrom('ativo_declaracao_usuario')
    .select(['carteira_id', (eb) => eb.fn.countAll<number>().as('qtd')])
    .where('carteira_id', 'is not', null)
    .groupBy('carteira_id')
    .execute()
  const qtd = new Map(uso.map((u) => [u.carteira_id, Number(u.qtd)]))
  return carteiras.map((c) => ({ chave: c.chave, nome: c.nome, quantidadeAtivos: qtd.get(c.id) ?? 0 }))
}

function ehViolacaoUnica(e: unknown): boolean {
  return e instanceof Error && /UNIQUE constraint failed/i.test(e.message)
}

export async function criarCarteira(db: Kysely<Database>, chave: string, nome: string, nomeChave: string, agora: string): Promise<void> {
  try {
    await db.insertInto('carteira_usuario').values({ chave, nome, nome_chave: nomeChave, criado_em: agora, atualizado_em: agora }).execute()
  } catch (e) {
    if (ehViolacaoUnica(e)) throw new CarteiraError('ja-existe')
    throw e
  }
}

export async function renomearCarteira(db: Kysely<Database>, chave: string, nome: string, nomeChave: string, agora: string): Promise<void> {
  let r
  try {
    r = await db.updateTable('carteira_usuario').set({ nome, nome_chave: nomeChave, atualizado_em: agora }).where('chave', '=', chave).executeTakeFirst()
  } catch (e) {
    if (ehViolacaoUnica(e)) throw new CarteiraError('ja-existe')
    throw e
  }
  if (Number(r.numUpdatedRows) !== 1) throw new CarteiraError('nao-existe')
}

/** Só exclui carteira sem ativos atribuídos; nunca desvincula em silêncio. */
export async function excluirCarteira(db: Kysely<Database>, chave: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const c = await trx.selectFrom('carteira_usuario').select('id').where('chave', '=', chave).executeTakeFirst()
    if (!c) throw new CarteiraError('nao-existe')
    const uso = await trx.selectFrom('ativo_declaracao_usuario').select('chave_ativo').where('carteira_id', '=', c.id).executeTakeFirst()
    if (uso) throw new CarteiraError('em-uso')
    await trx.deleteFrom('carteira_usuario').where('id', '=', c.id).execute()
  })
}

export async function listarDeclaracoes(db: Kysely<Database>): Promise<DeclaracaoAtivoLinha[]> {
  const linhas = await db
    .selectFrom('ativo_declaracao_usuario as d')
    .leftJoin('carteira_usuario as c', 'c.id', 'd.carteira_id')
    .select(['d.chave_ativo', 'c.chave as carteira_chave', 'd.participacao_pontos_base'])
    .orderBy('d.chave_ativo')
    .execute()
  return linhas.map((l) => ({ chaveAtivo: l.chave_ativo, carteiraChave: l.carteira_chave, participacaoPontosBase: l.participacao_pontos_base }))
}

/** Define (substitui) a declaração do ativo. Sem carteira e sem participação = sem declaração → a linha é removida. */
export async function declararAtivo(
  db: Kysely<Database>,
  chaveAtivo: string,
  carteiraChave: string | null,
  participacaoPontosBase: number | null,
  agora: string
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    let carteiraId: number | null = null
    if (carteiraChave !== null) {
      const c = await trx.selectFrom('carteira_usuario').select('id').where('chave', '=', carteiraChave).executeTakeFirst()
      if (!c) throw new CarteiraError('nao-existe')
      carteiraId = c.id
    }
    if (carteiraId === null && participacaoPontosBase === null) {
      await trx.deleteFrom('ativo_declaracao_usuario').where('chave_ativo', '=', chaveAtivo).execute()
      return
    }
    await trx
      .insertInto('ativo_declaracao_usuario')
      .values({ chave_ativo: chaveAtivo, carteira_id: carteiraId, participacao_pontos_base: participacaoPontosBase, atualizado_em: agora })
      .onConflict((oc) => oc.column('chave_ativo').doUpdateSet({ carteira_id: carteiraId, participacao_pontos_base: participacaoPontosBase, atualizado_em: agora }))
      .execute()
  })
}
