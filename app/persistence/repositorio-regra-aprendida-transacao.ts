import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import {
  aplicarDecisao,
  type Alvo,
  type DecisaoHumana,
  type EfeitoTransicao,
  type EstadoPadrao,
  type Evidencia,
  type ModoChave,
  type NivelAprendizado,
  type PadraoAprendivel,
  type Sentido,
  type StatusRegra
} from '../domain/aprendizado-classificacao-transacao.js'

/**
 * Persistência da regra aprendida de classificação de TRANSAÇÃO — S2 do aprendizado futuro conservador
 * (`app/domain/aprendizado-classificacao-transacao.ts`, que continua sendo a ÚNICA fonte das regras de transição; aqui só se
 * reidrata o estado, aplica-se `aplicarDecisao` e persiste-se o resultado). Mesma disciplina do patrimônio: estado atual + histórico
 * append-only + versão otimista, tudo dentro da transação do chamador (`...NaTransacao`) para compor com a correção da ocorrência.
 *
 * Invariantes: nunca DELETE (esquecer = `status 'desativada'`); evidência substituída/descartada vira `vigente = 0`, nunca some;
 * `UNIQUE(origem, sentido, modo, chave)` garante uma regra por identidade; toda mudança persistida incrementa `versao`; "Só desta
 * vez" (exceção) e lote nunca tocam regra, contador, evidência, histórico nem versão. Nada aqui aplica regra a evento (S3).
 */
export class RegraAprendidaTransacaoInvalidaError extends Error {}

export type IdentidadeRegra = Pick<PadraoAprendivel, 'origemTipo' | 'sentido' | 'modo' | 'chave'>

export interface RegraPersistida {
  id: number
  versao: number
  estado: EstadoPadrao
}

export type ResultadoRegistroDecisao =
  | { sucesso: true; alterado: boolean; efeito: EfeitoTransicao; regraId: number | null; versao: number; status: StatusRegra | null }
  | { sucesso: false; motivo: 'conflito_versao' }

export interface ArgumentosRegistroDecisao {
  padrao: PadraoAprendivel
  decisao: DecisaoHumana
  /** Versão da regra lida por último pelo chamador (`0` quando a regra ainda não existe para a identidade). */
  versaoEsperada: number
  /** Ocorrência cuja decisão originou esta transição (histórico). Por padrão, a do `eventoId` da decisão. */
  origemEntidadeDefinitivaId?: number | null
}

type Trx = Kysely<Database>

type LinhaRegra = Awaited<ReturnType<typeof selecionarRegra>>

function selecionarRegra(trx: Trx, identidade: IdentidadeRegra) {
  return trx
    .selectFrom('regra_aprendida_classificacao_transacao')
    .selectAll()
    .where('origem_tipo', '=', identidade.origemTipo)
    .where('sentido', '=', identidade.sentido)
    .where('modo_chave', '=', identidade.modo)
    .where('chave_normalizada', '=', identidade.chave)
    .executeTakeFirst()
}

const alvoDaLinha = (l: { categoria: string; subcategoria: string; tipo_economico: string | null }): Alvo => ({
  categoria: l.categoria,
  subcategoria: l.subcategoria,
  tipoEconomico: l.tipo_economico as Alvo['tipoEconomico']
})

async function reidratar(trx: Trx, linha: NonNullable<LinhaRegra>): Promise<EstadoPadrao> {
  const evidencias = await trx
    .selectFrom('regra_aprendida_classificacao_transacao_evidencia')
    .selectAll()
    .where('regra_id', '=', linha.id)
    .where('vigente', '=', 1)
    .orderBy('id')
    .execute()
  return {
    padrao: {
      nivel: linha.nivel as NivelAprendizado,
      modo: linha.modo_chave as ModoChave,
      origemTipo: linha.origem_tipo,
      sentido: linha.sentido as Sentido,
      chave: linha.chave_normalizada,
      variaveis: [],
      transferencia: linha.transferencia === 1
    },
    status: linha.status as StatusRegra,
    alvo: alvoDaLinha(linha),
    evidencias: evidencias.map<Evidencia>((e) => ({ eventoId: String(e.entidade_definitiva_id), alvo: alvoDaLinha(e), variaveis: JSON.parse(e.variaveis_json) as string[] })),
    alvosAnteriores: JSON.parse(linha.alvos_anteriores_json) as Alvo[],
    correcoes: linha.correcoes,
    motivoSuspensao: linha.motivo_suspensao as EstadoPadrao['motivoSuspensao']
  }
}

