import { sql, type Kysely } from 'kysely'
import type { Database } from './schema.js'
import { periodoPorVencimentoDocumento, type Periodo } from '../domain/periodo.js'
import { ORIGENS_TIPO_SEM_DATA_DE_REFERENCIA, origemTipoSemDataDeReferencia } from '../domain/resumo-carteira.js'

/** Tipos cuja competência só pode existir por declaração humana. */
export const ORIGENS_TIPO_COMPETENCIA_DECLARADA = [
  ...ORIGENS_TIPO_SEM_DATA_DE_REFERENCIA,
  'lancamento-fatura-santander'
] as const

export function origemTipoExigeCompetenciaDeclarada(tipo: string): boolean {
  return (ORIGENS_TIPO_COMPETENCIA_DECLARADA as readonly string[]).includes(tipo)
}

/**
 * Competência documental DECLARADA (decisão
 * explícita do usuário) — persistência separada de `entidade_definitiva`
 * (nunca muta `payload_json`/evidência extraída), mesma disciplina de
 * `repositorio-classificacao.ts`: uma linha "atual" (`competencia_declarada`,
 * `UNIQUE(documento_fisico_id)`, `versao` para concorrência otimista) +
 * histórico append-only (`competencia_declarada_historico`). Nunca inferida
 * do nome do arquivo, da data de importação ou de qualquer data interna do
 * documento — só decisão humana explícita, via `declararCompetencia`.
 *
 * Correção pós-auditoria (P0 — atomicidade): `declararCompetencia` grava
 * `competencia_declarada` + `competencia_declarada_historico` E reavalia
 * `entidade_definitiva.periodo_ano/periodo_mes` do mesmo documento DENTRO
 * da MESMA transação — as três escritas cometem ou revertem juntas. Nunca
 * mais uma chamada separada depois do commit (a versão anterior deixava
 * uma janela real de estado parcial permanente — corrigida aqui).
 */

export class CompetenciaInvalidaError extends Error {}

export interface CompetenciaDeclaradaComVersao {
  ano: number
  mes: number
  versao: number
}

function ehMesValido(mes: number): boolean {
  return Number.isInteger(mes) && mes >= 1 && mes <= 12
}

export async function obterCompetenciaDeclarada(db: Kysely<Database>, documentoFisicoId: string): Promise<CompetenciaDeclaradaComVersao | null> {
  const linha = await db
    .selectFrom('competencia_declarada')
    .select(['ano', 'mes', 'versao'])
    .where('documento_fisico_id', '=', documentoFisicoId)
    .executeTakeFirst()
  return linha ?? null
}

/** Versão em lote — evita N+1 ao montar listas (Resumo da Carteira/Documentos). */
export async function obterCompetenciasDeclaradas(
  db: Kysely<Database>,
  documentoFisicoIds: readonly string[]
): Promise<Map<string, CompetenciaDeclaradaComVersao>> {
  const mapa = new Map<string, CompetenciaDeclaradaComVersao>()
  if (documentoFisicoIds.length === 0) return mapa
  const linhas = await db
    .selectFrom('competencia_declarada')
    .select(['documento_fisico_id', 'ano', 'mes', 'versao'])
    .where('documento_fisico_id', 'in', documentoFisicoIds as string[])
    .execute()
  for (const linha of linhas) {
    mapa.set(linha.documento_fisico_id, { ano: linha.ano, mes: linha.mes, versao: linha.versao })
  }
  return mapa
}

export interface CompetenciaDeclaradaListada {
  documentoFisicoId: string
  nomeArquivoOriginal: string | null
  ano: number
  mes: number
  versao: number
  /** 'identificada-pelo-xp' só quando a identificação automática existe, o mês atual é o identificado e a pessoa nunca mexeu (versão 1, um registro no histórico). */
  origem: 'identificada-pelo-xp' | 'pessoa'
  historico: { anoAnterior: number | null; mesAnterior: number | null; anoNovo: number; mesNovo: number; alteradoEm: string }[]
}

