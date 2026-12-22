import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { grupoDocumental, escoposConferidos } from './continuidade-documental.js'
import {
  decidirGrupoComEscolhaSantander,
  decidirGrupoVigenciaSantander,
  type DecisaoDocumentoNoGrupo,
  type DocumentoParaVigencia,
  type ResumoDiaVigencia
} from '../domain/vigencia-extrato-santander.js'

/**
 * Persistência da vigência dos extratos Santander. A decisão é do GRUPO
 * (conta + mês) e função do CONJUNTO de escopos gravados, não da ordem de chegada
 * (`decidirGrupoVigenciaSantander`). É chamada DENTRO da mesma transação que grava o escopo (importação
 * e backfill): se a decisão falhar, o escopo também não fica — nunca sobra estado que pareça vigente.
 *
 * NENHUMA consulta financeira lê estes estados (Home, Financeiro, Salário e `buscarLinhasPorTipo`
 * seguem sem filtro): um documento não vigente continua participando dos totais até o filtro existir.
 *
 * Nada é apagado; toda mudança de estado vai para o histórico append-only; no máximo um vigente por
 * conta+mês (índice único parcial). Reavaliar sem mudança de conjunto não escreve nada.
 */

export class VigenciaSantanderConflitoConcorrenteError extends Error {}
export class EscopoSantanderInexistenteError extends Error {}

export type EstadoEscopoSantander = 'registrado' | 'vigente' | 'substituido' | 'equivalente' | 'contido' | 'conflito'

export interface ResultadoVigenciaSantander {
  documentoFisicoId: string
  estado: EstadoEscopoSantander
  motivo: string | null
  /** `true` quando ESTE documento mudou de estado nesta avaliação. */
  alterado: boolean
  /** Documentos do grupo (inclusive este) que mudaram de estado nesta avaliação. */
  documentosAlterados: string[]
}

interface LinhaEscopoVigencia {
  documento_fisico_id: string
  conta_id: string
  competencia_ano: number
  competencia_mes: number
  estado: string
  motivo_estado: string | null
  relacionado_documento_id: string | null
  dias_saldos_json: string
  resumo_dias_json: string
  resumo_dias_disponivel: number
  versao: number
}

function paraDocumento(l: LinhaEscopoVigencia): DocumentoParaVigencia {
  return {
    documentoFisicoId: l.documento_fisico_id,
    diasTabelaSaldos: JSON.parse(l.dias_saldos_json) as string[],
    resumoDias: JSON.parse(l.resumo_dias_json) as ResumoDiaVigencia[],
    resumoDisponivel: true
  }
}

/** Estado que será GRAVADO: quem era vigente e deixa de ser vira `substituido` (ou `conflito`). */
function estadoAGravar(anterior: string, decisao: DecisaoDocumentoNoGrupo): EstadoEscopoSantander {
  if (anterior === 'vigente' && (decisao.estado === 'equivalente' || decisao.estado === 'contido')) return 'substituido'
  return decisao.estado
}

/** Sem churn: já `substituido` continua `substituido` quando a decisão ainda o coloca fora da vigência sem conflito. */
function jaEquivale(linha: LinhaEscopoVigencia, decisao: DecisaoDocumentoNoGrupo): boolean {
  if (linha.estado === 'substituido' && (decisao.estado === 'contido' || decisao.estado === 'equivalente')) return true
  return linha.estado === decisao.estado && linha.motivo_estado === decisao.motivo && linha.relacionado_documento_id === decisao.relacionadoId
}

async function mudarEstado(
  db: Kysely<Database>,
  linha: LinhaEscopoVigencia,
  novo: EstadoEscopoSantander,
  decisao: DecisaoDocumentoNoGrupo,
  agora: string
): Promise<void> {
  const evidencia = decisao.evidencia === null ? null : { ...decisao.evidencia, parceiros: decisao.parceirosEmConflito }
  const r = await db
    .updateTable('extrato_santander_escopo')
    .set({
      estado: novo,
      motivo_estado: decisao.motivo,
      relacionado_documento_id: decisao.relacionadoId,
      evidencia_json: evidencia === null ? null : JSON.stringify(evidencia),
      versao: linha.versao + 1,
      atualizado_em: agora
    })
    .where('documento_fisico_id', '=', linha.documento_fisico_id)
    .where('versao', '=', linha.versao)
    .executeTakeFirst()
  if (Number(r.numUpdatedRows) !== 1) {
    throw new VigenciaSantanderConflitoConcorrenteError(`escopo ${linha.documento_fisico_id} mudou durante a avaliação — abortando`)
  }
  await db
    .insertInto('extrato_santander_escopo_historico')
    .values({
      documento_fisico_id: linha.documento_fisico_id,
      estado_anterior: linha.estado,
      estado_novo: novo,
      motivo: decisao.motivo,
      relacionado_documento_id: decisao.relacionadoId,
      alterado_em: agora
    })
    .execute()
}

