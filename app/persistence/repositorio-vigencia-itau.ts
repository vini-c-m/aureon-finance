import type { Kysely } from 'kysely'
import { chaveGrupoVersoes, decisoesVersaoAtivas, escolhidoDoGrupo, type GrupoVersoes } from './repositorio-versoes-documento.js'
import type { Database } from './schema.js'
import { grupoDocumental } from './continuidade-documental.js'
import type { LancamentoPropostoFaturaItau } from '../domain/lancamento-proposto-fatura-itau.js'
import type { EstadoEscopoFatura } from '../domain/escopo-fatura.js'
import { determinarPeriodo, type Periodo } from '../domain/periodo.js'
import { escolherVigenteAutomaticoDeVersoes } from '../domain/escopo-fatura.js'
import { contarDecisoesManuaisPorDocumentoFatura, listarDocumentosFaturaSemEscopo, listarDocumentosItauOcrConfirmados } from './repositorio-escopo-fatura.js'
import { avaliarCorrespondenciasOcr, type ParaCorrespondencia } from './repositorio-correspondencia-fatura-ocr.js'

/**
 * Vigência das faturas Itaú para LEITURA, AVISO e ESCRITA (
 * "filtro de vigência Itaú"). Única função que decide "quais documentos Itaú são vigentes" — nunca calculada
 * de dois jeitos diferentes por dois chamadores. RECALCULA do zero a cada chamada (nunca cache): aceita
 * qualquer `Kysely<Database>`, inclusive uma transação (`trx`) já aberta por um caminho de escrita, porque a
 * checagem de vigência de uma correção individual precisa rodar DENTRO da mesma transação da escrita
 * (`repositorio-classificacao.ts`), sem uma janela entre checar e gravar.
 *
 * Diferente do Santander (grupo = conta+mês, escopo tem o estado "vigente"), aqui o grupo é identidade do
 * cartão + vencimento declarado e NENHUM estado de `fatura_escopo` significa "vigente" — um documento
 * `unico` é vigente por não ter concorrente; um `equivalente`/`conteudo-distinto`/`conflito` só é vigente
 * via decisão humana ATIVA cujo conjunto ainda bate com os membros atuais do grupo (reconferido aqui, nunca
 * confiando cegamente em `estado = 'ativa'`).
 *
 * Fatura Itaú lida por OCR assistido NÃO tem escopo textual: vigora pela CONFIRMAÇÃO HUMANA das linhas (documento com pelo menos
 * uma linha confirmada e promovida, `listarDocumentosItauOcrConfirmados`). A confirmação é a prova do fato; NÃO é identidade de
 * fatura — reemissões OCR equivalentes não são detectadas e podem somar duas vezes (limite declarado, ver `documentosOcrConfirmados`).
 * OCR aguardando revisão ou com linhas só rejeitadas não tem fato definitivo e portanto não participa.
 *
 * CORREÇÃO P0 (seção 12): a mesma fatura lida como PDF textual e por OCR NÃO soma duas vezes. Cada fatura
 * OCR confirmada é comparada, pelo CONTEÚDO (vencimento + linhas confirmadas + total impresso), com as faturas textuais já vigentes do
 * mesmo vencimento e com as demais leituras OCR (`avaliarCorrespondenciasOcr`): equivalência provada tira o OCR da contagem;
 * correspondência sem prova mantém AMBOS contados e vira pendência de decisão humana; decisão humana válida para o conteúdo atual do
 * par prevalece. Tudo recalculado a cada chamada — independente da ordem de importação.
 */

export type MotivoGrupoItauExcluido =
  | 'identidade-indeterminada'
  | 'nao-escolhido'
  | 'sem-escolha-aplicavel'
  | 'sem-escopo'
  | 'bloqueado'

export interface DetalheGrupoItau {
  identidadeId: string
  periodoReferencia: string
  estado: 'seguro' | 'excluido'
  motivo?: MotivoGrupoItauExcluido
  documentoVigenteId?: string
  /** Vigente escolhido pela máquina porque TODAS as versões do grupo são idênticas (mesma identidade, período e multiconjunto de lançamentos). Nenhuma decisão humana existe. */
  vigenciaAutomatica?: true
}

