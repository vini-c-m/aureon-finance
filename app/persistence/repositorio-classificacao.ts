import { execucaoBaseAtual } from './contexto-execucao-base.js'
import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import {
  ehTipoEconomicoValido,
  type AcoesCorrecaoClassificacao,
  type AcaoCampo,
  type Classificacao,
  type ClassificacaoComVersao,
  type HistoricoClassificacaoEntrada,
  type TipoEconomico
} from '../domain/classificacao.js'
import { avaliarVigenciaItau } from './repositorio-vigencia-itau.js'
import { motivoBloqueioSantander, transacaoVisivelComFiltroSantander } from './repositorio-consulta.js'
import { normalizarNomeTerceiro, origemAceitaTerceiros } from '../domain/terceiros.js'

/**
 * Persistência da classificação financeira + correção auditada
 *  + origem manual/regra. `classificacao_financeira`
 * guarda só o ESTADO ATUAL (com `versao` para concorrência otimista);
 * `classificacao_historico` guarda uma linha por CAMPO efetivamente
 * alterado. Nenhuma das duas muta `entidade_definitiva`. Dois chamadores:
 * IPC de correção humana (`origem` sempre 'manual') e
 * `aplicarClassificacaoPorRegra`, acionado por `confirmarItemEReavaliar`
 * logo após a confirmação (`origem` 'regra', nunca sobrescreve uma linha
 * já 'manual' — ver `OpcoesOrigemCorrecao`).
 */

export class ClassificacaoInvalidaError extends Error {}
export class ConflitoVersaoClassificacaoError extends Error {}

type LinhaClassificacao = {
  tipo_economico: string | null
  categoria: string | null
  subcategoria: string | null
  carteira: string | null
  versao: number
  tratamento?: string | null
  terceiro?: string | null
}

/** Tipo LÓGICO: `tratamento = 'terceiros'` é `CompraTerceiros` (o `tipo_economico` guardado é 'Despesa', para não mexer nos CHECKs). */
export function tipoLogicoDaLinha(l: { tipo_economico: string | null; tratamento?: string | null }): TipoEconomico | null {
  return l.tratamento === 'terceiros' ? 'CompraTerceiros' : ((l.tipo_economico as TipoEconomico | null) ?? null)
}

function linhaParaClassificacao(linha: LinhaClassificacao | undefined): ClassificacaoComVersao {
  if (!linha) return { tipoEconomico: null, categoria: null, subcategoria: null, carteira: null, versao: 0 }
  const tipoEconomico = tipoLogicoDaLinha(linha)
  return {
    tipoEconomico,
    categoria: linha.categoria,
    subcategoria: linha.subcategoria,
    carteira: linha.carteira,
    ...(tipoEconomico === 'CompraTerceiros' ? { terceiro: linha.terceiro ?? null } : {}),
    versao: linha.versao
  }
}