/** Competências JÁ declaradas (mais recentes primeiro), com o histórico append-only de cada uma — base da correção pela interface. */
export async function listarCompetenciasDeclaradas(db: Kysely<Database>): Promise<CompetenciaDeclaradaListada[]> {
  const atuais = await db
    .selectFrom('competencia_declarada as cd')
    .innerJoin('documento_fisico as df', 'df.id', 'cd.documento_fisico_id')
    .select(['cd.documento_fisico_id as documentoFisicoId', 'df.nome_arquivo_original as nomeArquivoOriginal', 'cd.ano', 'cd.mes', 'cd.versao'])
    .orderBy('cd.atualizado_em', 'desc')
    .orderBy('cd.id', 'desc')
    .execute()
  if (atuais.length === 0) return []
  const historico = await db
    .selectFrom('competencia_declarada_historico')
    .select(['documento_fisico_id', 'ano_anterior', 'mes_anterior', 'ano_novo', 'mes_novo', 'alterado_em'])
    .orderBy('id')
    .execute()
  const automaticas = new Map((await db.selectFrom('identificacao_automatica_ativos').select(['documento_fisico_id', 'ano', 'mes']).execute()).map((r) => [r.documento_fisico_id, r]))
  return atuais.map((a) => ({
    documentoFisicoId: a.documentoFisicoId,
    nomeArquivoOriginal: a.nomeArquivoOriginal,
    ano: a.ano,
    mes: a.mes,
    versao: a.versao,
    origem: ((auto) => (auto !== undefined && auto.ano === a.ano && auto.mes === a.mes && a.versao === 1 && historico.filter((h) => h.documento_fisico_id === a.documentoFisicoId).length === 1 ? 'identificada-pelo-xp' : 'pessoa'))(automaticas.get(a.documentoFisicoId)),
    historico: historico
      .filter((h) => h.documento_fisico_id === a.documentoFisicoId)
      .map((h) => ({ anoAnterior: h.ano_anterior, mesAnterior: h.mes_anterior, anoNovo: h.ano_novo, mesNovo: h.mes_novo, alteradoEm: h.alterado_em }))
  }))
}

export type ResultadoDeclaracaoCompetencia =
  | { sucesso: true; versao: number; alterado: boolean }
  | { sucesso: false; motivo: 'conflito_versao' | 'documento_nao_elegivel' }

/**
 * `true` só quando o documento tem ao menos um registro de capacidade
 * ELEGÍVEL (`ORIGENS_TIPO_SEM_DATA_DE_REFERENCIA` — fonte canônica única,
 * nunca uma segunda lista aqui). Escrita (`declararCompetencia`) e leitura
 * de fallback (`obterPeriodoDeclaradoDoRegistro`) usam a MESMA checagem —
 * nunca dependem só da UI para nunca declarar competência num documento que
 * não precisa dela (ex.: XP, Banco A, C6, Operações Finalizadas).
 * Exportada para reuso por `criarProcessadorComPersistencia`
 * (`processar-documento.ts`), que precisa da MESMA resposta para decidir se
 * mostra o prompt "Competência não informada" logo após o upload — nunca
 * uma segunda lista/heurística divergente (`modelo === 'multi-capacidade'`
 * sozinho NÃO é suficiente: XP e Operações Finalizadas também são
 * multi-capacidade, mas têm data interna real e nunca devem pedir
 * competência).
 */
export async function documentoTemCapacidadeElegivel(trx: Kysely<Database>, documentoFisicoId: string): Promise<boolean> {
  const linha = await trx
    .selectFrom('documento_processamento as dp')
    .where('dp.excluido_em', 'is', null)
    .innerJoin('registro_extraido as re', 're.processamento_id', 'dp.id')
    .innerJoin('item_proposto as ip', 'ip.registro_extraido_id', 're.id')
    .select('ip.id')
    .where('dp.documento_fisico_id', '=', documentoFisicoId)
    .where('ip.tipo', 'in', [...ORIGENS_TIPO_COMPETENCIA_DECLARADA])
    .where(sql<boolean>`json_extract(ip.payload_json, '$.dataReferencia') is null`)
    .executeTakeFirst()
  return linha !== undefined
}