export async function obterRegraPorIdentidade(db: Trx, identidade: IdentidadeRegra): Promise<RegraPersistida | null> {
  const linha = await selecionarRegra(db, identidade)
  return linha ? { id: linha.id, versao: linha.versao, estado: await reidratar(db, linha) } : null
}

/**
 * A regra nasceu da CORREÇÃO EXPLÍCITA de um aporte? Verdadeiro quando alguma decisão humana que a sustenta (evidência vigente ou superada pela
 * evolução normal da regra) foi tomada numa movimentação cujo tipo saiu de `AporteInvestimento` para outro. Só conta o que veio DEPOIS do último reaprendizado: a
 * evidência de uma correção de aporte antiga nunca dá essa permissão a uma regra reaprendida com outra finalidade. Só leitura.
 */
export async function regraNasceuDeCorrecaoDeAporte(db: Trx, regraId: number): Promise<boolean> {
  const corte = await db
    .selectFrom('regra_aprendida_classificacao_transacao_historico')
    .select(['alterado_em', 'origem_entidade_definitiva_id'])
    .where('regra_id', '=', regraId)
    .where('efeito', 'in', ['reaprendida', 'reaprendida-candidata'])
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst()
  let evidencias = db.selectFrom('regra_aprendida_classificacao_transacao_evidencia').select('entidade_definitiva_id').where('regra_id', '=', regraId)
  // depois de um reaprendizado: só a decisão que reaprendeu e as registradas depois dela (uma evidência antiga revivida, ex. reversão de exclusão, não conta)
  if (corte) evidencias = evidencias.where((eb) => eb.or([eb('registrado_em', '>=', corte.alterado_em), eb('entidade_definitiva_id', '=', corte.origem_entidade_definitiva_id ?? -1)]))
  const linha = await db
    .selectFrom('classificacao_historico')
    .select('id')
    .where('entidade_definitiva_id', 'in', evidencias)
    .where('campo', '=', 'tipoEconomico')
    .where('valor_anterior', '=', 'AporteInvestimento')
    .where((eb) => eb.or([eb('valor_novo', 'is', null), eb('valor_novo', '!=', 'AporteInvestimento')]))
    .limit(1)
    .executeTakeFirst()
  return linha !== undefined
}

/**
 * Por que uma regra `desativada` está desativada — a última transição PARA `desativada` no histórico. `sem-evidencia`: a exclusão do documento que a
 * sustentava (inclusive para reimportar) a deixou sem decisão vigente; `esquecida`: ato humano (Esquecer ou desfazer o lote que ensinou). Só leitura.
 */
export async function motivoDesativacao(db: Trx, regraId: number): Promise<'sem-evidencia' | 'esquecida'> {
  const ultima = await db
    .selectFrom('regra_aprendida_classificacao_transacao_historico')
    .select('efeito')
    .where('regra_id', '=', regraId)
    .where('status_novo', '=', 'desativada')
    .where((eb) => eb.or([eb('status_anterior', 'is', null), eb('status_anterior', '!=', 'desativada')]))
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst()
  return ultima?.efeito === 'exclusao-documento' ? 'sem-evidencia' : 'esquecida'
}

export async function obterRegraPorId(db: Trx, id: number): Promise<RegraPersistida | null> {
  const linha = await db.selectFrom('regra_aprendida_classificacao_transacao').selectAll().where('id', '=', id).executeTakeFirst()
  return linha ? { id: linha.id, versao: linha.versao, estado: await reidratar(db, linha) } : null
}

/** Todas as regras, de qualquer status — `resolverRegra` (domínio) decide o que é aplicável (só `ativa`) e explica o porquê. */
export async function listarRegras(db: Trx): Promise<RegraPersistida[]> {
  const linhas = await db.selectFrom('regra_aprendida_classificacao_transacao').selectAll().orderBy('id').execute()
  const regras: RegraPersistida[] = []
  for (const l of linhas) regras.push({ id: l.id, versao: l.versao, estado: await reidratar(db, l) })
  return regras
}

function entidadeDoEvento(eventoId: string): number {
  const n = Number(eventoId)
  if (!/^\d+$/.test(eventoId) || !Number.isSafeInteger(n) || n < 1) {
    throw new RegraAprendidaTransacaoInvalidaError(`eventoId deve ser o id decimal de uma entidade_definitiva: "${eventoId}"`)
  }
  return n
}

const chaveEvidencia = (e: { entidadeId: number; alvo: Alvo; variaveis: readonly string[] }) =>
  [e.entidadeId, e.alvo.categoria, e.alvo.subcategoria, e.alvo.tipoEconomico ?? '', JSON.stringify(e.variaveis)].join('\u0000')