export async function obterClassificacao(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<ClassificacaoComVersao> {
  const linha = await db
    .selectFrom('classificacao_financeira')
    .select(['tipo_economico', 'categoria', 'subcategoria', 'carteira', 'versao', 'tratamento', 'terceiro'])
    .where('entidade_definitiva_id', '=', entidadeDefinitivaId)
    .executeTakeFirst()
  const classificacao = linhaParaClassificacao(linha)
  const decidido = (await tiposPorNaturezaDecidida(db)).get(entidadeDefinitivaId)
  return decidido ? { ...classificacao, tipoEconomico: decidido } : classificacao
}

/**
 * Tipo de LEITURA das decisões ativas de natureza. A linha de `classificacao_financeira` nunca é alterada; por isso desfazer a decisão devolve exatamente o estado
 * anterior. "cartao" não muda o tipo (o pagamento continua `PagamentoFatura`).
 */
async function tiposPorNaturezaDecidida(db: Kysely<Database>): Promise<Map<number, TipoEconomico>> {
  const linhas = await db.selectFrom('pagamento_natureza_decisao').select(['pagamento_id', 'credito_id', 'natureza']).where('estado', '=', 'ativa').execute()
  const mapa = new Map<number, TipoEconomico>()
  for (const l of linhas) {
    if (l.natureza === 'despesa') mapa.set(l.pagamento_id, 'Despesa')
    if (l.natureza === 'repasse') {
      mapa.set(l.pagamento_id, 'RepasseTerceiro')
      if (l.credito_id !== null) mapa.set(l.credito_id, 'RepasseTerceiro')
    }
  }
  return mapa
}

/** Versão em lote — evita N+1 ao montar listas (Movimentações/Patrimônio). */
export async function obterClassificacoes(
  db: Kysely<Database>,
  entidadeDefinitivaIds: readonly number[]
): Promise<Map<number, ClassificacaoComVersao>> {
  const mapa = new Map<number, ClassificacaoComVersao>()
  if (entidadeDefinitivaIds.length === 0) return mapa

  const linhas = await db
    .selectFrom('classificacao_financeira')
    .select(['entidade_definitiva_id', 'tipo_economico', 'categoria', 'subcategoria', 'carteira', 'versao', 'tratamento', 'terceiro'])
    .where('entidade_definitiva_id', 'in', entidadeDefinitivaIds as number[])
    .execute()

  for (const linha of linhas) {
    mapa.set(linha.entidade_definitiva_id, linhaParaClassificacao(linha))
  }
  const pedidos = new Set(entidadeDefinitivaIds)
  for (const [id, tipoEconomico] of await tiposPorNaturezaDecidida(db)) {
    if (pedidos.has(id)) mapa.set(id, { ...(mapa.get(id) ?? linhaParaClassificacao(undefined)), tipoEconomico })
  }
  return mapa
}

export interface OrigemClassificacao {
  origem: 'manual' | 'regra' | null
  versao: number
}

/**
 * Leitura mínima de origem + versão — usada pelo orquestrador de
 * classificação automática para decidir, ANTES de qualquer escrita, se uma
 * classificação manual já existe (nunca sobrescrita silenciosamente por
 * regra). Separada de `obterClassificacao` para não alterar a forma do
 * retorno já coberto por asserção exata em teste.
 */
export async function obterOrigemClassificacao(
  db: Kysely<Database>,
  entidadeDefinitivaId: number
): Promise<OrigemClassificacao> {
  const linha = await db
    .selectFrom('classificacao_financeira')
    .select(['origem', 'versao'])
    .where('entidade_definitiva_id', '=', entidadeDefinitivaId)
    .executeTakeFirst()
  return { origem: (linha?.origem as 'manual' | 'regra' | null) ?? null, versao: linha?.versao ?? 0 }
}

/**
 * Versão em lote de `obterOrigemClassificacao` — evita N+1 ao
 * montar a lista de Movimentações, que precisa refletir imediatamente o
 * indicador "Categoria sugerida por regra" sem abrir o editor por item.
 */
export async function obterOrigensClassificacao(
  db: Kysely<Database>,
  entidadeDefinitivaIds: readonly number[]
): Promise<Map<number, 'manual' | 'regra' | null>> {
  const mapa = new Map<number, 'manual' | 'regra' | null>()
  if (entidadeDefinitivaIds.length === 0) return mapa

  const linhas = await db
    .selectFrom('classificacao_financeira')
    .select(['entidade_definitiva_id', 'origem'])
    .where('entidade_definitiva_id', 'in', entidadeDefinitivaIds as number[])
    .execute()

  for (const linha of linhas) {
    mapa.set(linha.entidade_definitiva_id, linha.origem as 'manual' | 'regra' | null)
  }
  return mapa
}

/** Ids das Posições cuja classificação vigente foi REAPLICADA por regra aprendida patrimonial (proveniência de aprendizado). */
export async function obterIdsClassificadosPorRegraAprendidaPatrimonial(db: Kysely<Database>, entidadeDefinitivaIds: readonly number[]): Promise<Set<number>> {
  const ids = new Set<number>()
  for (let i = 0; i < entidadeDefinitivaIds.length; i += 500) {
    const linhas = await db
      .selectFrom('classificacao_financeira')
      .select('entidade_definitiva_id')
      .where('entidade_definitiva_id', 'in', entidadeDefinitivaIds.slice(i, i + 500) as number[])
      .where('regra_aprendida_patrimonial_id', 'is not', null)
      .execute()
    for (const l of linhas) ids.add(l.entidade_definitiva_id)
  }
  return ids
}

/** Proveniência de regra aprendida de TRANSAÇÃO gravada em `classificacao_financeira` (`null` quando a classificação não veio de uma). */
export async function obterProvenienciaAprendidaTransacao(
  db: Kysely<Database>,
  entidadeDefinitivaId: number
): Promise<{ regraId: number; versaoAplicada: number | null } | null> {
  const linha = await db
    .selectFrom('classificacao_financeira')
    .select(['regra_aprendida_transacao_id', 'regra_aprendida_transacao_versao_aplicada'])
    .where('entidade_definitiva_id', '=', entidadeDefinitivaId)
    .executeTakeFirst()
  if (!linha || linha.regra_aprendida_transacao_id === null) return null
  return { regraId: linha.regra_aprendida_transacao_id, versaoAplicada: linha.regra_aprendida_transacao_versao_aplicada }
}

/**
 * Versão em lote: entidades cuja classificação vigente veio de regra aprendida de transação (indicador "Aprendido da sua decisão
 * anterior"); o valor diz se essa regra ainda está ATIVA (só então "Esquecer regra" é oferecido).
 */
export async function obterClassificadosPorRegraAprendidaTransacao(db: Kysely<Database>, entidadeDefinitivaIds: readonly number[]): Promise<Map<number, boolean>> {
  const mapa = new Map<number, boolean>()
  if (entidadeDefinitivaIds.length === 0) return mapa
  const linhas = await db
    .selectFrom('classificacao_financeira as cf')
    .innerJoin('regra_aprendida_classificacao_transacao as r', 'r.id', 'cf.regra_aprendida_transacao_id')
    .select(['cf.entidade_definitiva_id as id', 'r.status as status'])
    .where('cf.entidade_definitiva_id', 'in', entidadeDefinitivaIds as number[])
    .execute()
  for (const l of linhas) mapa.set(l.id, l.status === 'ativa')
  return mapa
}

export async function obterHistorico(
  db: Kysely<Database>,
  entidadeDefinitivaId: number
): Promise<HistoricoClassificacaoEntrada[]> {
  const linhas = await db
    .selectFrom('classificacao_historico')
    .select(['campo', 'valor_anterior', 'valor_novo', 'alterado_em'])
    .where('entidade_definitiva_id', '=', entidadeDefinitivaId)
    .orderBy('id', 'asc')
    .execute()
  return linhas.map((l) => ({
    campo: l.campo as HistoricoClassificacaoEntrada['campo'],
    valorAnterior: l.valor_anterior,
    valorNovo: l.valor_novo,
    alteradoEm: l.alterado_em
  }))
}

function resolverCampo<T extends string>(acao: AcaoCampo<T> | undefined, valorAtual: T | null): T | null {
  if (!acao || acao.acao === 'preservar') return valorAtual
  if (acao.acao === 'limpar') return null
  return acao.valor
}

export type ResultadoCorrecao =
  | { sucesso: true; versao: number; alterado: boolean }
  | { sucesso: false; motivo: 'conflito_versao' }
  | { sucesso: false; motivo: 'fatura_nao_vigente' }
  | { sucesso: false; motivo: 'fatura_vigencia_indeterminada' }
  | { sucesso: false; motivo: 'extrato_santander_nao_vigente' }
  | { sucesso: false; motivo: 'extrato_santander_vigencia_nao_definida' }
  | { sucesso: false; motivo: 'extrato_santander_vigencia_indeterminada' }

/**
 * Gate de vigência Itaú para correção INDIVIDUAL ("filtro de
 * vigência Itaú" — assimétrico do Santander, que não tem gate equivalente hoje, lacuna pré-existente e
 * reportada à parte, não corrigida aqui). Só chamado quando o filtro Itaú está ATIVO; roda DENTRO da mesma
 * transação da escrita que vai seguir (`trx`) — nunca um pré-check separado, para não deixar uma janela de
 * corrida entre checar e gravar. Fail-closed: se a própria verificação lançar, a correção é recusada (nunca
 * "deixa passar por não conseguir confirmar").
 */
async function verificarVigenciaItauParaCorrecao(trx: Kysely<Database>, entidadeDefinitivaId: number): Promise<{ motivo: 'fatura_nao_vigente' | 'fatura_vigencia_indeterminada' } | null> {
  const linha = await trx
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['ip.tipo as origemTipo', 'dp.documento_fisico_id as documentoFisicoId'])
    .where('ed.id', '=', entidadeDefinitivaId)
    .executeTakeFirst()
  if (!linha || linha.origemTipo !== 'lancamento-fatura-itau') return null
  try {
    const { documentosVigentes } = await avaliarVigenciaItau(trx)
    return documentosVigentes.has(linha.documentoFisicoId) ? null : { motivo: 'fatura_nao_vigente' }
  } catch (erro) {
    console.error('[aureon] não foi possível verificar a vigência Itaú desta correção; recusada (fail-closed).', erro)
    return { motivo: 'fatura_vigencia_indeterminada' }
  }
}