/** Muda o estado de uma decisão humana com versão otimista e histórico append-only (nada é apagado). */
export async function mudarEstadoDecisaoVigenciaSantander(
  db: Kysely<Database>,
  decisaoId: number,
  versaoEsperada: number,
  de: string,
  para: 'revogada' | 'invalidada' | 'substituida',
  motivo: string,
  agora: string
): Promise<void> {
  const r = await db
    .updateTable('vigencia_santander_decisao')
    .set({ estado: para, motivo_estado: motivo, versao: versaoEsperada + 1, atualizado_em: agora })
    .where('id', '=', decisaoId)
    .where('versao', '=', versaoEsperada)
    .where('estado', '=', de)
    .executeTakeFirst()
  if (Number(r.numUpdatedRows) !== 1) throw new VigenciaSantanderConflitoConcorrenteError(`decisão ${decisaoId} mudou durante a operação — abortando`)
  await db.insertInto('vigencia_santander_decisao_historico').values({ decisao_id: decisaoId, estado_anterior: de, estado_novo: para, motivo, alterado_em: agora }).execute()
}

/**
 * Reavalia o grupo (conta+mês) INTEIRO e persiste só o que mudou. Precisa rodar DENTRO de uma transação
 * (`trx`): quem a chama é responsável por atomizá-la com a gravação do escopo. Documentos sem resumo por
 * dia (gravados antes dele existir) não participam e permanecem `registrado`.
 */
/**
 * Decisões MANUAIS do usuário (classificação corrigida à mão: `classificacao_financeira.origem = 'manual'`)
 * ligadas às transações de cada documento Santander. Só leitura. Classificação por regra não é decisão do
 * usuário (pode ser refeita); a manual nunca é sobrescrita por regra.
 */
export async function contarDecisoesManuaisPorDocumentoSantander(db: Kysely<Database>): Promise<Map<string, number>> {
  const linhas = await db
    .selectFrom('classificacao_financeira as cf')
    .innerJoin('entidade_definitiva as ed', 'ed.id', 'cf.entidade_definitiva_id')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select('dp.documento_fisico_id as documentoFisicoId')
    .select((eb) => eb.fn.countAll().as('n'))
    .where('dp.formato', '=', 'santander')
    .where('cf.origem', '=', 'manual')
    .groupBy('dp.documento_fisico_id')
    .execute()
  return new Map(linhas.map((l) => [l.documentoFisicoId, Number(l.n)]))
}

export interface DecisaoForaDaVigenciaSantander {
  documentoFisicoId: string
  estado: string
  decisoesManuais: number
}

/**
 * Decisões do usuário que estão em documento que NÃO é o vigente (equivalente, contido, substituído, em
 * conflito ou ainda não avaliado). Nada é apagado nem movido; com o filtro ligado essas decisões deixariam de
 * valer nos totais — por isso são EXPLICITADAS e barram a ativação do filtro até serem resolvidas.
 */
export async function listarDecisoesForaDaVigenciaSantander(db: Kysely<Database>): Promise<DecisaoForaDaVigenciaSantander[]> {
  const decisoes = await contarDecisoesManuaisPorDocumentoSantander(db)
  if (decisoes.size === 0) return []
  const linhas = await db.selectFrom('extrato_santander_escopo').select(['documento_fisico_id', 'estado']).where('estado', '!=', 'vigente').execute()
  return linhas
    .map((l) => ({ documentoFisicoId: l.documento_fisico_id, estado: l.estado, decisoesManuais: decisoes.get(l.documento_fisico_id) ?? 0 }))
    .filter((l) => l.decisoesManuais > 0)
    .sort((a, b) => a.documentoFisicoId.localeCompare(b.documentoFisicoId))
}

