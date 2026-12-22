import { sql, type Kysely, type Transaction } from 'kysely'
import type { Database } from './schema.js'
import { chaveParCategoria } from '../domain/categoria-usuario.js'
import type { EntradaTaxonomia } from '../domain/taxonomia.js'

/**
 * Renomear/reorganizar categorias de DESPESAS, inclusive as já usadas e as que vêm da referência ou do padrão.
 *
 * Um ALIAS persistente (`categoria_alias`: par antigo → par novo) é a fonte da verdade da mudança: a importação da planilha de referência e a taxonomia
 * padrão passam por ele, então o nome antigo NÃO ressuscita na próxima abertura. No momento da mudança, uma transação atualiza o que aponta para o par
 * antigo — classificações (com histórico campo a campo), regras importadas, mapeamentos, regras aprendidas, receitas manuais ativas. Valores, datas e
 * totais NUNCA mudam; o total geral é o mesmo, só os subtotais por categoria se movem. Conflitos (a regra já existe no par novo) viram "necessita revisão"
 * em vez de apagar. Não se reaplica nada a lançamentos que não apontavam para o par.
 */
export type ParCategoria = { categoria: string; subcategoria: string }

export class RenomeacaoCategoriaRecusadaError extends Error {
  constructor(readonly codigo: 'nao-existe' | 'ja-existe' | 'igual' | 'em-uso-por-outro-alias') {
    super(codigo)
  }
}

type Db = Kysely<Database> | Transaction<Database>

export interface PreviaRenomeacaoCategoria {
  existe: boolean
  destinoExiste: boolean
  classificacoes: number
  regrasImportadas: number
  mapeamentos: number
  regrasAprendidas: number
  receitasManuais: number
}

export interface ResultadoRenomeacaoCategoria extends PreviaRenomeacaoCategoria {
  aliasId: number
}

const igual = (a: ParCategoria, b: ParCategoria) => chaveParCategoria(a.categoria, a.subcategoria) === chaveParCategoria(b.categoria, b.subcategoria)

/** Mapa par antigo (chave normalizada) → par novo, só dos aliases ATIVOS. Aplicado UMA vez (a cadeia A→B→C já é achatada na gravação). */
export async function mapaDeAliases(db: Db): Promise<Map<string, ParCategoria>> {
  const linhas = await db.selectFrom('categoria_alias').select(['categoria_antiga', 'subcategoria_antiga', 'categoria_nova', 'subcategoria_nova']).where('estado', '=', 'ativa').where('dominio', '=', 'despesas').execute()
  return new Map(linhas.map((l) => [chaveParCategoria(l.categoria_antiga, l.subcategoria_antiga), { categoria: l.categoria_nova, subcategoria: l.subcategoria_nova }]))
}

export function aplicarAlias<T extends ParCategoria>(mapa: ReadonlyMap<string, ParCategoria>, entrada: T): T {
  const novo = mapa.get(chaveParCategoria(entrada.categoria, entrada.subcategoria))
  return novo ? { ...entrada, categoria: novo.categoria, subcategoria: novo.subcategoria } : entrada
}

export function aplicarAliasEmLista<T extends ParCategoria>(mapa: ReadonlyMap<string, ParCategoria>, entradas: readonly T[]): T[] {
  return mapa.size === 0 ? [...entradas] : entradas.map((e) => aplicarAlias(mapa, e))
}

async function n(db: Db, consulta: ReturnType<typeof sql<{ n: number }>>): Promise<number> {
  return Number((await consulta.execute(db)).rows[0]?.n ?? 0)
}

async function efetivaExiste(db: Db, padrao: readonly EntradaTaxonomia[], par: ParCategoria, mapa: ReadonlyMap<string, ParCategoria>): Promise<boolean> {
  const alvo = chaveParCategoria(par.categoria, par.subcategoria)
  const persistidas = await db.selectFrom('categoria_taxonomia').select(['categoria', 'subcategoria']).execute()
  if (persistidas.some((p) => chaveParCategoria(p.categoria, p.subcategoria) === alvo)) return true
  // par do padrão do código só conta se NÃO foi renomeado (alias com origem nele)
  return !mapa.has(alvo) && padrao.some((p) => chaveParCategoria(p.categoria, p.subcategoria) === alvo)
}

