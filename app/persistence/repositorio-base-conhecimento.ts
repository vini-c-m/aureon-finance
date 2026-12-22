import type { Kysely, Transaction } from 'kysely'
import type { Database } from './schema.js'
import type { ConteudoBaseConhecimento, DominioBase, MotivoRevisaoBase, ParCategoria, ResumoBaseConhecimento } from '../domain/base-conhecimento.js'
import type { RegraCandidata, RegraEmRevisaoCandidata } from '../domain/correspondencia-seletiva.js'
import type { MapeamentoAtivoAtivo } from '../domain/mapeamento-categoria-ativo.js'
import type { ClasseEstrutural } from '../domain/classificacao-patrimonial-estrutural.js'
import { ALERTA_CLASSE_COMERCIANTE, ALERTA_CONTRAPARTE_APROVADA } from '../domain/classes-comerciante.js'
import { ALERTA_APRESENTACAO_BOLETO, ALERTA_APRESENTACAO_PIX_TED, ALERTA_DECISAO_APROVADA, lerPropriedadesDeAlertas } from '../domain/decisoes-aprovadas.js'

/**
 * Persistência da base de conhecimento inicial. Cada versão instalada do pacote é GUARDADA INTEIRA em tabelas próprias (`base_*`), nunca
 * misturada às regras importadas nem às decisões do usuário; o que o motor lê é a versão APONTADA por `base_conhecimento_ativa`. Por isso:
 * - instalar a mesma versão (mesmo hash) é um no-op idempotente; a mesma versão com hash diferente é recusada;
 * - reverter é só mover o ponteiro para a versão anterior (nada é apagado), e reinstalar a versão revertida a reativa;
 * - nunca toca classificação manual, regra aprendida, regra de terceiros, regra importada nem qualquer transação — a reavaliação é um passo à parte
 *   (`reavaliar-classificacoes.ts`), que já preserva decisão manual.
 * Histórico append-only (triggers na migration). Erros carregam só um CÓDIGO.
 */

export type CodigoErroBase = 'versao-antiga' | 'versao-conflitante' | 'sem-versao-ativa' | 'versao-inexistente'

export class ErroBaseConhecimento extends Error {
  constructor(readonly codigo: CodigoErroBase) {
    super(codigo)
    this.name = 'ErroBaseConhecimento'
  }
}

type Db = Kysely<Database> | Transaction<Database>

export interface BaseAtiva {
  versao: number
  hashConteudo: string
  instaladaEm: string
  resumo: ResumoBaseConhecimento
}

export type ResultadoInstalacaoBase =
  | { resultado: 'instalada'; versao: number; versaoAnterior: number | null }
  | { resultado: 'reativada'; versao: number; versaoAnterior: number | null }
  | { resultado: 'ja-ativa'; versao: number }

const LOTE = 200

