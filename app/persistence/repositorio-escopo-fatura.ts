import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { exigirContinuidadeDocumental, grupoDocumental, escoposConferidos } from './continuidade-documental.js'
import { consultarGrupoFatura, invalidarDecisoesDesatualizadasFatura, listarGruposFatura } from './repositorio-decisao-fatura.js'
import {
  VERSAO_CONTRATO_ESCOPO_FATURA,
  avaliarGrupoFaturas,
  escolherVigenteAutomaticoDeVersoes,
  type EscopoFaturaPersistivel,
  type EstadoEscopoFatura,
  type InstituicaoFatura,
  type MotivoEscopoFatura
} from '../domain/escopo-fatura.js'

/**
 * Persistência do escopo e da vigência das faturas C6 e Itaú.
 * Só REGISTRA e AVALIA: nenhuma consulta financeira lê estas tabelas, nenhuma transação é criada ou alterada, nenhum mês é
 * atribuído a compra alguma e nenhum documento é escolhido como "vigente". Roda DENTRO da transação que persiste o documento
 * (`persistirCapacidade(..., aoPersistir)`) ou do backfill; recebe só identificadores opacos (HMAC).
 *
 * A avaliação é função do CONJUNTO de documentos do grupo (instituição + identidade + referência declarada): não depende da
 * ordem de importação, do nome do arquivo, da data de emissão nem do hash dos bytes. É idempotente: sem mudança de estado não
 * escreve nada; cada mudança gera uma linha de histórico append-only.
 */

export interface ResultadoRegistroEscopoFatura {
  documentoFisicoId: string
  /** `false` quando o documento já tinha escopo (reapresentação idempotente; nada é sobrescrito). */
  registrado: boolean
}

export async function registrarEscopoFatura(db: Kysely<Database>, documentoFisicoId: string, escopo: EscopoFaturaPersistivel): Promise<ResultadoRegistroEscopoFatura> {
  const existente = await db.selectFrom('fatura_escopo').select('documento_fisico_id').where('documento_fisico_id', '=', documentoFisicoId).executeTakeFirst()
  if (existente) return { documentoFisicoId, registrado: false }
  await exigirContinuidadeDocumental(db, 'fatura', escopo.identidadeId, escopo.instituicao)
  const agora = new Date().toISOString()
  await db
    .insertInto('fatura_escopo')
    .values({
      documento_fisico_id: documentoFisicoId,
      instituicao: escopo.instituicao,
      contrato_versao: VERSAO_CONTRATO_ESCOPO_FATURA,
      estado: escopo.estado,
      motivo_estado: escopo.motivo,
      identidade_evidencia: escopo.identidadeEvidencia,
      identidade_id: escopo.identidadeId,
      cartoes_json: JSON.stringify(escopo.cartoesIds),
      portadores_json: JSON.stringify(escopo.portadoresIds),
      periodo_evidencia: escopo.periodoEvidencia,
      periodo_tipo: escopo.periodoTipo,
      periodo_referencia: escopo.periodoReferencia,
      periodo_parcial: escopo.periodoParcial,
      emissao_declarada: escopo.emissaoDeclarada,
      itens_quantidade: escopo.itensQuantidade,
      itens_total_centavos: escopo.itensTotalCentavos,
      itens_digests_json: escopo.itensDigests === null ? null : JSON.stringify(escopo.itensDigests),
      evidencia_json: null,
      secoes_nao_extraidas_json: JSON.stringify(escopo.secoesNaoExtraidas),
      versao: 1,
      criado_em: agora,
      atualizado_em: agora
    })
    .execute()
  await db
    .insertInto('fatura_escopo_historico')
    .values({ documento_fisico_id: documentoFisicoId, estado_anterior: null, estado_novo: escopo.estado, motivo: escopo.motivo, evidencia_json: null, alterado_em: agora })
    .execute()
  return { documentoFisicoId, registrado: true }
}

/**
 * Reavalia UM grupo (instituição + identidade + referência). Só considera documentos avaliáveis (nunca `indeterminado` nem
 * `bloqueado`). Devolve quantos documentos mudaram de estado/evidência.
 */