/**
 * Gate de vigência Santander para correção INDIVIDUAL (fecha a lacuna
 * pré-existente auditada na fatia "filtro de vigência Itaú" — mesma disciplina agora aplicada ao Santander).
 * Só chamado quando o filtro Santander está ATIVO; roda DENTRO da mesma transação da escrita que vai seguir
 * (`trx`) — nunca um pré-check separado, para não deixar uma janela de corrida entre checar e gravar.
 * Fail-closed: se a própria verificação lançar, a correção é recusada (nunca "deixa passar por não
 * conseguir confirmar"). Reaproveita a MESMA fonte de leitura de Home/Financeiro/Movimentações
 * (`transacaoVisivelComFiltroSantander`/`motivoBloqueioSantander`, `repositorio-consulta.ts`) — nunca uma
 * segunda regra que possa divergir.
 */
async function verificarVigenciaSantanderParaCorrecao(
  trx: Kysely<Database>,
  entidadeDefinitivaId: number
): Promise<{ motivo: 'extrato_santander_nao_vigente' | 'extrato_santander_vigencia_nao_definida' | 'extrato_santander_vigencia_indeterminada' } | null> {
  const linha = await trx
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['ip.tipo as origemTipo', 'dp.documento_fisico_id as documentoFisicoId'])
    .where('ed.id', '=', entidadeDefinitivaId)
    .executeTakeFirst()
  if (!linha || linha.origemTipo !== 'lancamento-santander') return null
  try {
    if (await transacaoVisivelComFiltroSantander(trx, entidadeDefinitivaId)) return null
    const motivo = await motivoBloqueioSantander(trx, { filtrarVigenciaSantander: true }, linha.documentoFisicoId)
    if (motivo === 'nao-vigente') return { motivo: 'extrato_santander_nao_vigente' }
    if (motivo === 'indeterminado') return { motivo: 'extrato_santander_vigencia_indeterminada' }
    return { motivo: 'extrato_santander_vigencia_nao_definida' } // mês em conflito, não avaliado ou sem escopo
  } catch (erro) {
    console.error('[aureon] não foi possível verificar a vigência Santander desta correção; recusada (fail-closed).', erro)
    return { motivo: 'extrato_santander_vigencia_indeterminada' }
  }
}