/**
 * Versão PROVISÓRIA de cada grupo (conta+mês) em conflito. Só leitura — nada é gravado e a pendência continua "Precisa de você".
 * Critério função apenas do CONTEÚDO e das decisões da pessoa (nunca da ordem de importação, do estado anterior ou do id do arquivo): maior cobertura da tabela de
 * saldos; mais correções manuais; mais lançamentos; impressão do conteúdo (dias e resumo). O id só desempata conteúdos idênticos, onde os valores são os mesmos.
 * Grupo com documento não avaliado não tem provisória.
 */
export async function listarProvisoriosSantander(db: Kysely<Database>): Promise<Array<{ documentoFisicoId: string; ano: number; mes: number }>> {
  const linhas = (await db.selectFrom('extrato_santander_escopo').selectAll().execute()) as LinhaEscopoVigencia[]
  if (!linhas.some((l) => l.estado === 'conflito')) return []
  const conferidos = await escoposConferidos(db, 'santander')
  const manuais = await contarDecisoesManuaisPorDocumentoSantander(db)
  const canonicas = new Map<string, string>()
  for (const l of linhas) if (!canonicas.has(l.conta_id)) canonicas.set(l.conta_id, (await grupoDocumental(db, 'santander', l.conta_id)).sort()[0]!)
  const grupos = new Map<string, LinhaEscopoVigencia[]>()
  for (const l of linhas) {
    const chave = `${canonicas.get(l.conta_id)}|${l.competencia_ano}|${l.competencia_mes}`
    grupos.set(chave, [...(grupos.get(chave) ?? []), l])
  }
  const resultado: Array<{ documentoFisicoId: string; ano: number; mes: number }> = []
  for (const grupo of grupos.values()) {
    if (!grupo.some((l) => l.estado === 'conflito') || grupo.some((l) => l.estado === 'registrado' || l.estado === 'vigente' || l.resumo_dias_disponivel !== 1)) continue
    const candidatos = grupo.map((l) => {
      const dias = [...(JSON.parse(l.dias_saldos_json) as string[])].sort()
      const resumo = [...(conferidos.get(l.documento_fisico_id)?.resumoDias ?? (JSON.parse(l.resumo_dias_json) as ResumoDiaVigencia[]))].sort((a, b) => a.data.localeCompare(b.data))
      return {
        linha: l,
        ultimoDia: dias[dias.length - 1] ?? '',
        manuais: manuais.get(l.documento_fisico_id) ?? 0,
        lancamentos: resumo.reduce((s, d) => s + d.quantidade, 0),
        conteudo: JSON.stringify([dias, resumo.map((d) => [d.data, d.quantidade, d.liquidoCentavos, d.digest])])
      }
    })
    candidatos.sort(
      (a, b) =>
        b.ultimoDia.localeCompare(a.ultimoDia) || b.manuais - a.manuais || b.lancamentos - a.lancamentos || a.conteudo.localeCompare(b.conteudo) || a.linha.documento_fisico_id.localeCompare(b.linha.documento_fisico_id)
    )
    const escolhido = candidatos[0]!.linha
    resultado.push({ documentoFisicoId: escolhido.documento_fisico_id, ano: escolhido.competencia_ano, mes: escolhido.competencia_mes })
  }
  return resultado
}