/**
 * Declara ou corrige a competência de um documento físico — unidade
 * transacional única (P0 da auditoria pós-Fase-5): valida elegibilidade,
 * valida versão/estado atual, grava `competencia_declarada` +
 * `competencia_declarada_historico` e reavalia `entidade_definitiva` do
 * mesmo documento, tudo dentro da MESMA `db.transaction()` — qualquer falha
 * em qualquer etapa reverte as quatro escritas juntas, nunca um commit
 * parcial. `versaoEsperada` é a versão lida por último pelo chamador (`0`
 * quando nunca declarada); divergência devolve `conflito_versao` em vez de
 * aplicar às cegas por cima de uma leitura desatualizada.
 *
 * Decisão explícita (auditoria pós-implementação, item E — "reparar
 * derivado ou rotina separada"): a reavaliação de `entidade_definitiva`
 * roda SEMPRE, mesmo quando o valor declarado é idêntico ao já vigente
 * (`alterado: false`, sem histórico novo, sem incremento de versão) — é uma
 * segunda `UPDATE` idempotente e barata dentro da MESMA transação, nunca
 * uma rotina de reparo separada. Isso fecha, por construção, qualquer
 * drift legado entre `competencia_declarada` e `entidade_definitiva` (ex.:
 * de um banco criado antes desta correção) sempre que o documento for
 * tocado de novo — sem inventar um mecanismo de reparo novo/exposto.
 */
export async function declararCompetencia(
  db: Kysely<Database>,
  documentoFisicoId: string,
  versaoEsperada: number,
  periodo: Periodo
): Promise<ResultadoDeclaracaoCompetencia> {
  if (!ehMesValido(periodo.mes)) {
    throw new CompetenciaInvalidaError(`mês inválido: ${periodo.mes}`)
  }
  if (!Number.isInteger(periodo.ano) || periodo.ano < 2000 || periodo.ano > 2100) {
    throw new CompetenciaInvalidaError(`ano inválido: ${periodo.ano}`)
  }

  return db.transaction().execute(async (trx) => {
    const documento = await trx.selectFrom('documento_fisico').select('id').where('id', '=', documentoFisicoId).executeTakeFirst()
    if (!documento) {
      throw new CompetenciaInvalidaError(`documento físico ${documentoFisicoId} não encontrado`)
    }

    if (!(await documentoTemCapacidadeElegivel(trx, documentoFisicoId))) {
      return { sucesso: false as const, motivo: 'documento_nao_elegivel' as const }
    }

    const linhaAtual = await trx
      .selectFrom('competencia_declarada')
      .select(['ano', 'mes', 'versao'])
      .where('documento_fisico_id', '=', documentoFisicoId)
      .executeTakeFirst()

    const versaoAtual = linhaAtual?.versao ?? 0
    if (versaoAtual !== versaoEsperada) {
      return { sucesso: false as const, motivo: 'conflito_versao' as const }
    }

    const valorInalterado = linhaAtual !== undefined && linhaAtual.ano === periodo.ano && linhaAtual.mes === periodo.mes
    let versaoFinal = versaoAtual

    if (!valorInalterado) {
      versaoFinal = versaoAtual + 1
      const agora = new Date().toISOString()

      if (linhaAtual) {
        await trx
          .updateTable('competencia_declarada')
          .set({ ano: periodo.ano, mes: periodo.mes, versao: versaoFinal, atualizado_em: agora })
          .where('documento_fisico_id', '=', documentoFisicoId)
          .where('versao', '=', versaoAtual)
          .execute()
      } else {
        await trx
          .insertInto('competencia_declarada')
          .values({ documento_fisico_id: documentoFisicoId, ano: periodo.ano, mes: periodo.mes, versao: versaoFinal, atualizado_em: agora })
          .execute()
      }

      await trx
        .insertInto('competencia_declarada_historico')
        .values({
          documento_fisico_id: documentoFisicoId,
          ano_anterior: linhaAtual?.ano ?? null,
          mes_anterior: linhaAtual?.mes ?? null,
          ano_novo: periodo.ano,
          mes_novo: periodo.mes,
          alterado_em: agora
        })
        .execute()
    }

    // Sempre reavalia, mesmo em no-op (ver doc-comment acima) — mesma transação, nunca uma chamada
    // separada depois do commit.
    await reavaliarPeriodoDocumento(trx, documentoFisicoId, periodo)

    return { sucesso: true as const, versao: versaoFinal, alterado: !valorInalterado }
  })
}