const CAMPOS = ['tipoEconomico', 'categoria', 'subcategoria', 'carteira', 'terceiro'] as const

/**
 * Opções de origem — exclusivo de uso interno pelos orquestradores
 * de classificação automática (`app/application/classificar-por-regra.ts`,
 * `classificar-posicao-por-regra.ts`). Omitido (chamada padrão, IPC de
 * correção humana) sempre grava `origem = 'manual'` — comportamento
 * idêntico ao de F3-D, sem mudança para os chamadores existentes.
 */
export interface OpcoesOrigemCorrecao {
  origem: 'regra' | 'manual'
  /** Presente quando a Categoria/Subcategoria veio de TabRegras/histórico (`app/domain/regra-categorizacao.ts`). */
  regraCategorizacaoId?: number
  regraVersaoAplicada?: number
  /** Presente quando a Categoria/Subcategoria veio da BASE DE CONHECIMENTO: `base_regra.id` e a versão do pacote. Nunca junto de `regraCategorizacaoId` para a mesma regra. */
  regraBaseId?: number
  regraBaseVersaoAplicada?: number
  /** Presente quando a Categoria/Subcategoria veio do mapeamento `categoriaEmissor` (pós-cobertura). Ambos podem coexistir quando as duas fontes concordam no mesmo alvo. */
  mapeamentoEmissorId?: number
  mapeamentoEmissorVersaoAplicada?: number
  /** Presente quando a Categoria/Subcategoria veio do mapeamento Código Ativo/nome (Fase 4 — taxonomia patrimonial). Só se aplica a Posição, nunca a Transacao. */
  mapeamentoAtivoId?: number
  mapeamentoAtivoVersaoAplicada?: number
  /**
   * Presente quando `origem: 'manual'` foi reaplicada automaticamente a
   * partir de uma regra aprendida patrimonial
   * NUNCA quando o valor foi digitado diretamente nesta ocorrência (esse
   * caso omite `opcoesOrigem` inteiramente, como sempre). Distingue
   * `manual_ocorrencia` de `manual_aprendida` sem um terceiro valor de
   * `origem`.
   */
  regraAprendidaPatrimonialId?: number
  regraAprendidaPatrimonialVersaoAplicada?: number
  /**
   * Presente quando `origem: 'manual'` foi reaplicada automaticamente a partir de uma regra aprendida de TRANSAÇÃO (S2/S3 do aprendizado
   * futuro conservador) — nunca quando digitada nesta ocorrência. A origem continua `'manual'`.
   */
  regraAprendidaTransacaoId?: number
  regraAprendidaTransacaoVersaoAplicada?: number
  /** Presente quando a Categoria/Subcategoria veio da regra PADRÃO do produto — camada de último recurso, nunca de regra importada. */
  regraPadraoChave?: string
  regraPadraoVersaoAplicada?: number
  /** Presente quando o tratamento "Compra de terceiros" veio de uma regra aprendida de terceiros; a origem continua 'manual' (decisão sua reaplicada). */
  regraTerceirosId?: number
  regraTerceirosVersaoAplicada?: number
}