export interface VigenciaItauResultado {
  documentosVigentes: Set<string>
  porGrupo: DetalheGrupoItau[]
  /**
   * Documentos Itaú sem `identidade_id`/`periodo_referencia` (sem escopo/legado), `indeterminado` ou
   * `bloqueado` — nunca correlacionáveis a um grupo. Um documento SEM escopo não tem nenhuma chave (ao
   * contrário do Santander, onde um extrato sem escopo ainda tem conta+mês conhecidos): é IMPOSSÍVEL saber
   * se ele é uma reemissão com bytes diferentes de um grupo hoje considerado seguro. "Foi excluído da
   * consulta" não prova "o grupo vigente não o duplica".
   */
  documentosNaoAtribuiveis: number
  /** `false` enquanto existir qualquer documento não atribuível — mesmo com todo grupo conhecido `seguro`. */
  coberturaGlobalConfirmada: boolean
  /**
   * Competência (mês) do documento VIGENTE de cada grupo, pelo VENCIMENTO declarado (
   * "competência Itaú por vencimento", item 1/4) — SUBCONJUNTO de
   * `documentosVigentes`, nunca uma segunda fonte que possa divergir. Só populado quando o documento vigente
   * do grupo tem `periodo_tipo === 'vencimento'` e `periodo_referencia` parseável como ISO completo (sempre
   * verdadeiro para Itaú hoje — checado mesmo assim, nunca presumido). Documento não vigente, sem escopo,
   * indeterminado, bloqueado ou sem vencimento completo NUNCA entra aqui.
   */
  competenciaPorDocumento: Map<string, Periodo>
  /**
   * Faturas Itaú lidas por OCR com linha(s) confirmada(s) e promovida(s) pelo usuário — SUBCONJUNTO de `documentosVigentes`.
   * Já descontadas as leituras OCR que a correspondência tirou da contagem (equivalência provada ou decisão humana).
   */
  documentosOcrConfirmados: number
  /** Pares OCR ↔ outra fatura do mesmo vencimento com correspondência (provada, decidida ou pendente). Fonte única do aviso e das pendências. */
  correspondenciasOcr: ParaCorrespondencia[]
  /** Leituras OCR fora da contagem por correspondência (equivalência provada ou decisão humana). */
  documentosOcrExcluidosPorCorrespondencia: number
  /** Pares sem prova e sem decisão válida: ambos continuam contados até o usuário decidir. */
  correspondenciasOcrPendentes: number
  /** Mesmas compras com vencimentos diferentes. Sem escolha, nenhuma versão conta. */
  reemissoes: GrupoVersoes[]
}

interface LinhaEscopoItau {
  documento_fisico_id: string
  estado: EstadoEscopoFatura
  identidade_id: string | null
  periodo_referencia: string | null
  periodo_tipo: string | null
  itens_digests_json: string | null
  itens_total_centavos: number
}

interface LinhaDecisaoItau {
  identidade_id: string
  periodo_referencia: string
  documento_escolhido_id: string
  conjunto_json: string
  estado: string
}

/** Compras do documento pelo conteúdo COMPLETO da linha (data, estabelecimento, valor e parcela), como multiconjunto. */
async function chavesComprasItau(db: Kysely<Database>, documentoFisicoId: string): Promise<string[]> {
  const linhas = await db
    .selectFrom('item_proposto as ip')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .select('ip.payload_json as payload')
    .where('dp.documento_fisico_id', '=', documentoFisicoId)
    .where('dp.excluido_em', 'is', null)
    .where('ip.tipo', '=', 'lancamento-fatura-itau')
    .execute()
  return linhas.map((l) => {
    const p = JSON.parse(l.payload) as Pick<LancamentoPropostoFaturaItau, 'data' | 'descricao' | 'valorReais' | 'parcela'>
    return JSON.stringify([p.data, p.descricao, Math.round(p.valorReais * 100), p.parcela ? [p.parcela.parcelaAtual, p.parcela.totalParcelas] : null])
  })
}

/**
 * Possível mesma fatura quando ao menos METADE das compras da menor coincide por inteiro (reenvio, parcial/final, versão corrigida), ou quando o cartão é
 * o mesmo e alguma compra coincide. Um valor igual, ou uma compra igual entre cartões diferentes, não é prova de que a fatura se repete.
 */