export async function avaliarGrupoFatura(db: Kysely<Database>, instituicao: InstituicaoFatura, identidadeId: string, periodoReferencia: string): Promise<number> {
  const membros = await db
    .selectFrom('fatura_escopo')
    .select(['documento_fisico_id', 'estado', 'motivo_estado', 'evidencia_json', 'itens_digests_json', 'portadores_json'])
    .where('instituicao', '=', instituicao)
    .where('identidade_id', 'in', await grupoDocumental(db, 'fatura', identidadeId))
    .where('periodo_referencia', '=', periodoReferencia)
    // Membro = documento com identidade, referência e conteúdo comprovados, em QUALQUER estado avaliado (inclusive `indeterminado`
    // por colisão de identidade): a decisão do grupo é função do conjunto inteiro e nunca fica presa ao estado anterior.
    .where('itens_digests_json', 'is not', null)
    .where('estado', '!=', 'bloqueado')
    .execute()
  if (membros.length === 0) return 0
  // Documento novo no grupo (conjunto diferente do da escolha humana ativa) invalida a escolha na MESMA transação — nunca a reaplica.
  if (instituicao === 'itau') await invalidarDecisoesDesatualizadasFatura(db, { instituicao: 'itau', identidadeId, periodoReferencia })
  const conferidos = await escoposConferidos(db, 'fatura')
  const avaliacao = avaliarGrupoFaturas(membros.map((m) => ({ documentoFisicoId: m.documento_fisico_id, itensDigests: conferidos.get(m.documento_fisico_id)?.itensDigests ?? JSON.parse(m.itens_digests_json ?? '[]') as string[], portadoresIds: conferidos.get(m.documento_fisico_id)?.portadoresIds ?? JSON.parse(m.portadores_json) as string[] })))
  const agora = new Date().toISOString()
  let alterados = 0
  for (const m of membros) {
    const r = avaliacao.get(m.documento_fisico_id)!
    const evidencia = r.relacoes.length === 0 ? null : JSON.stringify({ relacoes: r.relacoes })
    if (m.estado === r.estado && m.motivo_estado === r.motivo && m.evidencia_json === evidencia) continue
    await db
      .updateTable('fatura_escopo')
      .set((eb) => ({ estado: r.estado, motivo_estado: r.motivo, evidencia_json: evidencia, versao: eb('versao', '+', 1), atualizado_em: agora }))
      .where('documento_fisico_id', '=', m.documento_fisico_id)
      .execute()
    await db
      .insertInto('fatura_escopo_historico')
      .values({ documento_fisico_id: m.documento_fisico_id, estado_anterior: m.estado, estado_novo: r.estado, motivo: r.motivo, evidencia_json: evidencia, alterado_em: agora })
      .execute()
    alterados++
  }
  return alterados
}

/** Registra o escopo e, se ele é avaliável (identidade e referência comprovadas), reavalia o grupo — tudo na transação recebida. */
export async function registrarEAvaliarEscopoFatura(db: Kysely<Database>, documentoFisicoId: string, escopo: EscopoFaturaPersistivel): Promise<ResultadoRegistroEscopoFatura> {
  const r = await registrarEscopoFatura(db, documentoFisicoId, escopo)
  if (escopo.estado === 'registrado' && escopo.identidadeId !== null && escopo.periodoReferencia !== null) {
    await avaliarGrupoFatura(db, escopo.instituicao, escopo.identidadeId, escopo.periodoReferencia)
  }
  return r
}

export interface EscopoFaturaListado {
  documentoFisicoId: string
  instituicao: InstituicaoFatura
  estado: EstadoEscopoFatura
  motivo: MotivoEscopoFatura | null
  identidadeEvidencia: string
  periodoEvidencia: string
  periodoReferencia: string | null
  periodoParcial: string | null
  itensQuantidade: number
  itensTotalCentavos: number
  contratoVersao: number
  /**
   * Achado de auditori: `null` quando `contratoVersao < VERSAO_CONTRATO_ESCOPO_FATURA` — este
   * documento tem escopo registrado ANTES da evidência existir; `[]` pela migration é só o DEFAULT da
   * coluna, nunca uma confirmação de "sem seções ocultas". Array real (mesmo vazio) só quando o contrato já
   * garante que a extração calculou este campo de verdade.
   */
  secoesNaoExtraidas: readonly ('internacional' | 'produtosServicos')[] | null
}