/**
 * Núcleo transacional de `corrigirClassificacao`, sem abrir sua própria
 * transação — recebe `trx` já aberto (por `corrigirClassificacao` quando
 * chamada isoladamente, ou por um orquestrador de nível superior que
 * precisa compor esta escrita com outra na MESMA transação, ex.:
 * `corrigirClassificacaoPatrimonialComAprendizado`). Kysely não permite
 * abrir uma transação dentro de outra (`trx.transaction()` lança em tempo
 * de execução) — esta função existe exatamente para permitir composição
 * sem essa armadilha, nunca duplicando a lógica de correção.
 */
export interface OpcoesVigenciaCorrecao {
  /** Regime de vigência Itaú ATIVO (`RegimeLeitura.filtroVigenciaItau`) — só então a correção é verificada. */
  filtroVigenciaItauAtivo?: boolean
  /** Regime de vigência Santander ATIVO (`RegimeLeitura.filtroVigenciaSantander`) — só então a correção é verificada. */
  filtroVigenciaSantanderAtivo?: boolean
}

export async function aplicarCorrecaoClassificacaoNaTransacao(
  trx: Kysely<Database>,
  entidadeDefinitivaId: number,
  versaoEsperada: number,
  acoes: AcoesCorrecaoClassificacao,
  opcoesOrigem?: OpcoesOrigemCorrecao,
  opcoesVigencia?: OpcoesVigenciaCorrecao
): Promise<ResultadoCorrecao> {
  if (acoes.tipoEconomico?.acao === 'definir' && !ehTipoEconomicoValido(acoes.tipoEconomico.valor)) {
    throw new ClassificacaoInvalidaError(`tipo econômico inválido: "${acoes.tipoEconomico.valor}"`)
  }

  const entidade = await trx
    .selectFrom('entidade_definitiva')
    .select('id')
    .where('id', '=', entidadeDefinitivaId)
    .where('excluida_em', 'is', null)
    .executeTakeFirst()
  if (!entidade) {
    throw new ClassificacaoInvalidaError(`entidade definitiva ${entidadeDefinitivaId} não encontrada`)
  }

  // Gate de vigência Itaú/Santander, DENTRO desta mesma transação — nunca um pré-check separado (ver
  // `verificarVigenciaItauParaCorrecao`/`verificarVigenciaSantanderParaCorrecao`). Recusa sem tocar nenhuma
  // linha de classificação. As duas instituições são independentes; só uma delas pode se aplicar a uma
  // mesma entidade (origens diferentes), mas a checagem cobre ambas sem pressupor qual.
  if (opcoesVigencia?.filtroVigenciaItauAtivo === true) {
    const recusa = await verificarVigenciaItauParaCorrecao(trx, entidadeDefinitivaId)
    if (recusa) return { sucesso: false as const, motivo: recusa.motivo }
  }
  if (opcoesVigencia?.filtroVigenciaSantanderAtivo === true) {
    const recusa = await verificarVigenciaSantanderParaCorrecao(trx, entidadeDefinitivaId)
    if (recusa) return { sucesso: false as const, motivo: recusa.motivo }
  }

  const linhaAtual = await trx
    .selectFrom('classificacao_financeira')
    .select(['tipo_economico', 'categoria', 'subcategoria', 'carteira', 'versao', 'tratamento', 'terceiro'])
    .where('entidade_definitiva_id', '=', entidadeDefinitivaId)
    .executeTakeFirst()

  const versaoAtual = linhaAtual?.versao ?? 0
  if (versaoAtual !== versaoEsperada) {
    return { sucesso: false as const, motivo: 'conflito_versao' as const }
  }

  const atual: Classificacao = linhaParaClassificacao(linhaAtual)

  const novoTipo = resolverCampo(acoes.tipoEconomico, atual.tipoEconomico)
  // `terceiro` só existe com o tipo CompraTerceiros: ao sair desse tipo o nome é descartado junto (nunca fica nome órfão).
  const terceiroResolvido = novoTipo === 'CompraTerceiros' ? resolverCampo(acoes.terceiro, atual.terceiro ?? null) : null
  const novo: Classificacao = {
    tipoEconomico: novoTipo,
    categoria: resolverCampo(acoes.categoria, atual.categoria),
    subcategoria: resolverCampo(acoes.subcategoria, atual.subcategoria),
    carteira: resolverCampo(acoes.carteira, atual.carteira),
    terceiro: terceiroResolvido
  }
  if (novo.tipoEconomico === 'CompraTerceiros') {
    let nome: string
    try {
      nome = normalizarNomeTerceiro(novo.terceiro)
    } catch {
      throw new ClassificacaoInvalidaError('compra de terceiros exige o nome do terceiro')
    }
    novo.terceiro = nome
    const origem = await trx.selectFrom('entidade_definitiva as ed').innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id').select('ip.tipo as origemTipo').where('ed.id', '=', entidadeDefinitivaId).executeTakeFirst()
    if (!origem || !origemAceitaTerceiros(origem.origemTipo)) throw new ClassificacaoInvalidaError('compra de terceiros só existe em fatura de cartão')
  } else if (acoes.terceiro?.acao === 'definir') {
    throw new ClassificacaoInvalidaError('terceiro só vale para compra de terceiros')
  }

  if (novo.subcategoria !== null && novo.categoria === null) {
    throw new ClassificacaoInvalidaError('subcategoria não pode existir sem categoria — limpe subcategoria junto com categoria')
  }

  // A pessoa definiu o tipo desta linha à mão. A correção mais recente prevalece sobre a resposta de natureza, que fica no histórico como desfeita.
  if ((opcoesOrigem?.origem ?? 'manual') === 'manual' && (acoes.tipoEconomico?.acao === 'definir' || acoes.tipoEconomico?.acao === 'limpar')) {
    await trx
      .updateTable('pagamento_natureza_decisao')
      .set({ estado: 'desfeita', desfeito_em: new Date().toISOString() })
      .where('estado', '=', 'ativa')
      .where((eb) => eb.or([eb('pagamento_id', '=', entidadeDefinitivaId), eb('credito_id', '=', entidadeDefinitivaId)]))
      .execute()
  }

  const camposAlterados = CAMPOS.filter((campo) => (atual[campo] ?? null) !== (novo[campo] ?? null))

  if (camposAlterados.length === 0) {
    return { sucesso: true as const, versao: versaoAtual, alterado: false }
  }

  const agora = new Date().toISOString()
  const novaVersao = versaoAtual + 1
  const ehTerceiros = novo.tipoEconomico === 'CompraTerceiros'
  const valoresColuna = {
    // CompraTerceiros é guardada como Despesa + tratamento (os CHECKs de tipo não mudam); a leitura devolve o tipo lógico.
    tipo_economico: ehTerceiros ? 'Despesa' : novo.tipoEconomico,
    tratamento: ehTerceiros ? 'terceiros' : null,
    terceiro: ehTerceiros ? novo.terceiro ?? null : null,
    regra_terceiros_id: opcoesOrigem?.regraTerceirosId ?? null,
    regra_terceiros_versao: opcoesOrigem?.regraTerceirosVersaoAplicada ?? null,
    categoria: novo.categoria,
    subcategoria: novo.subcategoria,
    carteira: novo.carteira,
    origem: opcoesOrigem?.origem ?? 'manual',
    regra_categorizacao_id: opcoesOrigem?.regraCategorizacaoId ?? null,
    regra_versao_aplicada: opcoesOrigem?.regraVersaoAplicada ?? null,
    regra_base_id: opcoesOrigem?.regraBaseId ?? null,
    regra_base_versao: opcoesOrigem?.regraBaseVersaoAplicada ?? null,
    mapeamento_emissor_id: opcoesOrigem?.mapeamentoEmissorId ?? null,
    mapeamento_emissor_versao_aplicada: opcoesOrigem?.mapeamentoEmissorVersaoAplicada ?? null,
    mapeamento_ativo_id: opcoesOrigem?.mapeamentoAtivoId ?? null,
    mapeamento_ativo_versao_aplicada: opcoesOrigem?.mapeamentoAtivoVersaoAplicada ?? null,
    regra_aprendida_patrimonial_id: opcoesOrigem?.regraAprendidaPatrimonialId ?? null,
    regra_aprendida_patrimonial_versao_aplicada: opcoesOrigem?.regraAprendidaPatrimonialVersaoAplicada ?? null,
    regra_aprendida_transacao_id: opcoesOrigem?.regraAprendidaTransacaoId ?? null,
    regra_aprendida_transacao_versao_aplicada: opcoesOrigem?.regraAprendidaTransacaoVersaoAplicada ?? null,
    regra_padrao_chave: opcoesOrigem?.regraPadraoChave ?? null,
    regra_padrao_versao: opcoesOrigem?.regraPadraoVersaoAplicada ?? null
  }

  if (linhaAtual) {
    await trx
      .updateTable('classificacao_financeira')
      .set({ ...valoresColuna, versao: novaVersao, atualizado_em: agora })
      .where('entidade_definitiva_id', '=', entidadeDefinitivaId)
      .where('versao', '=', versaoAtual)
      .execute()
  } else {
    await trx
      .insertInto('classificacao_financeira')
      .values({ entidade_definitiva_id: entidadeDefinitivaId, ...valoresColuna, versao: novaVersao, atualizado_em: agora })
      .execute()
  }

  for (const campo of camposAlterados) {
    await trx
      .insertInto('classificacao_historico')
      .values({
        entidade_definitiva_id: entidadeDefinitivaId,
        campo,
        valor_anterior: atual[campo] ?? null,
        valor_novo: novo[campo] ?? null,
        alterado_em: agora,
        execucao_base_id: execucaoBaseAtual()
      })
      .execute()
  }

  return { sucesso: true as const, versao: novaVersao, alterado: true }
}