export async function previaRenomeacao(db: Db, padrao: readonly EntradaTaxonomia[], de: ParCategoria, para: ParCategoria): Promise<PreviaRenomeacaoCategoria> {
  const mapa = await mapaDeAliases(db)
  const { categoria: c, subcategoria: s } = de
  return {
    existe: await efetivaExiste(db, padrao, de, mapa),
    destinoExiste: await efetivaExiste(db, padrao, para, mapa),
    classificacoes: await n(db, sql<{ n: number }>`SELECT COUNT(*) n FROM classificacao_financeira cf JOIN entidade_definitiva ed ON ed.id = cf.entidade_definitiva_id WHERE ed.tipo = 'transacao' AND cf.categoria = ${c} AND cf.subcategoria = ${s}`),
    regrasImportadas: await n(db, sql<{ n: number }>`SELECT COUNT(*) n FROM regra_categorizacao WHERE categoria = ${c} AND subcategoria = ${s}`),
    mapeamentos: await n(db, sql<{ n: number }>`SELECT COUNT(*) n FROM mapeamento_categoria_emissor WHERE categoria = ${c} AND subcategoria = ${s}`),
    regrasAprendidas: await n(db, sql<{ n: number }>`SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao WHERE categoria = ${c} AND subcategoria = ${s}`),
    receitasManuais: await n(db, sql<{ n: number }>`SELECT COUNT(*) n FROM receita_manual WHERE estado = 'ativa' AND categoria = ${c} AND subcategoria = ${s}`)
  }
}