export async function avaliarGrupoVigenciaSantander(
  trx: Kysely<Database>,
  contaId: string,
  ano: number,
  mes: number
): Promise<string[]> {
  const linhas = (await trx
    .selectFrom('extrato_santander_escopo')
    .selectAll()
    .where('conta_id', 'in', await grupoDocumental(trx, 'santander', contaId))
    .where('competencia_ano', '=', ano)
    .where('competencia_mes', '=', mes)
    .execute()) as LinhaEscopoVigencia[]
  const avaliaveis = linhas.filter((l) => l.resumo_dias_disponivel === 1)
  const conferidos = await escoposConferidos(trx, 'santander')
  for (const l of avaliaveis) {
    const escopo = conferidos.get(l.documento_fisico_id)
    if (escopo) l.resumo_dias_json = JSON.stringify(escopo.resumoDias)
  }
  const vigenteAtual = avaliaveis.find((l) => l.estado === 'vigente')?.documento_fisico_id ?? null
  const decisoesManuais = await contarDecisoesManuaisPorDocumentoSantander(trx)
  const agora = new Date().toISOString()

  // Decisão humana: só se aplica ao conjunto EXATO de documentos em que foi tomada. Qualquer documento novo no
  // grupo (mesmo equivalente ou contido) invalida a aplicação automática — o registro e o histórico permanecem e o
  // grupo volta à regra até uma reavaliação EXPLÍCITA (nova decisão).
  const idsAtuais = linhas.map((l) => l.documento_fisico_id).sort()
  const ativas = await trx
    .selectFrom('vigencia_santander_decisao')
    .select(['id', 'tipo', 'documento_escolhido_id', 'conjunto_json', 'versao'])
    .where('conta_id', 'in', await grupoDocumental(trx, 'santander', contaId))
    .where('competencia_ano', '=', ano)
    .where('competencia_mes', '=', mes)
    .where('estado', '=', 'ativa')
    .execute()
  let escolhidoValido: string | null = null
  let vigenteMantido: string | null = null // reconhecimento válido: o usuário aceitou o vigente atual e as correções dos demais ficarem inativas
  for (const d of ativas) {
    const coberto = JSON.parse(d.conjunto_json) as string[]
    if (coberto.length === idsAtuais.length && coberto.every((id, i) => id === idsAtuais[i])) {
      if (d.tipo === 'escolher-documento' && d.documento_escolhido_id !== null && avaliaveis.length === linhas.length) escolhidoValido = d.documento_escolhido_id
      if (d.tipo === 'reconhecer-correcoes-inativas' && d.documento_escolhido_id !== null) vigenteMantido = d.documento_escolhido_id
    } else {
      await mudarEstadoDecisaoVigenciaSantander(trx, d.id, d.versao, 'ativa', 'invalidada', 'documento-novo-no-grupo', agora)
    }
  }
  const decisoes =
    escolhidoValido !== null && avaliaveis.some((l) => l.documento_fisico_id === escolhidoValido)
      ? decidirGrupoComEscolhaSantander(avaliaveis.map(paraDocumento), escolhidoValido)
      : vigenteMantido !== null
        ? // Sem trocar o vigente por causa de correções: o reconhecimento fixa o vigente que o usuário viu.
          decidirGrupoVigenciaSantander(avaliaveis.map(paraDocumento), vigenteMantido, new Map())
        : decidirGrupoVigenciaSantander(avaliaveis.map(paraDocumento), vigenteAtual, decisoesManuais)

  const mudancas = avaliaveis
    .map((linha) => ({ linha, decisao: decisoes.get(linha.documento_fisico_id)! }))
    .filter(({ linha, decisao }) => !jaEquivale(linha, decisao))
  // Quem deixa a vigência sai ANTES de o novo vigente entrar (índice único parcial).
  mudancas.sort((a, b) => Number(b.linha.estado === 'vigente') - Number(a.linha.estado === 'vigente') || Number(a.decisao.estado === 'vigente') - Number(b.decisao.estado === 'vigente'))
  for (const { linha, decisao } of mudancas) {
    await mudarEstado(trx, linha, estadoAGravar(linha.estado, decisao), decisao, agora)
  }
  return mudancas.map((m) => m.linha.documento_fisico_id)
}

/** Avalia o grupo do documento DENTRO da transação corrente (importação/backfill). */
export async function avaliarVigenciaSantanderEmTransacao(trx: Kysely<Database>, documentoFisicoId: string): Promise<ResultadoVigenciaSantander> {
  const doc = (await trx.selectFrom('extrato_santander_escopo').selectAll().where('documento_fisico_id', '=', documentoFisicoId).executeTakeFirst()) as
    | LinhaEscopoVigencia
    | undefined
  if (!doc) throw new EscopoSantanderInexistenteError(`sem escopo Santander para ${documentoFisicoId}`)
  const alterados = await avaliarGrupoVigenciaSantander(trx, doc.conta_id, doc.competencia_ano, doc.competencia_mes)
  const depois = await trx.selectFrom('extrato_santander_escopo').select(['estado', 'motivo_estado']).where('documento_fisico_id', '=', documentoFisicoId).executeTakeFirstOrThrow()
  return {
    documentoFisicoId,
    estado: depois.estado as EstadoEscopoSantander,
    motivo: depois.motivo_estado,
    alterado: alterados.includes(documentoFisicoId),
    documentosAlterados: alterados
  }
}