/**
 * Períodos por VENCIMENTO impresso das faturas Santander ainda não excluídas, por documento físico. Só entra quem tem o vencimento legível e válido
 * a competência declarada pelo usuário (`competencia_declarada`) continua prevalecendo onde existir.
 */
export async function mapaPeriodoPorVencimentoSantander(db: Kysely<Database>, documentoFisicoIds?: readonly string[]): Promise<Map<string, Periodo>> {
  let consulta = db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .where('dp.formato', '=', 'santander-fatura')
    .where('re.tipo', '=', 'santander-fatura-documento')
    .select(['dp.documento_fisico_id as id', 're.payload_json as payload'])
  if (documentoFisicoIds) {
    if (documentoFisicoIds.length === 0) return new Map()
    consulta = consulta.where('dp.documento_fisico_id', 'in', [...documentoFisicoIds])
  }
  const mapa = new Map<string, Periodo>()
  for (const l of await consulta.execute()) {
    const periodo = periodoPorVencimentoDocumento((JSON.parse(l.payload) as { vencimentoOriginal?: string | null }).vencimentoOriginal)
    if (periodo) mapa.set(l.id, periodo)
  }
  return mapa
}

/** Período por vencimento para UM item de fatura Santander (fallback de `confirmarItem`, depois da competência declarada). */
export async function obterPeriodoPorVencimentoDoRegistro(db: Kysely<Database>, itemPropostoId: number): Promise<Periodo | null> {
  const linha = await db
    .selectFrom('item_proposto as ip')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select('dp.documento_fisico_id as id')
    .where('ip.id', '=', itemPropostoId)
    .where('ip.tipo', '=', 'lancamento-fatura-santander')
    .executeTakeFirst()
  if (!linha) return null
  return (await mapaPeriodoPorVencimentoSantander(db, [linha.id])).get(linha.id) ?? null
}

/**
 * Preenche o período das entidades de fatura Santander que ficaram SEM mês (promovidas antes desta regra) pelo vencimento do próprio documento.
 * Idempotente; só toca `periodo` nulo — nunca sobrescreve competência declarada nem corrige mês já resolvido.
 */
export async function repararPeriodoFaturasSantanderPorVencimento(db: Kysely<Database>): Promise<number> {
  const semMes = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .where('ip.tipo', '=', 'lancamento-fatura-santander')
    .where('ed.periodo_ano', 'is', null)
    .select(['dp.documento_fisico_id as documento'])
    .distinct()
    .execute()
  if (semMes.length === 0) return 0
  const declaradas = await obterCompetenciasDeclaradas(db, semMes.map((s) => s.documento))
  const mapa = await mapaPeriodoPorVencimentoSantander(db, semMes.map((s) => s.documento))
  let atualizadas = 0
  for (const { documento } of semMes) {
    if (declaradas.has(documento)) continue
    const periodo = mapa.get(documento)
    if (!periodo) continue
    const r = await db
      .updateTable('entidade_definitiva')
      .set({ periodo_ano: periodo.ano, periodo_mes: periodo.mes })
      .where('periodo_ano', 'is', null)
      .where('id', 'in', (eb) =>
        eb
          .selectFrom('entidade_definitiva as e2')
          .innerJoin('item_proposto as i2', 'i2.id', 'e2.item_proposto_id')
          .innerJoin('registro_extraido as r2', 'r2.id', 'i2.registro_extraido_id')
          .innerJoin('documento_processamento as d2', 'd2.id', 'r2.processamento_id')
          .select('e2.id')
          .where('d2.documento_fisico_id', '=', documento)
          .where('d2.excluido_em', 'is', null)
          .where('i2.tipo', '=', 'lancamento-fatura-santander')
      )
      .executeTakeFirst()
    atualizadas += Number(r.numUpdatedRows ?? 0)
  }
  return atualizadas
}

