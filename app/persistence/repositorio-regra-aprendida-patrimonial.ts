import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { ehCodigoNegociacaoB3, type IdentidadeAtivo } from '../domain/identidade-ativo.js'
import type { RegraAprendidaClassificacaoPatrimonial } from '../domain/aprendizado-classificacao-patrimonial.js'

/**
 * Persistência da regra aprendida reaproveitável de classificação
 * patrimonial manual. Mesma disciplina
 * transacional de `repositorio-classificacao.ts`/`repositorio-
 * competencia.ts`: estado atual + histórico append-only + versão
 * cometem ou revertem juntos, dentro de uma ÚNICA `db.transaction()` —
 * nunca uma escrita separada depois do commit. Módulo isolado desta fatia:
 * ainda não é chamado por `corrigirClassificacao`/
 * `aplicarClassificacaoPatrimonialPorRegra` (wiring é fatia futura).
 */

export class RegraAprendidaInvalidaError extends Error {}

/** Sentinela de `origem_tipo` reservada para identidade forte — nunca escopada por origemTipo, contrato aprovado. */
const ORIGEM_TIPO_SENTINELA_FORTE = ''

type TipoIdentidadeColuna = 'forte' | 'nome_livre'
type EstadoRegra = 'ativa' | 'desativada'

interface ColunasIdentidade {
  tipo_identidade: TipoIdentidadeColuna
  chave_normalizada: string
  origem_tipo: string
}

function colunasIdentidade(identidade: IdentidadeAtivo): ColunasIdentidade {
  if (identidade.tipo === 'forte') {
    return { tipo_identidade: 'forte', chave_normalizada: identidade.codigoNormalizado, origem_tipo: ORIGEM_TIPO_SENTINELA_FORTE }
  }
  return { tipo_identidade: 'nome_livre', chave_normalizada: identidade.nomeNormalizado, origem_tipo: identidade.origemTipo }
}

function identidadeDaLinha(linha: { tipo_identidade: string; chave_normalizada: string; origem_tipo: string }): IdentidadeAtivo {
  if (linha.tipo_identidade === 'forte') return { tipo: 'forte', codigoNormalizado: linha.chave_normalizada }
  return { tipo: 'nomeLivre', nomeNormalizado: linha.chave_normalizada, origemTipo: linha.origem_tipo }
}

export interface RegraAprendidaComVersao {
  id: number
  categoria: string
  subcategoria: string
  estado: EstadoRegra
  versao: number
}

/**
 * Linha que a identidade FORTE de um código de Ativos tinha antes da S6 (nome livre escopado em `posicao-ativos`): é o mesmo ativo (`identidadesEquivalentes`). Usada só quando
 * não existe linha forte — o ponto único em que a decisão antiga da pessoa continua sendo a regra desse ativo.
 */
function colunasLegadoDeAtivos(identidade: IdentidadeAtivo): ColunasIdentidade | null {
  if (identidade.tipo !== 'forte' || !ehCodigoNegociacaoB3(identidade.codigoNormalizado)) return null
  return { tipo_identidade: 'nome_livre', chave_normalizada: identidade.codigoNormalizado, origem_tipo: 'posicao-ativos' }
}

export async function obterRegraAprendida(db: Kysely<Database>, identidade: IdentidadeAtivo): Promise<RegraAprendidaComVersao | null> {
  const colunas = colunasIdentidade(identidade)
  const consulta = (c: ColunasIdentidade) =>
    db
      .selectFrom('regra_aprendida_classificacao_patrimonial')
      .select(['id', 'categoria', 'subcategoria', 'estado', 'versao'])
      .where('tipo_identidade', '=', c.tipo_identidade)
      .where('chave_normalizada', '=', c.chave_normalizada)
      .where('origem_tipo', '=', c.origem_tipo)
      .executeTakeFirst()
  let linha = await consulta(colunas)
  const legado = colunasLegadoDeAtivos(identidade)
  if (!linha && legado) linha = await consulta(legado)
  if (!linha) return null
  return { id: linha.id, categoria: linha.categoria, subcategoria: linha.subcategoria, estado: linha.estado as EstadoRegra, versao: linha.versao }
}