function estadosEquivalentes(a: EstadoPadrao, b: EstadoPadrao): boolean {
  const ev = (e: EstadoPadrao) => e.evidencias.map((x) => chaveEvidencia({ entidadeId: entidadeDoEvento(x.eventoId), alvo: x.alvo, variaveis: x.variaveis })).sort().join('')
  return (
    a.status === b.status &&
    a.motivoSuspensao === b.motivoSuspensao &&
    a.correcoes === b.correcoes &&
    a.alvo.categoria === b.alvo.categoria &&
    a.alvo.subcategoria === b.alvo.subcategoria &&
    a.alvo.tipoEconomico === b.alvo.tipoEconomico &&
    JSON.stringify(a.alvosAnteriores) === JSON.stringify(b.alvosAnteriores) &&
    ev(a) === ev(b)
  )
}

/**
 * "Só desta vez": registra a ocorrência como exceção (idempotente). NÃO ensina, não confirma, não contradiz, não conta como correção e
 * não altera a regra (nem a versão) — só vincula a exceção à regra da identidade quando ela já existe.
 */
export async function registrarExcecaoNaTransacao(trx: Trx, args: { entidadeDefinitivaId: number; padrao?: IdentidadeRegra }): Promise<{ registrada: boolean }> {
  const regra = args.padrao ? await selecionarRegra(trx, args.padrao) : undefined
  const r = await trx
    .insertInto('regra_aprendida_classificacao_transacao_excecao')
    .values({ entidade_definitiva_id: args.entidadeDefinitivaId, regra_id: regra?.id ?? null, criado_em: new Date().toISOString() })
    .onConflict((oc) => oc.column('entidade_definitiva_id').doNothing())
    .executeTakeFirst()
  return { registrada: (r.numInsertedOrUpdatedRows ?? 0n) > 0n }
}

/**
 * Aplica uma decisão humana à regra da identidade, SEM abrir transação (compõe com a correção da ocorrência na mesma `db.transaction()`).
 * Reidrata o estado, aplica a máquina pura e persiste o resultado: regra, evidências (append-only, vigente/superada) e histórico.
 */