/**
 * Documentos físicos que têm ao menos uma capacidade sem competência
 * interna confiável (`ORIGENS_TIPO_SEM_DATA_DE_REFERENCIA`) e ainda não têm
 * competência declarada — "Competência não informada"
 * . Nunca inclui documentos de capacidades com
 * data-base real (XP, BTG Fundos) — essas nunca precisam de declaração.
 */
export interface DocumentoSemCompetenciaDeclarada {
  documentoFisicoId: string
  nomeArquivoOriginal: string | null
  criadoEm: string
  /** Tipos dos itens do documento — base das sugestões de mês. */
  origens: string[]
}

export async function listarDocumentosSemCompetenciaDeclarada(db: Kysely<Database>): Promise<DocumentoSemCompetenciaDeclarada[]> {
  const linhas = await db
    .selectFrom('documento_fisico as df')
    .innerJoin('documento_processamento as dp', 'dp.documento_fisico_id', 'df.id')
    .where('dp.excluido_em', 'is', null)
    .innerJoin('registro_extraido as re', 're.processamento_id', 'dp.id')
    .innerJoin('item_proposto as ip', 'ip.registro_extraido_id', 're.id')
    .leftJoin('competencia_declarada as cd', 'cd.documento_fisico_id', 'df.id')
    .select(['df.id as documentoFisicoId', 'df.nome_arquivo_original as nomeArquivoOriginal', 'df.criado_em as criadoEm', 'ip.tipo as origemTipo', 'ip.payload_json as payloadItem', 'cd.id as competenciaId'])
    .execute()

  const comVencimento = await mapaPeriodoPorVencimentoSantander(db)
  const porDocumento = new Map<string, { nomeArquivoOriginal: string | null; criadoEm: string; temTipoSemCompetencia: boolean; temCompetenciaDeclarada: boolean; origens: Set<string> }>()
  for (const linha of linhas) {
    const acc = porDocumento.get(linha.documentoFisicoId) ?? {
      nomeArquivoOriginal: linha.nomeArquivoOriginal,
      criadoEm: linha.criadoEm,
      temTipoSemCompetencia: false,
      temCompetenciaDeclarada: linha.competenciaId !== null,
      origens: new Set<string>()
    }
    acc.origens.add(linha.origemTipo)
    // Item com data-base provada pela Capa do documento não exige competência declarada.
    const comEvidenciaDePeriodo = (JSON.parse(linha.payloadItem) as { dataReferencia?: unknown }).dataReferencia != null
    // O mês da fatura Santander vem do vencimento impresso; só pergunta quando o documento não o traz legível.
    const resolvidoPeloVencimento = linha.origemTipo === 'lancamento-fatura-santander' && comVencimento.has(linha.documentoFisicoId)
    if (!comEvidenciaDePeriodo && !resolvidoPeloVencimento && (origemTipoSemDataDeReferencia(linha.origemTipo) || origemTipoExigeCompetenciaDeclarada(linha.origemTipo))) {
      acc.temTipoSemCompetencia = true
    }
    porDocumento.set(linha.documentoFisicoId, acc)
  }

  return [...porDocumento.entries()]
    .filter(([, v]) => v.temTipoSemCompetencia && !v.temCompetenciaDeclarada)
    .map(([documentoFisicoId, v]) => ({ documentoFisicoId, nomeArquivoOriginal: v.nomeArquivoOriginal, criadoEm: v.criadoEm, origens: [...v.origens] }))
    .sort((a, b) => b.criadoEm.localeCompare(a.criadoEm))
}