/**
 * Todas as regras ATIVAS, já como `IdentidadeAtivo` (`app/domain/identidade-
 * ativo.ts`) — insumo direto de `resolverRegraAprendida`
 * (`app/domain/aprendizado-classificacao-patrimonial.ts`). Regra
 * `'desativada'` nunca é retornada aqui — o resolver nunca a enxerga.
 */
export async function listarRegrasAprendidasAtivas(db: Kysely<Database>): Promise<RegraAprendidaClassificacaoPatrimonial[]> {
  const linhas = await db
    .selectFrom('regra_aprendida_classificacao_patrimonial')
    .select(['id', 'tipo_identidade', 'chave_normalizada', 'origem_tipo', 'categoria', 'subcategoria', 'versao'])
    .where('estado', '=', 'ativa')
    .execute()
  return linhas.map((l) => ({
    id: l.id,
    identidade: identidadeDaLinha(l),
    categoria: l.categoria,
    subcategoria: l.subcategoria,
    versao: l.versao
  }))
}

export interface RegraAprendidaPatrimonialListada {
  id: number
  identidade: IdentidadeAtivo
  categoria: string
  subcategoria: string
  estado: EstadoRegra
  versao: number
  /** Posição cuja correção humana produziu a última escrita da regra (para exibir o nome reconhecível do ativo); `null` se desconhecida. */
  posicaoExemploId: number | null
}

/** TODAS as regras (ativas e desativadas) — só para a governança/lista; o resolver continua usando `listarRegrasAprendidasAtivas`. */
export async function listarRegrasAprendidasPatrimoniais(db: Kysely<Database>): Promise<RegraAprendidaPatrimonialListada[]> {
  const linhas = await db.selectFrom('regra_aprendida_classificacao_patrimonial').selectAll().orderBy('id').execute()
  const resultado: RegraAprendidaPatrimonialListada[] = []
  for (const l of linhas) {
    const exemplo = await db
      .selectFrom('regra_aprendida_classificacao_patrimonial_historico')
      .select('origem_entidade_definitiva_id')
      .where('regra_id', '=', l.id)
      .where('origem_entidade_definitiva_id', 'is not', null)
      .orderBy('id', 'desc')
      .executeTakeFirst()
    resultado.push({
      id: l.id,
      identidade: identidadeDaLinha(l),
      categoria: l.categoria,
      subcategoria: l.subcategoria,
      estado: l.estado as EstadoRegra,
      versao: l.versao,
      posicaoExemploId: exemplo?.origem_entidade_definitiva_id ?? null
    })
  }
  return resultado
}

export async function obterRegraAprendidaPatrimonialPorId(db: Kysely<Database>, id: number): Promise<RegraAprendidaPatrimonialListada | null> {
  return (await listarRegrasAprendidasPatrimoniais(db)).find((r) => r.id === id) ?? null
}

export type ResultadoEscritaRegraAprendida =
  | { sucesso: true; regraId: number; versao: number; alterado: boolean }
  | { sucesso: false; motivo: 'conflito_versao' }
  | { sucesso: false; motivo: 'inexistente' }

interface DadosRegraAprendida {
  categoria: string
  subcategoria: string
  estado: EstadoRegra
}

/**
 * Núcleo transacional de `salvarRegraAprendida`, sem abrir sua própria
 * transação — recebe `trx` já aberto (por `salvarRegraAprendida` quando
 * chamada isoladamente, ou por um orquestrador de nível superior que
 * precisa compor esta escrita com outra na MESMA transação, ex.:
 * `corrigirClassificacaoPatrimonialComAprendizado`). Kysely não permite
 * abrir uma transação dentro de outra (`trx.transaction()` lança em tempo
 * de execução) — esta função existe exatamente para permitir composição
 * sem essa armadilha, nunca duplicando a lógica de escrita.
 *
 * `origemEntidadeDefinitivaId` — a Posição cuja correção
 * humana produziu esta escrita, registrada no histórico (rastreabilidade:
 * "esta regra foi aprendida a partir de qual correção humana?").
 * `undefined`/omitido para escritas não ligadas a uma ocorrência específica
 * (ex.: uma futura desativação administrativa).
 */