export async function registrarDecisaoNaTransacao(trx: Trx, args: ArgumentosRegistroDecisao): Promise<ResultadoRegistroDecisao> {
  const { padrao, decisao } = args
  const linha = await selecionarRegra(trx, padrao)
  const versaoAtual = linha?.versao ?? 0

  // Lote nunca conta como decisão: nada é lido nem escrito.
  if (decisao.tipo === 'lote') {
    return { sucesso: true, alterado: false, efeito: 'ignorada', regraId: linha?.id ?? null, versao: versaoAtual, status: (linha?.status as StatusRegra | undefined) ?? null }
  }
  // Exceção: tabela própria; não toca a regra (nem a versão), nem exige versão esperada.
  if (decisao.tipo === 'excecao') {
    await registrarExcecaoNaTransacao(trx, { entidadeDefinitivaId: entidadeDoEvento(decisao.eventoId), padrao })
    return { sucesso: true, alterado: false, efeito: 'ignorada', regraId: linha?.id ?? null, versao: versaoAtual, status: (linha?.status as StatusRegra | undefined) ?? null }
  }

  if (versaoAtual !== args.versaoEsperada) return { sucesso: false, motivo: 'conflito_versao' }

  const anterior = linha ? await reidratar(trx, linha) : null
  const transicao = aplicarDecisao(anterior, padrao, decisao)
  const novo = transicao.estado
  if (novo === null || transicao.efeito === 'ignorada') {
    return { sucesso: true, alterado: false, efeito: 'ignorada', regraId: linha?.id ?? null, versao: versaoAtual, status: anterior?.status ?? null }
  }

  // Transição que não muda NADA persistido (mesmo evento, mesmo alvo, mesmas evidências): sem versão nova, sem histórico.
  if (anterior !== null && estadosEquivalentes(anterior, novo)) {
    return { sucesso: true, alterado: false, efeito: 'ignorada', regraId: linha?.id ?? null, versao: versaoAtual, status: anterior.status }
  }

  const origemId = args.origemEntidadeDefinitivaId ?? ('eventoId' in decisao ? entidadeDoEvento(decisao.eventoId) : null)
  const agora = new Date().toISOString()
  const versaoNova = versaoAtual + 1
  const valores = {
    nivel: novo.padrao.nivel,
    transferencia: novo.padrao.transferencia ? 1 : 0,
    status: novo.status,
    motivo_suspensao: novo.status === 'suspensa' ? novo.motivoSuspensao : null,
    correcoes: novo.correcoes,
    categoria: novo.alvo.categoria,
    subcategoria: novo.alvo.subcategoria,
    tipo_economico: novo.alvo.tipoEconomico,
    alvos_anteriores_json: JSON.stringify(novo.alvosAnteriores)
  }

  let regraId: number
  if (linha) {
    const r = await trx
      .updateTable('regra_aprendida_classificacao_transacao')
      .set({ ...valores, versao: versaoNova, atualizado_em: agora })
      .where('id', '=', linha.id)
      .where('versao', '=', versaoAtual)
      .executeTakeFirst()
    if ((r.numUpdatedRows ?? 0n) !== 1n) return { sucesso: false, motivo: 'conflito_versao' }
    regraId = linha.id
  } else {
    const r = await trx
      .insertInto('regra_aprendida_classificacao_transacao')
      .values({
        origem_tipo: novo.padrao.origemTipo,
        sentido: novo.padrao.sentido,
        modo_chave: novo.padrao.modo,
        chave_normalizada: novo.padrao.chave,
        ...valores,
        versao: versaoNova,
        criado_em: agora,
        atualizado_em: agora
      })
      .executeTakeFirstOrThrow()
    regraId = Number(r.insertId)
  }

  // Evidências append-only: o que saiu do conjunto de trabalho vira `vigente = 0`; o que entrou é inserido. Nada é apagado.
  const antigas = anterior ? anterior.evidencias : []
  const chavesNovas = new Set(novo.evidencias.map((e) => chaveEvidencia({ entidadeId: entidadeDoEvento(e.eventoId), alvo: e.alvo, variaveis: e.variaveis })))
  const chavesAntigas = new Set(antigas.map((e) => chaveEvidencia({ entidadeId: entidadeDoEvento(e.eventoId), alvo: e.alvo, variaveis: e.variaveis })))
  for (const e of antigas) {
    const chave = chaveEvidencia({ entidadeId: entidadeDoEvento(e.eventoId), alvo: e.alvo, variaveis: e.variaveis })
    if (chavesNovas.has(chave)) continue
    await trx
      .updateTable('regra_aprendida_classificacao_transacao_evidencia')
      .set({ vigente: 0, superada_em: agora })
      .where('regra_id', '=', regraId)
      .where('entidade_definitiva_id', '=', entidadeDoEvento(e.eventoId))
      .where('vigente', '=', 1)
      .execute()
  }
  for (const e of novo.evidencias) {
    const entidadeId = entidadeDoEvento(e.eventoId)
    if (chavesAntigas.has(chaveEvidencia({ entidadeId, alvo: e.alvo, variaveis: e.variaveis }))) continue
    await trx
      .insertInto('regra_aprendida_classificacao_transacao_evidencia')
      .values({
        regra_id: regraId,
        entidade_definitiva_id: entidadeId,
        categoria: e.alvo.categoria,
        subcategoria: e.alvo.subcategoria,
        tipo_economico: e.alvo.tipoEconomico,
        variaveis_json: JSON.stringify(e.variaveis),
        vigente: 1,
        registrado_em: agora
      })
      .execute()
  }

  await trx
    .insertInto('regra_aprendida_classificacao_transacao_historico')
    .values({
      regra_id: regraId,
      efeito: transicao.efeito,
      status_anterior: anterior?.status ?? null,
      status_novo: novo.status,
      categoria_anterior: anterior?.alvo.categoria ?? null,
      subcategoria_anterior: anterior?.alvo.subcategoria ?? null,
      tipo_economico_anterior: anterior?.alvo.tipoEconomico ?? null,
      categoria_novo: novo.alvo.categoria,
      subcategoria_novo: novo.alvo.subcategoria,
      tipo_economico_novo: novo.alvo.tipoEconomico,
      correcoes_anterior: anterior?.correcoes ?? null,
      correcoes_novo: novo.correcoes,
      origem_entidade_definitiva_id: origemId,
      alterado_em: agora
    })
    .execute()

  return { sucesso: true, alterado: true, efeito: transicao.efeito, regraId, versao: versaoNova, status: novo.status }
}

/** Variante que abre a PRÓPRIA transação (uso isolado/testes). Para compor com a correção da ocorrência, use `registrarDecisaoNaTransacao`. */
export async function registrarDecisao(db: Kysely<Database>, args: ArgumentosRegistroDecisao): Promise<ResultadoRegistroDecisao> {
  return db.transaction().execute((trx) => registrarDecisaoNaTransacao(trx, args))
}