export async function listarEscoposFatura(db: Kysely<Database>): Promise<EscopoFaturaListado[]> {
  const linhas = await db.selectFrom('fatura_escopo').selectAll().orderBy('instituicao').orderBy('periodo_referencia').orderBy('documento_fisico_id').execute()
  return linhas.map((l) => ({
    documentoFisicoId: l.documento_fisico_id,
    instituicao: l.instituicao as InstituicaoFatura,
    estado: l.estado as EstadoEscopoFatura,
    motivo: l.motivo_estado as MotivoEscopoFatura | null,
    identidadeEvidencia: l.identidade_evidencia,
    periodoEvidencia: l.periodo_evidencia,
    periodoReferencia: l.periodo_referencia,
    periodoParcial: l.periodo_parcial,
    itensQuantidade: l.itens_quantidade,
    itensTotalCentavos: l.itens_total_centavos,
    contratoVersao: l.contrato_versao,
    secoesNaoExtraidas: l.contrato_versao < VERSAO_CONTRATO_ESCOPO_FATURA ? null : (JSON.parse(l.secoes_nao_extraidas_json) as ('internacional' | 'produtosServicos')[])
  }))
}

export const FORMATO_POR_INSTITUICAO_FATURA: Readonly<Record<InstituicaoFatura, string>> = { c6: 'c6-fatura', itau: 'itau-fatura' }

export interface DocumentoItauOcrConfirmado {
  documentoFisicoId: string
  /** Vencimento ISO (`AAAA-MM-DD`) persistido na leitura assistida; `null` quando o documento não o trouxe — nunca inventado. */
  vencimento: string | null
  linhasPromovidas: number
}

/**
 * Faturas Itaú lidas por OCR assistido que têm PELO MENOS UMA linha confirmada pelo usuário e já promovida a fato definitivo
 * (`ocr_promocao`). A confirmação humana da linha é a prova do fato; o documento NÃO tem `fatura_escopo` (o escopo é textual) e
 * por isso NÃO é "sem escopo": participa da vigência por esta regra própria. Documento aguardando revisão ou com todas as linhas
 * rejeitadas não tem promoção, logo não aparece aqui (e também não tem nenhum fato definitivo). Limite declarado: reemissões OCR
 * equivalentes NÃO são detectadas (não existe identidade segura para fatura lida por OCR).
 */
export async function listarDocumentosItauOcrConfirmados(db: Kysely<Database>): Promise<DocumentoItauOcrConfirmado[]> {
  const linhas = await db
    .selectFrom('ocr_promocao as op')
    .innerJoin('ocr_linha as ol', 'ol.id', 'op.linha_id')
    .innerJoin('ocr_documento as od', 'od.documento_fisico_id', 'ol.documento_fisico_id')
    .leftJoin('fatura_escopo as fe', 'fe.documento_fisico_id', 'ol.documento_fisico_id')
    .select(['ol.documento_fisico_id as documentoFisicoId', 'od.vencimento as vencimento'])
    .select((eb) => eb.fn.countAll().as('n'))
    .where('fe.documento_fisico_id', 'is', null)
    .groupBy(['ol.documento_fisico_id', 'od.vencimento'])
    .orderBy('ol.documento_fisico_id')
    .execute()
  return linhas.map((l) => ({ documentoFisicoId: l.documentoFisicoId, vencimento: l.vencimento, linhasPromovidas: Number(l.n) }))
}

/**
 * Auditoria SOMENTE LEITURA: faturas já importadas sem escopo (importadas antes desta tabela ou sem a chave da instalação).
 * Fatura Itaú lida por OCR com linha confirmada e promovida NÃO é "sem escopo": vigora pela confirmação humana (ver
 * `listarDocumentosItauOcrConfirmados`).
 */