/**
 * Reavalia `entidade_definitiva.periodo_ano/periodo_mes` de todas as
 * entidades já promovidas a partir deste documento físico, para as
 * capacidades SEM competência interna (`ORIGENS_TIPO_SEM_DATA_DE_REFERENCIA`)
 * — chamada SEMPRE dentro da mesma transação de `declararCompetencia`
 * (nunca separadamente depois do commit). Nunca toca capacidades com
 * data-base real (XP, BTG Fundos) — essas já têm `periodo` resolvido pela
 * própria evidência, nunca sobrescrito por uma competência declarada. É um
 * `UPDATE` puro sobre linhas já existentes — nunca cria, nunca duplica,
 * nunca reprocessa o documento. Aceita tanto `Kysely<Database>` quanto o
 * `Transaction<Database>` recebido de dentro de `declararCompetencia`
 * (`Transaction` estende `Kysely` — mesma interface de query builder).
 */
export async function reavaliarPeriodoDocumento(db: Kysely<Database>, documentoFisicoId: string, periodo: Periodo): Promise<number> {
  const resultado = await db
    .updateTable('entidade_definitiva')
    .set({ periodo_ano: periodo.ano, periodo_mes: periodo.mes })
    .where('id', 'in', (eb) =>
      eb
        .selectFrom('entidade_definitiva as ed2')
        .innerJoin('item_proposto as ip', 'ip.id', 'ed2.item_proposto_id')
        .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
        .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
        .where('dp.excluido_em', 'is', null)
        .select('ed2.id')
        .where('dp.documento_fisico_id', '=', documentoFisicoId)
        .where('ip.tipo', 'in', [...ORIGENS_TIPO_COMPETENCIA_DECLARADA])
        .where(sql<boolean>`json_extract(ip.payload_json, '$.dataReferencia') is null`)
    )
    .executeTakeFirst()
  return Number(resultado.numUpdatedRows ?? 0)
}

/**
 * Competência declarada para UM item específico, já resolvida em `Periodo`
 * — usada na promoção (`confirmarItem`), sempre como fallback de
 * `resolverPeriodoEntidade` (nunca a fonte primária). Filtra explicitamente
 * `ip.tipo IN ORIGENS_TIPO_SEM_DATA_DE_REFERENCIA` (P1 da auditoria
 * pós-Fase-5): mesmo que `resolverPeriodoEntidade` um dia devolva `null`
 * para um tipo que normalmente tem data interna (ex.: XP com data
 * malformada), esta função NUNCA preenche esse tipo com uma competência
 * declarada — a elegibilidade é garantida aqui, no dado, nunca só pela
 * disciplina do chamador. `null` quando o item não é elegível OU nunca foi
 * declarada.
 */
export async function obterPeriodoDeclaradoDoRegistro(db: Kysely<Database>, itemPropostoId: number): Promise<Periodo | null> {
  const linha = await db
    .selectFrom('item_proposto as ip')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .innerJoin('competencia_declarada as cd', 'cd.documento_fisico_id', 'dp.documento_fisico_id')
    .select(['cd.ano', 'cd.mes'])
    .where('ip.id', '=', itemPropostoId)
    .where('ip.tipo', 'in', [...ORIGENS_TIPO_COMPETENCIA_DECLARADA])
    .where(sql<boolean>`json_extract(ip.payload_json, '$.dataReferencia') is null`)
    .executeTakeFirst()
  return linha ? { ano: linha.ano, mes: linha.mes } : null
}