export function possivelMesmaFaturaItau(a: readonly string[], b: readonly string[], mesmoCartao: boolean): boolean {
  const restantes = new Map<string, number>()
  for (const k of b) restantes.set(k, (restantes.get(k) ?? 0) + 1)
  let iguais = 0
  for (const k of a) {
    const n = restantes.get(k) ?? 0
    if (n === 0) continue
    restantes.set(k, n - 1)
    iguais++
  }
  return iguais > 0 && (mesmoCartao || iguais * 2 >= Math.min(a.length, b.length))
}

export async function avaliarVigenciaItau(db: Kysely<Database>): Promise<VigenciaItauResultado> {
  const escopos = (await db
    .selectFrom('fatura_escopo')
    .select(['documento_fisico_id', 'estado', 'identidade_id', 'periodo_referencia', 'periodo_tipo', 'itens_digests_json', 'itens_total_centavos'])
    .where('instituicao', '=', 'itau')
    .execute()) as LinhaEscopoItau[]

  // Documentos Itaú SEM linha nenhuma em `fatura_escopo` (legado: importados antes desta função, ou sem a chave da
  // instalação no momento da importação) — não têm identidade/referência NENHUMA e por isso nunca aparecem na
  // consulta acima. Contam como não atribuíveis do mesmo jeito que um `sem-escopo` com linha (ver `documentosNaoAtribuiveis`).
  // (Fatura lida por OCR com linha confirmada e promovida não entra aqui: vigora pela confirmação humana, abaixo.)
  const semLinhaDeEscopo = (await listarDocumentosFaturaSemEscopo(db)).filter((d) => d.instituicao === 'itau')
  const ocrConfirmados = await listarDocumentosItauOcrConfirmados(db)
  const correcoesManuais = await contarDecisoesManuaisPorDocumentoFatura(db)

  const decisoes = (await db
    .selectFrom('fatura_vigencia_decisao')
    .select(['identidade_id', 'periodo_referencia', 'documento_escolhido_id', 'conjunto_json', 'estado'])
    .where('instituicao', '=', 'itau')
    .where('estado', '=', 'ativa')
    .execute()) as LinhaDecisaoItau[]

  for (const e of escopos) if (e.identidade_id) e.identidade_id = (await grupoDocumental(db, 'fatura', e.identidade_id)).sort()[0]!
  for (const d of decisoes) d.identidade_id = (await grupoDocumental(db, 'fatura', d.identidade_id)).sort()[0]!

  const ehAgrupavel = (e: LinhaEscopoItau) => e.identidade_id !== null && e.periodo_referencia !== null && e.estado !== 'bloqueado' && e.itens_digests_json !== null
  // Tudo que não é agrupável (sem identidade/referência, `bloqueado`, ou sem conteúdo lido por qualquer outro
  // motivo, ex. `registrado` ainda não avaliado) nunca tem uma chave para correlacionar com outro documento —
  // conta direto como não atribuível. `indeterminado` (identidade insuficiente/colidente) TEM a chave e por
  // isso participa do agrupamento abaixo: um documento indeterminado sozinho também forma um "grupo" de 1 e
  // cai no ramo `identidade-indeterminada` do laço, sem contagem duplicada aqui.
  const semChaveOuBloqueado = escopos.filter((e) => !ehAgrupavel(e))

  const agrupaveis = escopos.filter(ehAgrupavel)
  const chaveGrupo = (identidadeId: string, periodoReferencia: string) => `${identidadeId}\u0000${periodoReferencia}`
  const grupos = new Map<string, LinhaEscopoItau[]>()
  for (const e of agrupaveis) {
    const chave = chaveGrupo(e.identidade_id!, e.periodo_referencia!)
    const lista = grupos.get(chave) ?? []
    lista.push(e)
    grupos.set(chave, lista)
  }

  const documentosVigentes = new Set<string>()
  const porGrupo: DetalheGrupoItau[] = []
  const competenciaPorDocumento = new Map<string, Periodo>()
  let naoAtribuiveisDeGrupo = 0

  const registrarVigente = (membros: LinhaEscopoItau[], documentoVigenteId: string) => {
    documentosVigentes.add(documentoVigenteId)
    const membro = membros.find((m) => m.documento_fisico_id === documentoVigenteId)!
    if (membro.periodo_tipo === 'vencimento' && membro.periodo_referencia !== null) {
      const periodo = determinarPeriodo(membro.periodo_referencia)
      if (periodo) competenciaPorDocumento.set(documentoVigenteId, periodo)
    }
  }

  const vigenteAutomatico = (membros: LinhaEscopoItau[]) =>
    escolherVigenteAutomaticoDeVersoes(
      membros.map((m) => ({ documentoFisicoId: m.documento_fisico_id, estado: m.estado, correcoesManuais: correcoesManuais.get(m.documento_fisico_id) ?? 0, itensDigests: JSON.parse(m.itens_digests_json!) as string[] }))
    )

  for (const [, membros] of grupos) {
    const identidadeId = membros[0]!.identidade_id!
    const periodoReferencia = membros[0]!.periodo_referencia!
    const membrosOrdenados = [...membros].map((m) => m.documento_fisico_id).sort()

    if (membros.some((m) => m.estado === 'indeterminado')) {
      naoAtribuiveisDeGrupo += membros.length
      porGrupo.push({ identidadeId, periodoReferencia, estado: 'excluido', motivo: 'identidade-indeterminada' })
      continue
    }

    if (membros.length === 1 && membros[0]!.estado === 'unico') {
      registrarVigente(membros, membros[0]!.documento_fisico_id)
      porGrupo.push({ identidadeId, periodoReferencia, estado: 'seguro', documentoVigenteId: membros[0]!.documento_fisico_id })
      continue
    }

    // Grupo avaliado (equivalente/conteudo-distinto/conflito): só uma decisão ATIVA cujo conjunto bate
    // EXATAMENTE com os membros atuais (recomparado agora, nunca confiando em `estado = 'ativa'' sozinho).
    const decisao = decisoes.find((d) => {
      if (d.identidade_id !== identidadeId || d.periodo_referencia !== periodoReferencia) return false
      const conjunto = (JSON.parse(d.conjunto_json) as string[]).slice().sort()
      return conjunto.length === membrosOrdenados.length && conjunto.every((id, i) => id === membrosOrdenados[i])
    })

    if (decisao && membrosOrdenados.includes(decisao.documento_escolhido_id)) {
      registrarVigente(membros, decisao.documento_escolhido_id)
      porGrupo.push({ identidadeId, periodoReferencia, estado: 'seguro', documentoVigenteId: decisao.documento_escolhido_id })
    } else if (vigenteAutomatico(membros) !== null) {
      // Versões sem conflito (idênticas, ou a maior contendo as outras): não há o que decidir. Vale a de maior conteúdo (entre idênticas, a que tem correções manuais ou
      // sem elas, o menor id); as demais não somam. Nunca troca quando isso perderia correção manual. Decisão humana ativa, quando existe, prevalece (ramo acima).
      const vigente = vigenteAutomatico(membros)!
      registrarVigente(membros, vigente)
      porGrupo.push({ identidadeId, periodoReferencia, estado: 'seguro', documentoVigenteId: vigente, vigenciaAutomatica: true })
    } else {
      porGrupo.push({ identidadeId, periodoReferencia, estado: 'excluido', motivo: 'sem-escolha-aplicavel' })
    }
  }

  // Faturas OCR confirmadas: vigentes pela confirmação humana. Competência = vencimento persistido na leitura assistida (nunca
  // inventado; sem vencimento o documento segue vigente mas sem mês atribuído, como qualquer documento sem competência).
  for (const d of ocrConfirmados) {
    documentosVigentes.add(d.documentoFisicoId)
    const periodo = d.vencimento ? determinarPeriodo(d.vencimento) : null
    if (periodo) competenciaPorDocumento.set(d.documentoFisicoId, periodo)
  }

  // Correspondência com o conteúdo: só faturas textuais JÁ vigentes (uma não vigente não é contada, logo não duplica nada). Lida antes de separar as reemissões: enquanto a
  // pessoa não escolhe a versão, uma leitura OCR continua sendo comparada com as duas, e a confusão possível segue visível como pendência.
  const textuaisVigentes = [...documentosVigentes].flatMap((id) => {
    const e = agrupaveis.find((x) => x.documento_fisico_id === id)
    return e && e.periodo_referencia !== null ? [{ documentoFisicoId: id, vencimento: e.periodo_referencia, totalCentavos: e.itens_total_centavos }] : []
  })

  // As MESMAS compras do mesmo cartão com vencimentos diferentes são possível reemissão e nunca somam. Sem escolha da pessoa, nenhuma das versões entra.
  const reemissoes: GrupoVersoes[] = []
  const porConteudo = new Map<string, string[]>()
  for (const id of documentosVigentes) {
    const e = agrupaveis.find((x) => x.documento_fisico_id === id)
    if (!e) continue
    const k = `${e.identidade_id}|${(JSON.parse(e.itens_digests_json!) as string[]).slice().sort().join(',')}`
    porConteudo.set(k, [...(porConteudo.get(k) ?? []), id])
  }
  const decisoesVersao = await decisoesVersaoAtivas(db)
  for (const [k, ids] of porConteudo) {
    const vencimentos = new Set(ids.map((id) => agrupaveis.find((x) => x.documento_fisico_id === id)!.periodo_referencia))
    if (ids.length < 2 || vencimentos.size < 2) continue
    const chave = chaveGrupoVersoes('itau', k)
    const escolhido = escolhidoDoGrupo(decisoesVersao, 'itau', chave, ids)
    reemissoes.push({ tipo: 'itau', chave, documentos: [...ids].sort(), escolhido, meses: ids.flatMap((id) => { const p = competenciaPorDocumento.get(id); return p ? [p] : [] }) })
    for (const id of ids) {
      if (id === escolhido) continue
      documentosVigentes.delete(id)
      competenciaPorDocumento.delete(id)
    }
  }

  // Fatura sem vencimento no documento, com o mês informado pela pessoa. Só entra se não for possível repetição de uma fatura vigente do mesmo mês
  // (seria reemissão: nunca soma — `possivelMesmaFaturaItau`). Um documento com vencimento lido nunca passa por aqui.
  const informados = await db.selectFrom('itau_mes_informado').selectAll().execute()
  let informadosVigentes = 0
  for (const i of informados) {
    const e = escopos.find((x) => x.documento_fisico_id === i.documento_fisico_id)
    if (!e || e.periodo_referencia !== null || e.estado === 'bloqueado' || documentosVigentes.has(e.documento_fisico_id)) continue
    // Fatura sem vencimento não tem digest de itens: a comparação é pelo conteúdo das próprias linhas (data, estabelecimento, valor e parcela).
    const compras = await chavesComprasItau(db, e.documento_fisico_id)
    let repetida = false
    for (const id of documentosVigentes) {
      const p = competenciaPorDocumento.get(id)
      if (!p || p.ano !== i.ano || p.mes !== i.mes) continue
      const outro = escopos.find((x) => x.documento_fisico_id === id)
      const mesmoCartao = e.identidade_id !== null && outro?.identidade_id === e.identidade_id
      if (possivelMesmaFaturaItau(compras, await chavesComprasItau(db, id), mesmoCartao)) {
        repetida = true
        break
      }
    }
    if (repetida) continue
    documentosVigentes.add(e.documento_fisico_id)
    competenciaPorDocumento.set(e.documento_fisico_id, { ano: i.ano, mes: i.mes })
    informadosVigentes += 1
  }

  const correspondenciasOcr = await avaliarCorrespondenciasOcr(db, ocrConfirmados, textuaisVigentes)
  const excluidosPorCorrespondencia = new Set(correspondenciasOcr.flatMap((c) => c.excluidos))
  const ocrIds = new Set(ocrConfirmados.map((d) => d.documentoFisicoId))
  for (const id of excluidosPorCorrespondencia) {
    documentosVigentes.delete(id)
    competenciaPorDocumento.delete(id)
  }
  const documentosOcrExcluidosPorCorrespondencia = [...excluidosPorCorrespondencia].filter((id) => ocrIds.has(id)).length

  const documentosNaoAtribuiveis = Math.max(0, semLinhaDeEscopo.length + semChaveOuBloqueado.length + naoAtribuiveisDeGrupo - informadosVigentes)

  return {
    documentosVigentes,
    porGrupo,
    documentosNaoAtribuiveis,
    coberturaGlobalConfirmada: documentosNaoAtribuiveis === 0,
    competenciaPorDocumento,
    documentosOcrConfirmados: ocrConfirmados.filter((d) => !excluidosPorCorrespondencia.has(d.documentoFisicoId)).length,
    correspondenciasOcr,
    documentosOcrExcluidosPorCorrespondencia,
    correspondenciasOcrPendentes: correspondenciasOcr.filter((c) => c.estado === 'pendente').length,
    reemissoes
  }
}