/**
 * Corrige a classificação de uma entidade de forma atômica e auditada
 * . `versaoEsperada` é a versão lida por último pelo chamador (`0`
 * quando nunca classificada) — divergência devolve `conflito_versao` em
 * vez de aplicar às cegas por cima de uma leitura desatualizada. Cada
 * campo é resolvido independentemente (preservar/definir/limpar); só os
 * campos cujo valor final difere do atual geram linha de histórico —
 * repetir a mesma correção nunca produz histórico nem incrementa versão.
 * Abre sua PRÓPRIA transação — para compor esta escrita com outra na MESMA
 * transação, use `aplicarCorrecaoClassificacaoNaTransacao` diretamente.
 */
export async function corrigirClassificacao(
  db: Kysely<Database>,
  entidadeDefinitivaId: number,
  versaoEsperada: number,
  acoes: AcoesCorrecaoClassificacao,
  opcoesOrigem?: OpcoesOrigemCorrecao,
  opcoesVigencia?: OpcoesVigenciaCorrecao
): Promise<ResultadoCorrecao> {
  return db.transaction().execute((trx) => aplicarCorrecaoClassificacaoNaTransacao(trx, entidadeDefinitivaId, versaoEsperada, acoes, opcoesOrigem, opcoesVigencia))
}