export async function listarDocumentosFaturaSemEscopo(db: Kysely<Database>): Promise<{ documentoFisicoId: string; instituicao: InstituicaoFatura }[]> {
  const ocrConfirmados = (await listarDocumentosItauOcrConfirmados(db)).map((d) => d.documentoFisicoId)
  let consulta = db
    .selectFrom('documento_processamento as dp')
    .where('dp.excluido_em', 'is', null)
    .leftJoin('fatura_escopo as fe', 'fe.documento_fisico_id', 'dp.documento_fisico_id')
    .select(['dp.documento_fisico_id as documentoFisicoId', 'dp.formato as formato'])
    .where('dp.formato', 'in', ['c6-fatura', 'itau-fatura'])
    .where('fe.documento_fisico_id', 'is', null)
  if (ocrConfirmados.length > 0) consulta = consulta.where('dp.documento_fisico_id', 'not in', ocrConfirmados)
  const linhas = await consulta
    .distinct()
    .orderBy('dp.documento_fisico_id')
    .execute()
  return linhas.map((l) => ({ documentoFisicoId: l.documentoFisicoId, instituicao: l.formato === 'itau-fatura' ? 'itau' : 'c6' }))
}

/** Decisões MANUAIS do usuário (`classificacao_financeira.origem = 'manual'`) por documento de fatura. Só leitura. */
export async function contarDecisoesManuaisPorDocumentoFatura(db: Kysely<Database>): Promise<Map<string, number>> {
  const linhas = await db
    .selectFrom('classificacao_financeira as cf')
    .innerJoin('entidade_definitiva as ed', 'ed.id', 'cf.entidade_definitiva_id')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select('dp.documento_fisico_id as documentoFisicoId')
    .select((eb) => eb.fn.countAll().as('n'))
    .where('dp.formato', 'in', ['c6-fatura', 'itau-fatura'])
    .where('cf.origem', '=', 'manual')
    .groupBy('dp.documento_fisico_id')
    .execute()
  return new Map(linhas.map((l) => [l.documentoFisicoId, Number(l.n)]))
}

export interface ProntidaoInstituicaoFatura {
  instituicao: InstituicaoFatura
  /** Faturas importadas (com ou sem escopo). */
  documentos: number
  /** Importadas sem escopo (legado ou sem a chave): sem identidade nem referência. */
  semEscopo: number
  /** Escopo `bloqueado`: evidência ambígua ou contraditória. */
  bloqueados: number
  /** Escopo `indeterminado`: o documento não prova identidade ou referência (C6: período só parcial, sem ano). */
  periodoOuIdentidadeIndeterminados: number
  /** Em `conflito`: conteúdos divergentes na mesma identidade e referência. Exigem decisão humana. */
  emConflito: number
  /** `equivalente` e `conteudo-distinto`: dois ou mais documentos da mesma fatura SEM escolha humana aplicável (nenhum vencedor existe). */
  semVigenteResolvida: number
  /** Grupos Itaú com uma escolha humana ATIVA cobrindo exatamente o conjunto atual (as correções dos não escolhidos foram reconhecidas). */
  gruposComEscolhaAplicavel: number
  /** `unico`: o único documento da sua identidade e referência. */
  unicos: number
  /**
   * Decisões manuais do usuário em documentos que um futuro filtro poderia deixar de fora: qualquer documento que não seja
   * `unico` (sem escopo, bloqueado, indeterminado, em conflito, equivalente ou de conteúdo distinto). Só contagem: nada é
   * movido, copiado ou apagado.
   */
  decisoesManuaisEmRisco: number
}

export interface ProntidaoFiltroFaturas {
  /** Sempre `false` enquanto houver qualquer documento que não seja `unico`; hoje nenhum filtro de faturas existe nem é ativado. */
  pronto: boolean
  instituicoes: ProntidaoInstituicaoFatura[]
}

/**
 * Leitura de PRONTIDÃO para um futuro filtro de faturas (que não existe): quantos documentos estão sem escopo, bloqueados,
 * indeterminados, em conflito ou sem vigente escolhido, e quantas decisões manuais ficariam em risco. Somente leitura.
 */