async function aplicarEscritaRegraAprendidaNaTransacao(
  trx: Kysely<Database>,
  identidade: IdentidadeAtivo,
  versaoEsperada: number,
  resolverDados: (atual: DadosRegraAprendida | null) => DadosRegraAprendida | { erro: 'inexistente' },
  origemEntidadeDefinitivaId?: number
): Promise<ResultadoEscritaRegraAprendida> {
  const colunas = colunasIdentidade(identidade)

  const consulta = (c: ColunasIdentidade) =>
    trx
      .selectFrom('regra_aprendida_classificacao_patrimonial')
      .select(['id', 'categoria', 'subcategoria', 'estado', 'versao'])
      .where('tipo_identidade', '=', c.tipo_identidade)
      .where('chave_normalizada', '=', c.chave_normalizada)
      .where('origem_tipo', '=', c.origem_tipo)
      .executeTakeFirst()
  let linhaAtual = await consulta(colunas)
  // Regra de Ativos gravada antes da S6 como nome livre: é adotada (a mesma linha, id e versão) e passa a identidade forte ao ser escrita — nunca duplicada.
  let adotaLegado = false
  const legado = colunasLegadoDeAtivos(identidade)
  if (!linhaAtual && legado) {
    linhaAtual = await consulta(legado)
    adotaLegado = linhaAtual !== undefined
  }

  const versaoAtual = linhaAtual?.versao ?? 0
  if (versaoAtual !== versaoEsperada) {
    return { sucesso: false as const, motivo: 'conflito_versao' as const }
  }

  const atual: DadosRegraAprendida | null = linhaAtual
    ? { categoria: linhaAtual.categoria, subcategoria: linhaAtual.subcategoria, estado: linhaAtual.estado as EstadoRegra }
    : null

  const dados = resolverDados(atual)
  if ('erro' in dados) {
    return { sucesso: false as const, motivo: 'inexistente' as const }
  }

  const inalterado = atual !== null && atual.categoria === dados.categoria && atual.subcategoria === dados.subcategoria && atual.estado === dados.estado
  if (inalterado) {
    return { sucesso: true as const, regraId: linhaAtual!.id, versao: versaoAtual, alterado: false }
  }

  const agora = new Date().toISOString()
  const versaoFinal = versaoAtual + 1
  let regraId: number

  if (linhaAtual) {
    await trx
      .updateTable('regra_aprendida_classificacao_patrimonial')
      .set({
        categoria: dados.categoria,
        subcategoria: dados.subcategoria,
        estado: dados.estado,
        versao: versaoFinal,
        atualizado_em: agora,
        ...(adotaLegado ? { tipo_identidade: colunas.tipo_identidade, origem_tipo: colunas.origem_tipo } : {})
      })
      .where('id', '=', linhaAtual.id)
      .where('versao', '=', versaoAtual)
      .execute()
    regraId = linhaAtual.id
  } else {
    const inserida = await trx
      .insertInto('regra_aprendida_classificacao_patrimonial')
      .values({
        tipo_identidade: colunas.tipo_identidade,
        chave_normalizada: colunas.chave_normalizada,
        origem_tipo: colunas.origem_tipo,
        categoria: dados.categoria,
        subcategoria: dados.subcategoria,
        estado: dados.estado,
        versao: versaoFinal,
        criado_em: agora,
        atualizado_em: agora
      })
      .executeTakeFirstOrThrow()
    regraId = Number(inserida.insertId)
  }

  await trx
    .insertInto('regra_aprendida_classificacao_patrimonial_historico')
    .values({
      regra_id: regraId,
      categoria_anterior: atual?.categoria ?? null,
      subcategoria_anterior: atual?.subcategoria ?? null,
      estado_anterior: atual?.estado ?? null,
      categoria_novo: dados.categoria,
      subcategoria_novo: dados.subcategoria,
      estado_novo: dados.estado,
      origem_entidade_definitiva_id: origemEntidadeDefinitivaId ?? null,
      alterado_em: agora
    })
    .execute()

  return { sucesso: true as const, regraId, versao: versaoFinal, alterado: true }
}