async function inserirEmLotes<T>(itens: readonly T[], inserir: (lote: T[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < itens.length; i += LOTE) await inserir(itens.slice(i, i + LOTE))
}

async function lerPonteiro(db: Db): Promise<number | null> {
  const linha = await db.selectFrom('base_conhecimento_ativa').select('versao').where('id', '=', 1).executeTakeFirst()
  return linha?.versao ?? null
}

async function gravarPonteiro(db: Db, versao: number | null, agora: string): Promise<void> {
  const existe = await db.selectFrom('base_conhecimento_ativa').select('id').where('id', '=', 1).executeTakeFirst()
  if (existe) await db.updateTable('base_conhecimento_ativa').set({ versao, alterada_em: agora }).where('id', '=', 1).execute()
  else await db.insertInto('base_conhecimento_ativa').values({ id: 1, versao, alterada_em: agora }).execute()
}

export async function instalarVersaoBase(
  db: Kysely<Database>,
  args: {
    versao: number
    hashConteudo: string
    conteudo: ConteudoBaseConhecimento
    resumo: ResumoBaseConhecimento
    backupArquivo?: string | null
    agora?: string
    /** Gravado na MESMA transação quando a versão é instalada ou reativada (registro de execução); falha aqui desfaz tudo. */
    naMesmaTransacao?: (trx: Transaction<Database>) => Promise<void>
    /** Só para testes: queda dentro da transação (antes do commit). */
    falhaNaTransacao?: () => void
  }
): Promise<ResultadoInstalacaoBase> {
  const agora = args.agora ?? new Date().toISOString()
  const resultado = await db.transaction().execute(async (trx) => {
    const r = await instalarVersaoBaseNaTransacao(trx, args, agora)
    if (r.resultado !== 'ja-ativa') {
      await args.naMesmaTransacao?.(trx)
      args.falhaNaTransacao?.()
    }
    return r
  })
  return resultado
}

async function instalarVersaoBaseNaTransacao(
  trx: Transaction<Database>,
  args: { versao: number; hashConteudo: string; conteudo: ConteudoBaseConhecimento; resumo: ResumoBaseConhecimento; backupArquivo?: string | null },
  agora: string
): Promise<ResultadoInstalacaoBase> {
  {
    const ativa = await lerPonteiro(trx)
    const existente = await trx.selectFrom('base_conhecimento_versao').select(['versao', 'hash_conteudo']).where('versao', '=', args.versao).executeTakeFirst()

    if (existente) {
      if (existente.hash_conteudo !== args.hashConteudo) throw new ErroBaseConhecimento('versao-conflitante')
      if (ativa === args.versao) return { resultado: 'ja-ativa' as const, versao: args.versao }
      await gravarPonteiro(trx, args.versao, agora)
      await trx.insertInto('base_conhecimento_historico').values({ acao: 'instalar', versao_anterior: ativa, versao_nova: args.versao, hash_conteudo: args.hashConteudo, backup_arquivo: args.backupArquivo ?? null, alterado_em: agora }).execute()
      return { resultado: 'reativada' as const, versao: args.versao, versaoAnterior: ativa }
    }

    const maior = await trx.selectFrom('base_conhecimento_versao').select((eb) => eb.fn.max('versao').as('maior')).executeTakeFirst()
    if (maior?.maior != null && args.versao < maior.maior) throw new ErroBaseConhecimento('versao-antiga')

    await trx
      .insertInto('base_conhecimento_versao')
      .values({
        versao: args.versao,
        hash_conteudo: args.hashConteudo,
        esquema: args.conteudo.esquema,
        instalada_em: agora,
        conflitos_json: JSON.stringify(args.conteudo.conflitos),
        resumo_json: JSON.stringify(args.resumo)
      })
      .execute()

    await inserirEmLotes(args.conteudo.despesas.regras, (lote) =>
      trx
        .insertInto('base_regra')
        .values(lote.map((r) => ({ versao: args.versao, chave: r.chave, sentido: r.sentido, categoria: r.alvo.categoria, subcategoria: r.alvo.subcategoria, estado: r.estado, motivos_json: JSON.stringify(r.motivos), alertas_json: JSON.stringify(r.alertas) })))
        .execute()
    )
    const taxonomia = [
      ...args.conteudo.despesas.taxonomia.map((p) => ({ versao: args.versao, dominio: 'despesas' as const, categoria: p.categoria, subcategoria: p.subcategoria })),
      ...args.conteudo.patrimonio.taxonomia.map((p) => ({ versao: args.versao, dominio: 'patrimonio' as const, categoria: p.categoria, subcategoria: p.subcategoria }))
    ]
    await inserirEmLotes(taxonomia, (lote) => trx.insertInto('base_taxonomia').values(lote).execute())
    const mapeamentos = [
      ...args.conteudo.despesas.mapeamentoEmissor.map((m) => ({ versao: args.versao, dominio: 'emissor' as const, chave: m.chave, categoria: m.alvo.categoria, subcategoria: m.alvo.subcategoria, estado: m.estado, motivos_json: JSON.stringify(m.motivos) })),
      ...args.conteudo.patrimonio.catalogo.map((m) => ({ versao: args.versao, dominio: 'ativo' as const, chave: m.chave, categoria: m.alvo.categoria, subcategoria: m.alvo.subcategoria, estado: m.estado, motivos_json: JSON.stringify(m.motivos) })),
      ...args.conteudo.patrimonio.estrutural.map((e) => ({ versao: args.versao, dominio: 'estrutural' as const, chave: e.classe, categoria: e.alvo.categoria, subcategoria: e.alvo.subcategoria, estado: 'ativa' as const, motivos_json: '[]' }))
    ]
    await inserirEmLotes(mapeamentos, (lote) => trx.insertInto('base_mapeamento').values(lote).execute())
    await inserirEmLotes(args.conteudo.despesas.compras ?? [], (lote) =>
      trx
        .insertInto('base_compra')
        .values(lote.map((c) => ({ versao: args.versao, impressao: c.impressao, tipo: c.tipo, origem: c.origem, categoria: c.alvo.categoria, subcategoria: c.alvo.subcategoria, estado: c.estado, multiplicidade: c.multiplicidade })))
        .execute()
    )
    await inserirEmLotes(args.conteudo.despesas.aprendidas ?? [], (lote) =>
      trx
        .insertInto('base_aprendida')
        .values(lote.map((a) => ({ versao: args.versao, origem_tipo: a.origemTipo, sentido: a.sentido, modo: a.modo, chave: a.chave, categoria: a.alvo.categoria, subcategoria: a.alvo.subcategoria, tipo_economico: a.tipoEconomico })))
        .execute()
    )
    await inserirEmLotes(args.conteudo.equivalencias, (lote) =>
      trx
        .insertInto('base_equivalencia')
        .values(lote.map((e) => ({ versao: args.versao, dominio: e.dominio, de_categoria: e.de.categoria, de_subcategoria: e.de.subcategoria, para_categoria: e.para.categoria, para_subcategoria: e.para.subcategoria })))
        .execute()
    )

    await gravarPonteiro(trx, args.versao, agora)
    await trx.insertInto('base_conhecimento_historico').values({ acao: 'instalar', versao_anterior: ativa, versao_nova: args.versao, hash_conteudo: args.hashConteudo, backup_arquivo: args.backupArquivo ?? null, alterado_em: agora }).execute()
    return { resultado: 'instalada' as const, versao: args.versao, versaoAnterior: ativa }
  }
}

/** Move o ponteiro para a versão instalada imediatamente anterior (ou para nenhuma). Nada é apagado; reinstalar a versão revertida a reativa. */
export async function reverterBase(db: Kysely<Database>, agora: string = new Date().toISOString()): Promise<{ de: number; para: number | null }> {
  return db.transaction().execute(async (trx) => {
    const ativa = await lerPonteiro(trx)
    if (ativa === null) throw new ErroBaseConhecimento('sem-versao-ativa')
    const anterior = await trx.selectFrom('base_conhecimento_versao').select((eb) => eb.fn.max('versao').as('anterior')).where('versao', '<', ativa).executeTakeFirst()
    const para = anterior?.anterior ?? null
    await gravarPonteiro(trx, para, agora)
    await trx.insertInto('base_conhecimento_historico').values({ acao: 'reverter', versao_anterior: ativa, versao_nova: para, hash_conteudo: null, backup_arquivo: null, alterado_em: agora }).execute()
    return { de: ativa, para }
  })
}

export async function obterBaseAtiva(db: Db): Promise<BaseAtiva | null> {
  const ativa = await lerPonteiro(db)
  if (ativa === null) return null
  const v = await db.selectFrom('base_conhecimento_versao').selectAll().where('versao', '=', ativa).executeTakeFirst()
  if (!v) return null
  return { versao: v.versao, hashConteudo: v.hash_conteudo, instaladaEm: v.instalada_em, resumo: JSON.parse(v.resumo_json) as ResumoBaseConhecimento }
}

export async function listarVersoesBase(db: Db): Promise<Array<{ versao: number; hashConteudo: string; instaladaEm: string }>> {
  const linhas = await db.selectFrom('base_conhecimento_versao').select(['versao', 'hash_conteudo', 'instalada_em']).orderBy('versao', 'asc').execute()
  return linhas.map((l) => ({ versao: l.versao, hashConteudo: l.hash_conteudo, instaladaEm: l.instalada_em }))
}

export async function listarHistoricoBase(db: Db): Promise<Array<{ acao: 'instalar' | 'reverter'; versaoAnterior: number | null; versaoNova: number | null; alteradoEm: string }>> {
  const linhas = await db.selectFrom('base_conhecimento_historico').select(['acao', 'versao_anterior', 'versao_nova', 'alterado_em']).orderBy('id', 'asc').execute()
  return linhas.map((l) => ({ acao: l.acao, versaoAnterior: l.versao_anterior, versaoNova: l.versao_nova, alteradoEm: l.alterado_em }))
}

/** Regras da versão ATIVA, já no formato do casador seletivo: as que decidem sozinhas e as em revisão (com os motivos do pacote). */
export async function listarRegrasBaseParaCorrespondencia(db: Db): Promise<{ ativas: RegraCandidata[]; emRevisao: RegraEmRevisaoCandidata[] }> {
  const versao = await lerPonteiro(db)
  if (versao === null) return { ativas: [], emRevisao: [] }
  const linhas = await db.selectFrom('base_regra').select(['id', 'chave', 'sentido', 'categoria', 'subcategoria', 'estado', 'motivos_json', 'alertas_json']).where('versao', '=', versao).execute()
  const ativas: RegraCandidata[] = []
  const emRevisao: RegraEmRevisaoCandidata[] = []
  for (const l of linhas) {
    const alertas = JSON.parse(l.alertas_json) as string[]
    if (l.estado === 'ativa') ativas.push({ id: l.id, chaveNormalizada: l.chave, categoria: l.categoria, subcategoria: l.subcategoria, versao, sentido: l.sentido, origem: 'base', classe: alertas.includes(ALERTA_CLASSE_COMERCIANTE), contraparteAprovada: alertas.includes(ALERTA_CONTRAPARTE_APROVADA), decisaoAprovada: alertas.includes(ALERTA_DECISAO_APROVADA), apresentacaoPixTed: alertas.includes(ALERTA_APRESENTACAO_PIX_TED), apresentacaoBoleto: alertas.includes(ALERTA_APRESENTACAO_BOLETO), natureza: lerPropriedadesDeAlertas(alertas).natureza, valorExatoCentavos: lerPropriedadesDeAlertas(alertas).valorExatoCentavos, origens: lerPropriedadesDeAlertas(alertas).origens })
    else emRevisao.push({ id: l.id, chaveNormalizada: l.chave, categoria: l.categoria, subcategoria: l.subcategoria, sentido: l.sentido, motivos: JSON.parse(l.motivos_json) as MotivoRevisaoBase[], origem: 'base', contraparteAprovada: alertas.includes(ALERTA_CONTRAPARTE_APROVADA), decisaoAprovada: alertas.includes(ALERTA_DECISAO_APROVADA), apresentacaoPixTed: alertas.includes(ALERTA_APRESENTACAO_PIX_TED), apresentacaoBoleto: alertas.includes(ALERTA_APRESENTACAO_BOLETO) })
  }
  return { ativas, emRevisao }
}

/**
 * Destinos (categoria/subcategoria) que uma decisão APROVADA da versão ATIVA declarou como APORTE em investimento. Vale para o destino, não só para o texto: a mesma saída
 * classificada pelo histórico do usuário para esse destino é igualmente aporte. Chave: "categoria|subcategoria".
 */
export async function listarDestinosDeAporteBase(db: Db): Promise<Set<string>> {
  const versao = await lerPonteiro(db)
  const destinos = new Set<string>()
  if (versao === null) return destinos
  const linhas = await db.selectFrom('base_regra').select(['categoria', 'subcategoria', 'alertas_json']).where('versao', '=', versao).where('estado', '=', 'ativa').execute()
  for (const l of linhas) {
    const alertas = JSON.parse(l.alertas_json) as string[]
    if (alertas.includes(ALERTA_DECISAO_APROVADA) && lerPropriedadesDeAlertas(alertas).natureza === 'AporteInvestimento') destinos.add(chaveDestinoAporte(l.categoria, l.subcategoria))
  }
  return destinos
}

export const chaveDestinoAporte = (categoria: string, subcategoria: string) => `${categoria}|${subcategoria}`

/** Decisão de COMPRA da versão ativa. `id` é `base_compra.id` (vai na proveniência da classificação). */
export interface CompraBaseAtiva {
  id: number
  versao: number
  impressao: string
  tipo: 'linha' | 'mes' | 'plano'
  origem: 'aprovada' | 'historico'
  categoria: string
  subcategoria: string
  estado: 'ativa' | 'conflito'
  multiplicidade: number
}

/** As decisões de compra da versão ATIVA com estas impressões (qualquer tipo). Sem versão ativa ou sem impressões → vazio. */
export async function buscarComprasBase(db: Db, impressoes: readonly string[]): Promise<CompraBaseAtiva[]> {
  const versao = await lerPonteiro(db)
  const unicas = [...new Set(impressoes)]
  if (versao === null || unicas.length === 0) return []
  const linhas = await db.selectFrom('base_compra').selectAll().where('versao', '=', versao).where('impressao', 'in', unicas).execute()
  return linhas.map((l) => ({ id: l.id, versao: l.versao, impressao: l.impressao, tipo: l.tipo, origem: l.origem, categoria: l.categoria, subcategoria: l.subcategoria, estado: l.estado, multiplicidade: l.multiplicidade }))
}

/** Regra aprendida exportada da versão ATIVA com esta identidade (origem + sentido + modo + chave), ou `null`. */
export async function buscarAprendidaBase(db: Db, identidade: { origemTipo: string; sentido: 'entrada' | 'saida'; modo: 'exata' | 'modelo'; chave: string }): Promise<{ id: number; versao: number; categoria: string; subcategoria: string; tipoEconomico: 'Despesa' | 'Receita' | null } | null> {
  const versao = await lerPonteiro(db)
  if (versao === null) return null
  const l = await db
    .selectFrom('base_aprendida')
    .selectAll()
    .where('versao', '=', versao)
    .where('origem_tipo', '=', identidade.origemTipo)
    .where('sentido', '=', identidade.sentido)
    .where('modo', '=', identidade.modo)
    .where('chave', '=', identidade.chave)
    .executeTakeFirst()
  return l ? { id: l.id, versao: l.versao, categoria: l.categoria, subcategoria: l.subcategoria, tipoEconomico: l.tipo_economico } : null
}

/** Catálogo de ativos (Código Ativo/nome → Categoria/Subcategoria) da versão ATIVA, só as entradas ativas, no formato do domínio. `id` é `base_mapeamento.id`; `versao` é a do pacote. */
export async function listarCatalogoBaseAtivo(db: Db): Promise<MapeamentoAtivoAtivo[]> {
  const versao = await lerPonteiro(db)
  if (versao === null) return []
  const linhas = await db.selectFrom('base_mapeamento').select(['id', 'chave', 'categoria', 'subcategoria']).where('versao', '=', versao).where('dominio', '=', 'ativo').where('estado', '=', 'ativa').execute()
  return linhas.map((l) => ({ id: l.id, chaveNormalizada: l.chave, categoria: l.categoria, subcategoria: l.subcategoria, versao }))
}

/** Par do usuário de cada classe estrutural patrimonial da versão ATIVA (só as com unanimidade no catálogo). */
export async function listarEstruturalBaseAtivo(db: Db): Promise<Map<ClasseEstrutural, { id: number; categoria: string; subcategoria: string; versao: number }>> {
  const versao = await lerPonteiro(db)
  const mapa = new Map<ClasseEstrutural, { id: number; categoria: string; subcategoria: string; versao: number }>()
  if (versao === null) return mapa
  const linhas = await db.selectFrom('base_mapeamento').select(['id', 'chave', 'categoria', 'subcategoria']).where('versao', '=', versao).where('dominio', '=', 'estrutural').execute()
  for (const l of linhas) mapa.set(l.chave as ClasseEstrutural, { id: l.id, categoria: l.categoria, subcategoria: l.subcategoria, versao })
  return mapa
}

export async function listarTaxonomiaBase(db: Db, dominio: DominioBase): Promise<ParCategoria[]> {
  const versao = await lerPonteiro(db)
  if (versao === null) return []
  const linhas = await db.selectFrom('base_taxonomia').select(['categoria', 'subcategoria']).where('versao', '=', versao).where('dominio', '=', dominio).orderBy('categoria').orderBy('subcategoria').execute()
  return linhas.map((l) => ({ categoria: l.categoria, subcategoria: l.subcategoria }))
}

/** Conflitos da versão ativa que o usuário ainda precisa decidir (lista de decisões). Pode conter nomes de contraparte: nunca sai por IPC sem tratamento. */
export async function listarConflitosBase(db: Db): Promise<unknown[]> {
  const versao = await lerPonteiro(db)
  if (versao === null) return []
  const v = await db.selectFrom('base_conhecimento_versao').select('conflitos_json').where('versao', '=', versao).executeTakeFirst()
  return v ? (JSON.parse(v.conflitos_json) as unknown[]) : []
}