/**
 * Pós- (D2 + rastreabilidade): a reavaliação patrimonial chega ao MESMO par por OUTRA fonte (ex.: o par padrão do produto, dado sem base ativa, e depois o
 * mesmo par pela base ativada). Nenhum campo de classificação muda — então `corrigirClassificacao` não grava nada —, mas a origem auditável precisa ser a fonte
 * que decide agora. Só classificação AUTOMÁTICA (origem 'regra') e só as colunas de proveniência patrimonial; versão otimista como sempre. Sem linha de histórico
 * (o histórico registra mudança de valor de campo, e nenhum valor mudou).
 */
export async function atualizarProvenienciaPatrimonialAutomatica(
  db: Kysely<Database>,
  entidadeDefinitivaId: number,
  versaoEsperada: number,
  opcoesOrigem: OpcoesOrigemCorrecao
): Promise<{ atualizada: boolean }> {
  if (opcoesOrigem.origem !== 'regra') return { atualizada: false }
  const r = await db
    .updateTable('classificacao_financeira')
    .set({
      regra_base_id: opcoesOrigem.regraBaseId ?? null,
      regra_base_versao: opcoesOrigem.regraBaseVersaoAplicada ?? null,
      mapeamento_ativo_id: opcoesOrigem.mapeamentoAtivoId ?? null,
      mapeamento_ativo_versao_aplicada: opcoesOrigem.mapeamentoAtivoVersaoAplicada ?? null,
      regra_padrao_chave: opcoesOrigem.regraPadraoChave ?? null,
      regra_padrao_versao: opcoesOrigem.regraPadraoVersaoAplicada ?? null,
      versao: versaoEsperada + 1,
      atualizado_em: new Date().toISOString()
    })
    .where('entidade_definitiva_id', '=', entidadeDefinitivaId)
    .where('versao', '=', versaoEsperada)
    .where('origem', '=', 'regra')
    .executeTakeFirst()
  return { atualizada: Number(r.numUpdatedRows) === 1 }
}