export async function avaliarProntidaoFiltroFaturas(db: Kysely<Database>): Promise<ProntidaoFiltroFaturas> {
  const escopos = await listarEscoposFatura(db)
  const semEscopo = await listarDocumentosFaturaSemEscopo(db)
  const decisoes = await contarDecisoesManuaisPorDocumentoFatura(db)
  const importadas = await db
    .selectFrom('documento_processamento')
    .select(['documento_fisico_id as id', 'formato'])
    .where('formato', 'in', ['c6-fatura', 'itau-fatura'])
    .where('excluido_em', 'is', null)
    .distinct()
    .execute()
  // Grupos Itaú resolvidos por escolha humana aplicável: seus documentos deixam de contar como "sem escolha" e suas correções manuais
  // (as do escolhido continuam valendo; as dos demais foram reconhecidas) deixam de ser risco. Nada é filtrado por causa disso.
  const resolvidos = new Set<string>()
  let gruposComEscolhaAplicavel = 0
  for (const ref of await listarGruposFatura(db)) {
    const g = await consultarGrupoFatura(db, ref)
    if (g.decisoes.some((d) => d.aplicavel)) {
      gruposComEscolhaAplicavel++
      for (const d of g.documentos) resolvidos.add(d.documentoFisicoId)
    } else if (escolherVigenteAutomaticoDeVersoes(g.documentos) !== null) {
      // Versões idênticas ou contidas: vigente automático (ver `avaliarVigenciaItau`); as correções manuais ficam todas na versão vigente, então nada fica em risco.
      for (const d of g.documentos) resolvidos.add(d.documentoFisicoId)
    }
  }
  const instituicoes: ProntidaoInstituicaoFatura[] = (['c6', 'itau'] as const).map((instituicao) => {
    const doEscopo = escopos.filter((e) => e.instituicao === instituicao)
    const contar = (...estados: EstadoEscopoFatura[]) => doEscopo.filter((e) => estados.includes(e.estado)).length
    const idsSemEscopo = semEscopo.filter((d) => d.instituicao === instituicao).map((d) => d.documentoFisicoId)
    const idsNaoUnicos = [...doEscopo.filter((e) => e.estado !== 'unico' && !resolvidos.has(e.documentoFisicoId)).map((e) => e.documentoFisicoId), ...idsSemEscopo]
    return {
      instituicao,
      documentos: new Set(importadas.filter((d) => d.formato === FORMATO_POR_INSTITUICAO_FATURA[instituicao]).map((d) => d.id)).size,
      semEscopo: idsSemEscopo.length,
      bloqueados: contar('bloqueado'),
      periodoOuIdentidadeIndeterminados: contar('indeterminado'),
      emConflito: doEscopo.filter((e) => e.estado === 'conflito' && !resolvidos.has(e.documentoFisicoId)).length,
      semVigenteResolvida: doEscopo.filter((e) => (e.estado === 'equivalente' || e.estado === 'conteudo-distinto') && !resolvidos.has(e.documentoFisicoId)).length,
      gruposComEscolhaAplicavel: instituicao === 'itau' ? gruposComEscolhaAplicavel : 0,
      unicos: contar('unico'),
      decisoesManuaisEmRisco: idsNaoUnicos.reduce((soma, id) => soma + (decisoes.get(id) ?? 0), 0)
    }
  })
  const pronto = instituicoes.every(
    (i) => i.semEscopo === 0 && i.bloqueados === 0 && i.periodoOuIdentidadeIndeterminados === 0 && i.emConflito === 0 && i.semVigenteResolvida === 0 && i.decisoesManuaisEmRisco === 0
  )
  return { pronto, instituicoes }
}

/**
 * Prontidão do filtro de vigência ITAÚ isolada do C6 (`avaliarProntidaoFiltroFaturas` mistura as duas
 * instituições e o C6 nunca fica pronto, por desenho — não deve travar a ativação do filtro Itaú).
 * Só leitura; falha do chamador (`filtro-vigencia-itau.ts`) já trata exceção como guarda `indeterminada`.
 */
export async function avaliarProntidaoFiltroItau(db: Kysely<Database>): Promise<{ pronto: boolean; detalhe: ProntidaoInstituicaoFatura }> {
  const p = await avaliarProntidaoFiltroFaturas(db)
  const itau = p.instituicoes.find((i) => i.instituicao === 'itau')!
  const pronto =
    itau.semEscopo === 0 &&
    itau.bloqueados === 0 &&
    itau.periodoOuIdentidadeIndeterminados === 0 &&
    itau.emConflito === 0 &&
    itau.semVigenteResolvida === 0 &&
    itau.decisoesManuaisEmRisco === 0
  return { pronto, detalhe: itau }
}