/** Abre sua PRÓPRIA transação — para compor esta escrita com outra na MESMA transação, use `aplicarEscritaRegraAprendidaNaTransacao` diretamente. */
async function salvarRegraAprendida(
  db: Kysely<Database>,
  identidade: IdentidadeAtivo,
  versaoEsperada: number,
  resolverDados: (atual: DadosRegraAprendida | null) => DadosRegraAprendida | { erro: 'inexistente' },
  origemEntidadeDefinitivaId?: number
): Promise<ResultadoEscritaRegraAprendida> {
  return db
    .transaction()
    .execute((trx) => aplicarEscritaRegraAprendidaNaTransacao(trx, identidade, versaoEsperada, resolverDados, origemEntidadeDefinitivaId))
}

/**
 * Valida Categoria/Subcategoria contra `categoria_taxonomia_patrimonial`
 * ANTES de qualquer escrita — nunca cria categoria nova silenciosamente
 * (reforçado também pela FK composta no schema, `migrations.ts` v15 —
 * defesa em profundidade, nunca só a validação de aplicação). Exportada
 * para reuso por `corrigirClassificacaoPatrimonialComAprendizado`
 * (`app/application/classificar-posicao-manualmente.ts`), que precisa da
 * MESMA validação para a ocorrência E a regra aprendida — nunca duas
 * implementações da mesma checagem.
 */
export async function validarCategoriaNaTaxonomia(db: Kysely<Database>, categoria: string, subcategoria: string): Promise<void> {
  const existe = await db
    .selectFrom('categoria_taxonomia_patrimonial')
    .select('id')
    .where('categoria', '=', categoria)
    .where('subcategoria', '=', subcategoria)
    .executeTakeFirst()
  if (!existe) {
    throw new RegraAprendidaInvalidaError(`categoria/subcategoria fora da taxonomia patrimonial existente: "${categoria}" / "${subcategoria}"`)
  }
}

/**
 * Cria ou corrige a regra aprendida ATIVA de uma identidade —
 * Categoria/Subcategoria são validadas contra a taxonomia patrimonial
 * ANTES de qualquer escrita. `versaoEsperada` é a versão lida por último
 * pelo chamador (`0` quando a regra ainda não existe para esta identidade).
 */
export async function registrarRegraAprendida(
  db: Kysely<Database>,
  identidade: IdentidadeAtivo,
  versaoEsperada: number,
  categoria: string,
  subcategoria: string
): Promise<ResultadoEscritaRegraAprendida> {
  await validarCategoriaNaTaxonomia(db, categoria, subcategoria)
  return salvarRegraAprendida(db, identidade, versaoEsperada, () => ({ categoria, subcategoria, estado: 'ativa' }))
}

/**
 * Desativa a regra aprendida de uma identidade — nunca DELETE físico.
 * Categoria/Subcategoria da linha permanecem preservadas (só `estado` vira
 * `'desativada'`); `listarRegrasAprendidasAtivas`/o resolver nunca a
 * enxergam mais, mas o histórico e a linha continuam íntegros.
 */
export async function desativarRegraAprendida(db: Kysely<Database>, identidade: IdentidadeAtivo, versaoEsperada: number): Promise<ResultadoEscritaRegraAprendida> {
  return salvarRegraAprendida(db, identidade, versaoEsperada, (atual) => {
    if (!atual) return { erro: 'inexistente' as const }
    return { categoria: atual.categoria, subcategoria: atual.subcategoria, estado: 'desativada' }
  })
}

export { aplicarEscritaRegraAprendidaNaTransacao }