export async function renomearPar(
  db: Kysely<Database>,
  args: { padrao: readonly EntradaTaxonomia[]; de: ParCategoria; para: ParCategoria; permitirMesclar: boolean }
): Promise<ResultadoRenomeacaoCategoria> {
  const { de, para } = args
  if (igual(de, para)) throw new RenomeacaoCategoriaRecusadaError('igual')
  return db.transaction().execute(async (trx) => {
    const previa = await previaRenomeacao(trx, args.padrao, de, para)
    if (!previa.existe) throw new RenomeacaoCategoriaRecusadaError('nao-existe')
    if (previa.destinoExiste && !args.permitirMesclar) throw new RenomeacaoCategoriaRecusadaError('ja-existe')
    const quando = new Date().toISOString()

    // 1) alias persistente. O nome `para` volta a ser o nome vivo: um alias que o tinha como origem deixa de valer. Cadeias são achatadas (quem apontava para `de` passa a apontar para `para`).
    await trx.updateTable('categoria_alias').set({ estado: 'desfeita', desfeito_em: quando }).where('estado', '=', 'ativa').where('dominio', '=', 'despesas').where('categoria_antiga', '=', para.categoria).where('subcategoria_antiga', '=', para.subcategoria).execute()
    await trx.updateTable('categoria_alias').set({ categoria_nova: para.categoria, subcategoria_nova: para.subcategoria }).where('estado', '=', 'ativa').where('dominio', '=', 'despesas').where('categoria_nova', '=', de.categoria).where('subcategoria_nova', '=', de.subcategoria).execute()
    const alias = await trx
      .insertInto('categoria_alias')
      .values({ dominio: 'despesas', categoria_antiga: de.categoria, subcategoria_antiga: de.subcategoria, categoria_nova: para.categoria, subcategoria_nova: para.subcategoria, estado: 'ativa', criado_em: quando, desfeito_em: null })
      .returning('id')
      .executeTakeFirstOrThrow()

    // 2) taxonomia persistida: o par novo existe (origem do usuário se não existia); o antigo sai
    const novoJa = await trx.selectFrom('categoria_taxonomia').select('id').where('categoria', '=', para.categoria).where('subcategoria', '=', para.subcategoria).executeTakeFirst()
    const fonte = await trx.selectFrom('categoria_taxonomia').select('origem').where('categoria', '=', de.categoria).where('subcategoria', '=', de.subcategoria).executeTakeFirst()
    // O par novo herda a origem do antigo: uma categoria da referência renomeada continua sendo base de reconciliação das regras importadas (a planilha chega já com o nome novo).
    if (!novoJa) await trx.insertInto('categoria_taxonomia').values({ categoria: para.categoria, subcategoria: para.subcategoria, criado_em: quando, origem: fonte?.origem ?? 'usuario' }).execute()
    await trx.deleteFrom('categoria_taxonomia').where('categoria', '=', de.categoria).where('subcategoria', '=', de.subcategoria).execute()

    // 3) classificações das transações (histórico campo a campo; valor/data/payload intactos)
    for (const campo of ['categoria', 'subcategoria'] as const) {
      if (de[campo] === para[campo]) continue
      await sql`INSERT INTO classificacao_historico (entidade_definitiva_id, campo, valor_anterior, valor_novo, alterado_em)
        SELECT cf.entidade_definitiva_id, ${campo}, ${de[campo]}, ${para[campo]}, ${quando} FROM classificacao_financeira cf JOIN entidade_definitiva ed ON ed.id = cf.entidade_definitiva_id
        WHERE ed.tipo = 'transacao' AND cf.categoria = ${de.categoria} AND cf.subcategoria = ${de.subcategoria}`.execute(trx)
    }
    await sql`UPDATE classificacao_financeira SET categoria = ${para.categoria}, subcategoria = ${para.subcategoria}, versao = versao + 1, atualizado_em = ${quando}
      WHERE categoria = ${de.categoria} AND subcategoria = ${de.subcategoria} AND entidade_definitiva_id IN (SELECT id FROM entidade_definitiva WHERE tipo = 'transacao')`.execute(trx)

    // 4) regras importadas e mapeamentos: muda o alvo; se a mesma chave já existe no par novo, o antigo fica "necessita revisão" (nunca é apagado)
    for (const tabela of ['regra_categorizacao', 'mapeamento_categoria_emissor'] as const) {
      const chave = tabela === 'regra_categorizacao' ? 'chave_normalizada' : 'chave_normalizada'
      await sql`UPDATE ${sql.table(tabela)} SET estado = 'necessita_revisao', motivo_revisao = 'categoria_fora_do_plano', versao = versao + 1, atualizado_em = ${quando}
        WHERE categoria = ${de.categoria} AND subcategoria = ${de.subcategoria}
        AND EXISTS (SELECT 1 FROM ${sql.table(tabela)} r2 WHERE r2.${sql.ref(chave)} = ${sql.table(tabela)}.${sql.ref(chave)} AND r2.categoria = ${para.categoria} AND r2.subcategoria = ${para.subcategoria})`.execute(trx)
      await sql`UPDATE ${sql.table(tabela)} SET categoria = ${para.categoria}, subcategoria = ${para.subcategoria}, versao = versao + 1, atualizado_em = ${quando}
        WHERE categoria = ${de.categoria} AND subcategoria = ${de.subcategoria} AND estado = 'ativa'`.execute(trx)
    }

    // 5) regras aprendidas de transação: alvo e evidências apontam para o par novo; histórico próprio
    const aprendidas = await trx.selectFrom('regra_aprendida_classificacao_transacao').selectAll().where('categoria', '=', de.categoria).where('subcategoria', '=', de.subcategoria).execute()
    for (const r of aprendidas) {
      await trx.updateTable('regra_aprendida_classificacao_transacao').set({ categoria: para.categoria, subcategoria: para.subcategoria, versao: r.versao + 1, atualizado_em: quando }).where('id', '=', r.id).execute()
      await trx
        .insertInto('regra_aprendida_classificacao_transacao_historico')
        .values({
          regra_id: r.id, efeito: 'renomeacao-categoria', status_anterior: r.status, status_novo: r.status,
          categoria_anterior: r.categoria, subcategoria_anterior: r.subcategoria, tipo_economico_anterior: r.tipo_economico,
          categoria_novo: para.categoria, subcategoria_novo: para.subcategoria, tipo_economico_novo: r.tipo_economico,
          correcoes_anterior: r.correcoes, correcoes_novo: r.correcoes, origem_entidade_definitiva_id: null, alterado_em: quando
        })
        .execute()
    }
    await trx.updateTable('regra_aprendida_classificacao_transacao_evidencia').set({ categoria: para.categoria, subcategoria: para.subcategoria }).where('categoria', '=', de.categoria).where('subcategoria', '=', de.subcategoria).execute()

    // 6) receitas manuais ativas (a categoria digitada acompanha; histórico próprio)
    const receitas = await trx.selectFrom('receita_manual').select(['id', 'versao']).where('estado', '=', 'ativa').where('categoria', '=', de.categoria).where('subcategoria', '=', de.subcategoria).execute()
    for (const r of receitas) {
      await trx.updateTable('receita_manual').set({ categoria: para.categoria, subcategoria: para.subcategoria, versao: r.versao + 1, atualizado_em: quando }).where('id', '=', r.id).execute()
      for (const campo of ['categoria', 'subcategoria'] as const) {
        if (de[campo] !== para[campo]) await trx.insertInto('receita_manual_historico').values({ receita_id: r.id, campo, valor_anterior: de[campo], valor_novo: para[campo], alterado_em: quando }).execute()
      }
    }

    await trx.insertInto('categoria_alias_historico').values({ alias_id: alias.id, acao: 'renomear', detalhe_json: JSON.stringify({ de, para, mesclou: previa.destinoExiste, afetados: previa }), alterado_em: quando }).execute()
    return { aliasId: alias.id, ...previa }
  })
}