/** Avaliação isolada (sob demanda): abre a própria transação. Idempotente. */
export async function avaliarVigenciaSantander(db: Kysely<Database>, documentoFisicoId: string): Promise<ResultadoVigenciaSantander> {
  return db.transaction().execute((trx) => avaliarVigenciaSantanderEmTransacao(trx, documentoFisicoId))
}

export interface ResumoVigenciaSantander {
  registrado: number
  vigente: number
  substituido: number
  equivalente: number
  contido: number
  conflito: number
}

/** Contagem por estado — insumo da pré-condição de qualquer filtro futuro (nenhum `registrado` nem `conflito`). */
export async function resumirVigenciaSantander(db: Kysely<Database>): Promise<ResumoVigenciaSantander> {
  const resumo: ResumoVigenciaSantander = { registrado: 0, vigente: 0, substituido: 0, equivalente: 0, contido: 0, conflito: 0 }
  const linhas = await db.selectFrom('extrato_santander_escopo').select(['estado']).select((eb) => eb.fn.countAll().as('n')).groupBy('estado').execute()
  for (const l of linhas) resumo[l.estado as EstadoEscopoSantander] = Number(l.n)
  return resumo
}

export interface CorrecaoNaoReconhecidaSantander {
  documentoFisicoId: string
  estado: string
  decisoesManuais: number
  reconhecidas: number
  naoReconhecidas: number
}

/**
 * Correções manuais em documento NÃO vigente que o usuário AINDA não reconheceu como inativas. Um reconhecimento
 * só vale enquanto a decisão que o contém estiver ativa e cobrir o conjunto EXATO atual do grupo, e só até a
 * quantidade que o usuário viu (correção nova depois volta a contar). Só leitura: nada é apagado nem movido.
 */
export async function listarCorrecoesNaoReconhecidasSantander(db: Kysely<Database>): Promise<CorrecaoNaoReconhecidaSantander[]> {
  const manuais = await contarDecisoesManuaisPorDocumentoSantander(db)
  if (manuais.size === 0) return []
  const linhas = await db
    .selectFrom('extrato_santander_escopo')
    .select(['documento_fisico_id', 'estado', 'conta_id', 'competencia_ano', 'competencia_mes'])
    .execute()
  const canonicas = new Map<string, string>()
  for (const l of linhas) canonicas.set(l.conta_id, (await grupoDocumental(db, 'santander', l.conta_id)).sort()[0]!)
  const chaveGrupo = (l: { conta_id: string; competencia_ano: number; competencia_mes: number }) => `${canonicas.get(l.conta_id) ?? l.conta_id}|${l.competencia_ano}|${l.competencia_mes}`
  const conjuntos = new Map<string, string[]>()
  for (const l of linhas) conjuntos.set(chaveGrupo(l), [...(conjuntos.get(chaveGrupo(l)) ?? []), l.documento_fisico_id])
  const ativas = await db
    .selectFrom('vigencia_santander_decisao')
    .select(['conta_id', 'competencia_ano', 'competencia_mes', 'conjunto_json', 'correcoes_reconhecidas_json'])
    .where('estado', '=', 'ativa')
    .execute()
  const reconhecidoPorDoc = new Map<string, number>()
  for (const d of ativas) {
    const atual = [...(conjuntos.get(chaveGrupo(d)) ?? [])].sort()
    const coberto = JSON.parse(d.conjunto_json) as string[]
    if (coberto.length !== atual.length || coberto.some((id, i) => id !== atual[i])) continue // conjunto mudou: não vale
    for (const [doc, n] of Object.entries(JSON.parse(d.correcoes_reconhecidas_json) as Record<string, number>)) {
      reconhecidoPorDoc.set(doc, Math.max(reconhecidoPorDoc.get(doc) ?? 0, n))
    }
  }
  return linhas
    .filter((l) => l.estado !== 'vigente' && (manuais.get(l.documento_fisico_id) ?? 0) > 0)
    .map((l) => {
      const total = manuais.get(l.documento_fisico_id) ?? 0
      const reconhecidas = Math.min(total, reconhecidoPorDoc.get(l.documento_fisico_id) ?? 0)
      return { documentoFisicoId: l.documento_fisico_id, estado: l.estado, decisoesManuais: total, reconhecidas, naoReconhecidas: total - reconhecidas }
    })
    .filter((c) => c.naoReconhecidas > 0)
    .sort((a, b) => a.documentoFisicoId.localeCompare(b.documentoFisicoId))
}