/** Renomeia a categoria INTEIRA (todas as subcategorias), par a par. */
export async function renomearCategoriaInteira(
  db: Kysely<Database>,
  args: { padrao: readonly EntradaTaxonomia[]; subcategorias: readonly string[]; de: string; para: string; permitirMesclar: boolean }
): Promise<ResultadoRenomeacaoCategoria[]> {
  const resultados: ResultadoRenomeacaoCategoria[] = []
  for (const sub of args.subcategorias) resultados.push(await renomearPar(db, { padrao: args.padrao, de: { categoria: args.de, subcategoria: sub }, para: { categoria: args.para, subcategoria: sub }, permitirMesclar: args.permitirMesclar }))
  return resultados
}

export async function listarAliases(db: Db): Promise<Array<{ id: number; de: ParCategoria; para: ParCategoria; estado: 'ativa' | 'desfeita'; criadoEm: string }>> {
  const l = await db.selectFrom('categoria_alias').selectAll().where('dominio', '=', 'despesas').orderBy('id', 'desc').execute()
  return l.map((a) => ({ id: a.id, de: { categoria: a.categoria_antiga, subcategoria: a.subcategoria_antiga }, para: { categoria: a.categoria_nova, subcategoria: a.subcategoria_nova }, estado: a.estado, criadoEm: a.criado_em }))
}

/** Desfaz a renomeação: renomeia de volta (novo alias, mesma propagação) e marca o alias original como desfeito. Nada é reescrito sem histórico. */
export async function desfazerRenomeacao(db: Kysely<Database>, aliasId: number, padrao: readonly EntradaTaxonomia[]): Promise<ResultadoRenomeacaoCategoria> {
  const alias = await db.selectFrom('categoria_alias').selectAll().where('id', '=', aliasId).executeTakeFirst()
  if (!alias || alias.estado !== 'ativa') throw new RenomeacaoCategoriaRecusadaError('nao-existe')
  // o alias original deixa de valer ANTES de renomear de volta (senão o mapa o reaplicaria)
  await db.updateTable('categoria_alias').set({ estado: 'desfeita', desfeito_em: new Date().toISOString() }).where('id', '=', aliasId).execute()
  try {
    return await renomearPar(db, {
      padrao,
      de: { categoria: alias.categoria_nova, subcategoria: alias.subcategoria_nova },
      para: { categoria: alias.categoria_antiga, subcategoria: alias.subcategoria_antiga },
      permitirMesclar: true
    })
  } catch (e) {
    await db.updateTable('categoria_alias').set({ estado: 'ativa', desfeito_em: null }).where('id', '=', aliasId).execute()
    throw e
  }
}
