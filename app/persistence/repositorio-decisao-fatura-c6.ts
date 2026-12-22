import { createHash } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { periodoPorVencimentoDocumento, type Periodo } from '../domain/periodo.js'
import { relacionarFaturas, sugerirMesFaturaC6, type SugestaoMesFatura } from '../domain/escopo-fatura.js'
import { contarDecisoesManuaisPorDocumentoFatura } from './repositorio-escopo-fatura.js'

/**
 * RESOLUÇÃO HUMANA da fatura C6 — mês/ano do documento e equivalência entre reemissões (fatia dedicada, pós
 * Stage2/3, corrigida pela auditoria pré-rollout: reemissões declaradas equivalentes NUNCA podem contar a
 * mesma compra duas vezes). Diferente da fatura Itaú (`repositorio-decisao-fatura.ts`): a fatura C6 nunca
 * prova identidade nem período por evidência estrutural própria (`app/ingestion/c6-fatura/escopo.ts` — final
 * de cartão é PARCIAL, nome de aba não tem ano) — por isso não existe grupo automático a resolver. O humano
 * declara EXPLICITAMENTE:
 * 1. o conjunto EXATO de `documento_fisico_id` que representam a MESMA fatura (reemissões);
 * 2. QUAL desses documentos é o ESCOLHIDO — só ele contribui às compras confirmadas (mesmo princípio da
 *    escolha Itaú: reemissões nunca somam juntas, mesmo quando o humano as reconhece como a mesma fatura);
 * 3. o mês/ano dessa fatura.
 * As três coisas formam UMA decisão (nunca objetos independentes que pudessem divergir). NUNCA deriva de
 * final de cartão, nome de aba, valor ou k/n — essas evidências nunca entram nesta função nem em nenhuma
 * chamada dela; a equivalência e a escolha são SEMPRE declaração humana explícita.
 *
 * Invalidação por documento novo: se uma NOVA decisão referencia um documento que já pertence a uma decisão
 * ATIVA, a decisão ANTIGA é automaticamente invalidada (histórico preservado) — o documento novo prova que a
 * decisão antiga estava incompleta. Isso é diferente de revogação (ação humana explícita de desfazer). Até
 * uma decisão estar ATIVA e cobrir o documento ESCOLHIDO, a compra correspondente NUNCA recebe competência
 * confirmada (a camada de leitura, não este arquivo, aplica essa regra às consultas financeiras).
 */

export type CodigoRecusaDecisaoFaturaC6 =
  | 'documentos-vazio'
  | 'documento-escolhido-fora-do-conjunto'
  | 'documento-nao-encontrado'
  | 'documento-nao-e-fatura-c6'
  | 'ano-mes-invalido'
  | 'decisao-inexistente'
  | 'decisao-nao-ativa'
  | 'chave-solicitacao-nao-mais-valida'
  | 'chave-solicitacao-reutilizada-com-conteudo-diferente'

export class DecisaoFaturaC6RecusadaError extends Error {
  constructor(public readonly codigo: CodigoRecusaDecisaoFaturaC6) {
    super(`decisão de competência da fatura C6 recusada: ${codigo}`)
  }
}

const chaveSolicitacaoPorConteudo = (partes: unknown) => createHash('sha256').update(JSON.stringify(partes)).digest('hex')

export interface ResultadoDecisaoFaturaC6 {
  decisaoId: number
  /** `true` quando a MESMA solicitação (mesmos documentos + mesmo escolhido + mesmo mês/ano) já tinha sido aplicada. */
  reaproveitado: boolean
  /** Decisões ATIVAS invalidadas por esta (documento novo revelando incompletude anterior). */
  invalidadas: number[]
}

async function mudarEstado(trx: Kysely<Database>, id: number, versao: number, de: string, para: string, motivo: string, agora: string): Promise<void> {
  const r = await trx
    .updateTable('c6_fatura_competencia_decisao')
    .set({ estado: para, motivo_estado: motivo, versao: versao + 1, atualizado_em: agora })
    .where('id', '=', id)
    .where('versao', '=', versao)
    .where('estado', '=', de)
    .executeTakeFirst()
  if (Number(r.numUpdatedRows) !== 1) throw new DecisaoFaturaC6RecusadaError('decisao-nao-ativa')
  await trx.insertInto('c6_fatura_competencia_decisao_historico').values({ decisao_id: id, estado_anterior: de, estado_novo: para, motivo, alterado_em: agora }).execute()
}

export interface DeclararCompetenciaFaturaC6Input {
  /** Conjunto EXATO de documentos que o humano declara como a MESMA fatura (reemissões incluídas). Nunca inferido. */
  documentos: readonly string[]
  /** Qual documento do conjunto é o ESCOLHIDO — só ele contribui às compras confirmadas (evita dupla contagem entre reemissões). */
  documentoEscolhidoId: string
  ano: number
  mes: number
  /**
   * Correção pós-auditoria: identifica esta AÇÃO HUMANA específica (um clique em "Declarar"), nunca o
   * conteúdo declarado — a UI (`PendenciasFaturaC6.tsx`) gera uma chave nova a cada clique explícito (ex.:
   * `crypto.randomUUID()`), mesmo quando os documentos/mês/ano são idênticos a uma declaração anterior. Isso é
   * o que permite distinguir uma REDECLARAÇÃO LEGÍTIMA (novo clique, chave nova) de uma SOLICITAÇÃO ATRASADA
   * (retry/reenvio tardio da MESMA chave de um clique antigo, que pode chegar depois de uma revogação,
   * invalidação ou decisão concorrente mais recente) — as duas têm exatamente o mesmo conteúdo, então só a
   * chave (nunca o conteúdo) pode diferenciá-las. Opcional só para os chamadores internos que não fazem essa
   * distinção (ex.: testes de outras transições) — nesse caso cai para uma chave por conteúdo (comportamento
   * histórico), que permanece SEM reativação automática (ver `declararCompetenciaFaturaC6`).
   */
  chaveSolicitacao?: string
}

/**
 * Declara (ou reaproveita, se idêntica) a competência de um conjunto de documentos C6 fatura, com UM
 * escolhido. Cada documento precisa já existir como `c6-fatura` importado — nunca cria nem infere
 * identidade de documento.
 */
export async function declararCompetenciaFaturaC6(db: Kysely<Database>, input: DeclararCompetenciaFaturaC6Input): Promise<ResultadoDecisaoFaturaC6> {
  const documentos = [...new Set(input.documentos)].sort()
  if (documentos.length === 0) throw new DecisaoFaturaC6RecusadaError('documentos-vazio')
  if (!documentos.includes(input.documentoEscolhidoId)) throw new DecisaoFaturaC6RecusadaError('documento-escolhido-fora-do-conjunto')
  if (!Number.isInteger(input.ano) || input.ano < 2000 || input.ano > 2100 || !Number.isInteger(input.mes) || input.mes < 1 || input.mes > 12) {
    throw new DecisaoFaturaC6RecusadaError('ano-mes-invalido')
  }

  return db.transaction().execute(async (trx) => {
    const existentes = await trx
      .selectFrom('documento_processamento')
      .select('documento_fisico_id')
      .where('documento_fisico_id', 'in', documentos as string[])
      .where('formato', '=', 'c6-fatura')
      .where('excluido_em', 'is', null)
      .distinct()
      .execute()
    const idsExistentes = new Set(existentes.map((e) => e.documento_fisico_id))
    for (const id of documentos) {
      if (!idsExistentes.has(id)) {
        // Documento referenciado não existe — distingue "não existe" de "existe mas não é fatura C6" só para diagnóstico do chamador.
        const qualquer = await trx.selectFrom('documento_fisico').select('id').where('id', '=', id).executeTakeFirst()
        throw new DecisaoFaturaC6RecusadaError(qualquer ? 'documento-nao-e-fatura-c6' : 'documento-nao-encontrado')
      }
    }

    const conteudo = { t: 'declarar-competencia-c6', documentos, escolhido: input.documentoEscolhidoId, ano: input.ano, mes: input.mes }
    const chave = input.chaveSolicitacao ?? chaveSolicitacaoPorConteudo(conteudo)
    // `chave_solicitacao` é UNIQUE na tabela — identifica a AÇÃO HUMANA (um clique explícito em "Declarar"),
    // nunca o conteúdo declarado. Correção pós-auditoria: uma solicitação ATRASADA (retry/reenvio tardio da
    // MESMA chave) que encontra sua própria decisão REVOGADA ou INVALIDADA é SEMPRE recusada — mesmo quando
    // NADA mais está ativo cobrindo estes documentos agora. Ela NUNCA reativa a decisão automaticamente,
    // mesmo com conteúdo idêntico: reativar por conteúdo é indistinguível de aceitar um replay tardio como se
    // fosse uma nova decisão humana. Uma REDECLARAÇÃO LEGÍTIMA (o humano decide de novo, de fato) é sempre uma
    // ação humana NOVA — a UI gera uma chave NOVA para ela (`chaveSolicitacao`), que nunca colide com a
    // antiga, então cai no ramo de conteúdo novo abaixo (nunca neste ramo de recusa).
    const ja = await trx.selectFrom('c6_fatura_competencia_decisao').select(['id', 'estado', 'versao', 'documentos_json', 'documento_escolhido_id', 'ano', 'mes']).where('chave_solicitacao', '=', chave).executeTakeFirst()
    if (ja) {
      const mesmoConteudo =
        JSON.stringify(JSON.parse(ja.documentos_json).sort()) === JSON.stringify(documentos) &&
        ja.documento_escolhido_id === input.documentoEscolhidoId &&
        ja.ano === input.ano &&
        ja.mes === input.mes
      if (!mesmoConteudo) {
        // Reuso indevido da mesma chave para um conteúdo diferente — nunca uma coincidência aceitável (a
        // chave identifica a AÇÃO, mas o conteúdo registrado é a prova do que foi realmente declarado).
        throw new DecisaoFaturaC6RecusadaError('chave-solicitacao-reutilizada-com-conteudo-diferente')
      }
      if (ja.estado === 'ativa') return { decisaoId: ja.id, reaproveitado: true, invalidadas: [] }
      // Chave já usada, decisão NÃO ativa (revogada ou invalidada): recusa SEMPRE, sem tocar em nada — nunca
      // reativa, nunca invalida o que quer que esteja ativo agora. Nenhuma escrita acontece neste ramo.
      throw new DecisaoFaturaC6RecusadaError('chave-solicitacao-nao-mais-valida')
    }

    // Chave nova (ação humana nova — nunca vista antes): pode ser conteúdo genuinamente novo OU uma
    // redeclaração legítima com os MESMOS documentos/escolhido/mês/ano de uma decisão anterior (a chave nova
    // garante que isto nunca se confunde com o ramo de recusa acima). Invalidação por documento novo é o
    // comportamento documentado e intencional — uma decisão nova cobrindo um documento já ativo em outra
    // decisão PODE superá-la (revela que a decisão antiga estava incompleta, ou é a redeclaração explícita
    // substituindo o que havia antes).
    const ativasQueCobrem = await trx
      .selectFrom('c6_fatura_competencia_decisao_membro as m')
      .innerJoin('c6_fatura_competencia_decisao as d', 'd.id', 'm.decisao_id')
      .select(['d.id', 'd.versao'])
      .where('m.documento_fisico_id', 'in', documentos as string[])
      .where('d.estado', '=', 'ativa')
      .distinct()
      .execute()

    const agora = new Date().toISOString()
    const invalidadas: number[] = []
    for (const a of ativasQueCobrem) {
      await mudarEstado(trx, a.id, a.versao, 'ativa', 'invalidada', 'documento-novo-na-decisao', agora)
      invalidadas.push(a.id)
    }

    const nova = await trx
      .insertInto('c6_fatura_competencia_decisao')
      .values({
        ano: input.ano,
        mes: input.mes,
        documentos_json: JSON.stringify(documentos),
        documento_escolhido_id: input.documentoEscolhidoId,
        chave_solicitacao: chave,
        estado: 'ativa',
        motivo_estado: null,
        versao: 1,
        criado_em: agora,
        atualizado_em: agora
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    for (const documentoFisicoId of documentos) {
      await trx
        .insertInto('c6_fatura_competencia_decisao_membro')
        .values({ decisao_id: nova.id, documento_fisico_id: documentoFisicoId, escolhido: documentoFisicoId === input.documentoEscolhidoId ? 1 : 0 })
        .execute()
    }
    await trx.insertInto('c6_fatura_competencia_decisao_historico').values({ decisao_id: nova.id, estado_anterior: null, estado_novo: 'ativa', motivo: 'declarada', alterado_em: agora }).execute()
    return { decisaoId: nova.id, reaproveitado: false, invalidadas }
  })
}

export interface RevogarCompetenciaFaturaC6Input {
  decisaoId: number
}

/** Revoga uma decisão ATIVA (ação humana explícita, distinta de invalidação). Histórico preservado; nada é apagado. */
export async function revogarCompetenciaFaturaC6(db: Kysely<Database>, input: RevogarCompetenciaFaturaC6Input): Promise<ResultadoDecisaoFaturaC6> {
  return db.transaction().execute(async (trx) => {
    const d = await trx.selectFrom('c6_fatura_competencia_decisao').selectAll().where('id', '=', input.decisaoId).executeTakeFirst()
    if (!d) throw new DecisaoFaturaC6RecusadaError('decisao-inexistente')
    if (d.estado === 'revogada') return { decisaoId: d.id, reaproveitado: true, invalidadas: [] } // repetição: desfecho já registrado
    if (d.estado !== 'ativa') throw new DecisaoFaturaC6RecusadaError('decisao-nao-ativa')
    await mudarEstado(trx, d.id, d.versao, 'ativa', 'revogada', 'revogada-pelo-usuario', new Date().toISOString())
    return { decisaoId: d.id, reaproveitado: false, invalidadas: [] }
  })
}

export interface DecisaoFaturaC6 {
  id: number
  ano: number
  mes: number
  documentos: string[]
  documentoEscolhidoId: string
  estado: string
  versao: number
}

/** Todas as decisões (qualquer estado) — auditoria/Pendências. */
export async function listarDecisoesFaturaC6(db: Kysely<Database>): Promise<DecisaoFaturaC6[]> {
  const linhas = await db.selectFrom('c6_fatura_competencia_decisao').selectAll().orderBy('id').execute()
  return linhas.map((l) => ({
    id: l.id,
    ano: l.ano,
    mes: l.mes,
    documentos: JSON.parse(l.documentos_json) as string[],
    documentoEscolhidoId: l.documento_escolhido_id,
    estado: l.estado,
    versao: l.versao
  }))
}

/** A decisão ATIVA (se houver) que cobre um documento — nunca mais de uma por documento por construção (invalidação automática). */
export async function consultarDecisaoAtivaPorDocumentoC6(
  db: Kysely<Database>,
  documentoFisicoId: string
): Promise<{ decisaoId: number; ano: number; mes: number; escolhido: boolean } | null> {
  const linha = await db
    .selectFrom('c6_fatura_competencia_decisao_membro as m')
    .innerJoin('c6_fatura_competencia_decisao as d', 'd.id', 'm.decisao_id')
    .select(['d.id', 'd.ano', 'd.mes', 'm.escolhido'])
    .where('m.documento_fisico_id', '=', documentoFisicoId)
    .where('d.estado', '=', 'ativa')
    .executeTakeFirst()
  return linha ? { decisaoId: linha.id, ano: linha.ano, mes: linha.mes, escolhido: linha.escolhido === 1 } : null
}

/**
 * Mapa `documento_fisico_id -> Periodo` só para o documento ESCOLHIDO de cada decisão ATIVA — usado pela
 * camada de leitura (mesmo padrão de `itauCompetenciaPorDocumento`) para atribuir competência às compras.
 * Os DEMAIS documentos de uma decisão (reemissões reconhecidas, mas não escolhidas) NUNCA aparecem aqui —
 * ficam de fora de todo mês, exatamente como um documento sem decisão, para nunca contar a mesma compra
 * duas vezes. Documento sem decisão, com decisão revogada ou invalidada também nunca aparece aqui.
 */
export async function mapaCompetenciaFaturaC6(db: Kysely<Database>): Promise<Map<string, Periodo>> {
  const mapa = await mapaCompetenciaDecididaFaturaC6(db)
  // D2/T2: documento sem decisão humana cujo vencimento derivado é ÚNICO entre as faturas C6 importadas ganha o mês do vencimento.
  for (const [documento, periodo] of await competenciaAutomaticaFaturaC6(db)) if (!mapa.has(documento)) mapa.set(documento, periodo)
  return mapa
}

/**
 * D2/T2: mês AUTOMÁTICO das faturas C6 pelo vencimento derivado no escopo (aba = vencimento, ano pelas datas das compras — H7).
 * Só quando (1) o vencimento foi derivado, (2) nenhuma decisão ativa cobre o documento (a humana sempre prevalece) e (3) nenhum OUTRO documento C6
 * importado deriva o mesmo vencimento — aí a pergunta real "são a mesma fatura?" continua com a pessoa (risco de reemissão contar em dobro).
 */
export async function competenciaAutomaticaFaturaC6(db: Kysely<Database>): Promise<Map<string, Periodo>> {
  // O mês automático é um acréscimo: se o escopo não puder ser lido, nada é inferido (a decisão humana e o restante da leitura seguem intactos).
  try {
    return await calcularCompetenciaAutomaticaFaturaC6(db)
  } catch (erro) {
    console.error('[aureon] não foi possível derivar o mês automático das faturas C6; seguem só as decisões humanas.', erro instanceof Error ? erro.name : 'erro')
    return new Map()
  }
}

/** Compras de cada documento C6 (último processamento ativo), pelo conteúdo COMPLETO da linha: data, cartão, descrição, parcela e valor. */
async function comprasPorDocumentoC6(db: Kysely<Database>): Promise<Map<string, string[]>> {
  const linhas = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .where('re.tipo', '=', 'c6-fatura')
    .select(['dp.documento_fisico_id as id', 'dp.id as processamentoId', 're.payload_json as payload'])
    .execute()
  const ultimo = new Map<string, number>()
  for (const l of linhas) ultimo.set(l.id, Math.max(ultimo.get(l.id) ?? 0, l.processamentoId))
  const porDoc = new Map<string, string[]>()
  for (const l of linhas) {
    if (ultimo.get(l.id) !== l.processamentoId) continue
    const p = JSON.parse(l.payload) as Record<string, unknown>
    porDoc.set(l.id, [...(porDoc.get(l.id) ?? []), JSON.stringify([p['dataCompra'], p['finalCartao'], p['descricao'], p['parcela'], p['valorReais']])])
  }
  return porDoc
}

interface ReexportacoesC6 {
  /** Versões absorvidas por outra (idêntica ou que a contém): não somam e não são pendência. */
  absorvidos: Set<string>
  /** Arquivos com as MESMAS compras ainda sem solução automática nem decisão: ficam fora das leituras e a pessoa decide. */
  semSolucao: Set<string>
  /** Versões de uma mesma fatura que NÃO somam enquanto a pessoa não decide, porque outra versão dela é a que conta (`representantes`). */
  emEspera: Set<string>
  /** A única versão que conta de cada fatura repetida sem solução automática: a decidida pela pessoa ou a que guarda as correções manuais. */
  representantes: Set<string>
}

/**
 * Reexportação da mesma fatura C6 se resolve sozinha. Arquivos em que um conjunto de compras é igual ao outro, ou está contido nele, e que
 * não trazem vencimentos diferentes, são a mesma fatura: vale a versão de maior conteúdo. Nunca quando a escolha perderia trabalho da pessoa: versão menor com correção
 * manual, duas versões completas com correção, ou decisão humana ativa que não seja de uma versão completa — nesses casos segue como pendência, e SÓ UMA versão conta
 * enquanto ela não é respondida: a decidida pela pessoa; senão a que tem correções manuais; senão a que traz vencimento, a maior, a mais corrigida (desempate pelo
 * identificador do conteúdo). Nada é apagado nem copiado entre versões. Derivado a cada leitura (nada é gravado) e independente da ordem de importação.
 */
async function resolverReexportacoesC6(db: Kysely<Database>): Promise<ReexportacoesC6> {
  const compras = await comprasPorDocumentoC6(db)
  const vencimentos = new Map(
    (
      await db
        .selectFrom('fatura_escopo')
        .select(['documento_fisico_id as id', 'periodo_referencia as referencia'])
        // Sem filtrar por instituição: só os documentos C6 são consultados no mapa, e o C6 não passa a depender do que só o escopo Itaú usa.
        .where('periodo_tipo', '=', 'vencimento')
        .execute()
    ).map((l) => [l.id, l.referencia])
  )
  const decididos = await db
    .selectFrom('c6_fatura_competencia_decisao_membro as m')
    .innerJoin('c6_fatura_competencia_decisao as d', 'd.id', 'm.decisao_id')
    .select(['m.documento_fisico_id as id', 'm.escolhido as escolhido'])
    .where('d.estado', '=', 'ativa')
    .execute()
  const cobertos = new Set(decididos.map((d) => d.id))
  const escolhidos = new Set(decididos.filter((d) => d.escolhido === 1).map((d) => d.id))
  const manuais = await contarDecisoesManuaisPorDocumentoFatura(db)

  const ids = [...compras.keys()].sort()
  const chave = new Map(ids.map((id) => [id, compras.get(id)!.slice().sort().join('\u0000')]))
  const relacao = (a: string, b: string) => relacionarFaturas(compras.get(a)!, compras.get(b)!)
  // Famílias: arquivos ligados por conteúdo igual ou contido.
  const familia = new Map(ids.map((id) => [id, id]))
  const raiz = (id: string): string => (familia.get(id) === id ? id : raiz(familia.get(id)!))
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) if (relacao(ids[i]!, ids[j]!) !== 'conflito') familia.set(raiz(ids[j]!), raiz(ids[i]!))
  const familias = new Map<string, string[]>()
  for (const id of ids) familias.set(raiz(id), [...(familias.get(raiz(id)) ?? []), id])

  const absorvidos = new Set<string>()
  const emEspera = new Set<string>()
  const representantes = new Set<string>()
  /** Fatura repetida sem solução automática: só a versão representante soma; as demais livres esperam a decisão. */
  const contarUmaVersao = (membros: readonly string[]) => {
    if (new Set(membros.map((id) => chave.get(id)!)).size < 2) return // conteúdos todos idênticos: já tratados por `semSolucao`
    const decididos = membros.filter((id) => escolhidos.has(id))
    if (decididos.length > 1 || (decididos.length === 0 && membros.some((id) => cobertos.has(id)))) return // a pessoa já disse como contar
    const peso = (id: string) => [(manuais.get(id) ?? 0) > 0 ? 1 : 0, (vencimentos.get(id) ?? null) !== null ? 1 : 0, compras.get(id)!.length, manuais.get(id) ?? 0]
    const representante =
      decididos[0] ??
      [...membros].sort((a, b) => {
        const [x, y] = [peso(a), peso(b)]
        const i = x.findIndex((v, k) => v !== y[k])
        return i < 0 ? a.localeCompare(b) : y[i]! - x[i]!
      })[0]!
    representantes.add(representante)
    for (const id of membros) if (id !== representante && !cobertos.has(id)) emEspera.add(id)
  }
  for (const membros of familias.values()) {
    if (membros.length < 2) continue
    if (new Set(membros.map((id) => vencimentos.get(id) ?? null).filter((v) => v !== null)).size > 1) continue
    const maior = Math.max(...membros.map((id) => compras.get(id)!.length))
    const completos = membros.filter((id) => compras.get(id)!.length === maior)
    if (!completos.every((c) => membros.every((id) => ['equivalente', 'contido'].includes(relacao(id, c))))) continue
    const livres = membros.filter((id) => !cobertos.has(id))
    let vigente: string
    const decididoNaFamilia = membros.filter((id) => escolhidos.has(id))
    if (membros.some((id) => cobertos.has(id))) {
      // A decisão da pessoa prevalece: só absorve arquivos novos que não acrescentam nada à versão que ela escolheu.
      if (decididoNaFamilia.length !== 1 || !completos.includes(decididoNaFamilia[0]!) || livres.some((id) => (manuais.get(id) ?? 0) > 0)) {
        contarUmaVersao(membros)
        continue
      }
      vigente = decididoNaFamilia[0]!
    } else {
      const corrigidos = completos.filter((id) => (manuais.get(id) ?? 0) > 0)
      if (corrigidos.length > 1 || membros.some((id) => !completos.includes(id) && (manuais.get(id) ?? 0) > 0)) {
        contarUmaVersao(membros)
        continue
      }
      const comVencimento = completos.filter((id) => (vencimentos.get(id) ?? null) !== null)
      vigente = corrigidos[0] ?? comVencimento[0] ?? completos[0]!
      // Se algum arquivo da família traz vencimento, a versão vigente precisa trazê-lo: o mês nunca é emprestado de outro arquivo.
      if ((vencimentos.get(vigente) ?? null) === null && membros.some((id) => (vencimentos.get(id) ?? null) !== null)) {
        contarUmaVersao(membros)
        continue
      }
    }
    for (const id of livres) if (id !== vigente) absorvidos.add(id)
  }

  const porConteudo = new Map<string, string[]>()
  for (const id of ids) if (!absorvidos.has(id) && !emEspera.has(id) && !representantes.has(id)) porConteudo.set(chave.get(id)!, [...(porConteudo.get(chave.get(id)!) ?? []), id])
  return { absorvidos, semSolucao: new Set([...porConteudo.values()].filter((g) => g.length > 1).flat()), emEspera, representantes }
}

async function calcularCompetenciaAutomaticaFaturaC6(db: Kysely<Database>): Promise<Map<string, Periodo>> {
  const candidatos = await db
    .selectFrom('fatura_escopo as fe')
    .innerJoin('documento_processamento as dp', 'dp.documento_fisico_id', 'fe.documento_fisico_id')
    .where('dp.excluido_em', 'is', null)
    .where('dp.formato', '=', 'c6-fatura')
    .where('fe.instituicao', '=', 'c6')
    .where('fe.periodo_tipo', '=', 'vencimento')
    .where('fe.periodo_referencia', 'is not', null)
    .select(['fe.documento_fisico_id as id', 'fe.periodo_referencia as referencia'])
    .distinct()
    .execute()
  if (candidatos.length === 0) return new Map()
  const reexportacoes = await resolverReexportacoesC6(db)
  const cobertos = new Set(
    (
      await db
        .selectFrom('c6_fatura_competencia_decisao_membro as m')
        .innerJoin('c6_fatura_competencia_decisao as d', 'd.id', 'm.decisao_id')
        .select('m.documento_fisico_id')
        .where('d.estado', '=', 'ativa')
        .execute()
    ).map((l) => l.documento_fisico_id)
  )
  const porReferencia = new Map<string, string[]>()
  for (const c of candidatos) if (!reexportacoes.absorvidos.has(c.id) && !reexportacoes.emEspera.has(c.id)) porReferencia.set(c.referencia!, [...(porReferencia.get(c.referencia!) ?? []), c.id])
  // As MESMAS compras em outro arquivo C6 (mesmo com outro vencimento) podem ser reemissão: o mês automático não vale e a pessoa decide se é a mesma fatura.
  const repetidas = reexportacoes.semSolucao
  const resultado = new Map<string, Periodo>()
  for (const [referencia, ids] of porReferencia) {
    if (ids.length !== 1 || cobertos.has(ids[0]!) || repetidas.has(ids[0]!)) continue
    const periodo = periodoPorVencimentoDocumento(`${referencia.slice(8, 10)}/${referencia.slice(5, 7)}/${referencia.slice(0, 4)}`)
    if (periodo) resultado.set(ids[0]!, periodo)
  }
  return resultado
}

/** Só as competências DECIDIDAS por pessoa (documento escolhido de cada decisão ativa): a fonte humana, sem o mês automático. */
export async function mapaCompetenciaDecididaFaturaC6(db: Kysely<Database>): Promise<Map<string, Periodo>> {
  const linhas = await db
    .selectFrom('c6_fatura_competencia_decisao_membro as m')
    .innerJoin('c6_fatura_competencia_decisao as d', 'd.id', 'm.decisao_id')
    .select(['m.documento_fisico_id', 'd.ano', 'd.mes'])
    .where('d.estado', '=', 'ativa')
    .where('m.escolhido', '=', 1)
    .execute()
  return new Map(linhas.map((l) => [l.documento_fisico_id, { ano: l.ano, mes: l.mes }]))
}

/**
 * Documentos que são membro de uma decisão ATIVA mas NÃO o escolhido — reemissões reconhecidas pelo humano
 * como a MESMA fatura, mas explicitamente superadas pela escolha. Usado para excluir essas reemissões de
 * QUALQUER leitura (inclusive a Home, que não filtra por mês) — senão o total histórico duplicaria a mesma
 * compra real, contradizendo a própria decisão humana que a declarou equivalente.
 */
export async function listarDocumentosNaoEscolhidosC6(db: Kysely<Database>): Promise<Set<string>> {
  const linhas = await db
    .selectFrom('c6_fatura_competencia_decisao_membro as m')
    .innerJoin('c6_fatura_competencia_decisao as d', 'd.id', 'm.decisao_id')
    .select(['m.documento_fisico_id', 'm.escolhido'])
    .where('d.estado', '=', 'ativa')
    .execute()
  const fora = new Set(linhas.filter((l) => l.escolhido === 0).map((l) => l.documento_fisico_id))
  // Arquivo com as MESMAS compras de outro e ainda sem decisão também fica fora das leituras sem mês (a Home), senão o total geral somaria as duas versões.
  const cobertos = new Set(linhas.map((l) => l.documento_fisico_id))
  const reexportacoes = await resolverReexportacoesC6(db)
  for (const id of reexportacoes.absorvidos) fora.add(id)
  for (const id of reexportacoes.emEspera) fora.add(id)
  for (const id of reexportacoes.semSolucao) if (!cobertos.has(id)) fora.add(id)
  return fora
}

/** Documentos C6 fatura importados que NÃO têm decisão ativa cobrindo-os (escolhidos ou não) — pendentes de resolução humana. */
export async function listarPendenciasFaturaC6(db: Kysely<Database>): Promise<string[]> {
  const automaticos = await competenciaAutomaticaFaturaC6(db)
  const importados = await db.selectFrom('documento_processamento').select('documento_fisico_id').where('formato', '=', 'c6-fatura').where('excluido_em', 'is', null).distinct().execute()
  const cobertos = new Set(
    (
      await db
        .selectFrom('c6_fatura_competencia_decisao_membro as m')
        .innerJoin('c6_fatura_competencia_decisao as d', 'd.id', 'm.decisao_id')
        .select('m.documento_fisico_id')
        .where('d.estado', '=', 'ativa')
        .execute()
    ).map((l) => l.documento_fisico_id)
  )
  const { absorvidos, representantes } = await resolverReexportacoesC6(db)
  // A versão representante pode já contar num mês, mas a pergunta continua aberta: as outras versões seguem esperando.
  return importados.map((i) => i.documento_fisico_id).filter((id) => !cobertos.has(id) && !absorvidos.has(id) && (!automaticos.has(id) || representantes.has(id)))
}

/** Pendentes que JÁ contam num mês (a versão representante de uma fatura repetida): não estão fora dos totais. */
export async function listarProvisoriasFaturaC6(db: Kysely<Database>): Promise<Set<string>> {
  const automaticos = await competenciaAutomaticaFaturaC6(db)
  if (automaticos.size === 0) return new Set()
  const { representantes } = await resolverReexportacoesC6(db)
  return new Set([...representantes].filter((id) => automaticos.has(id)))
}

export interface DocumentoFaturaC6Pendente {
  documentoFisicoId: string
  criadoEm: string
  itensQuantidade: number
  /** Soma LÍQUIDA de todos os lançamentos do arquivo (compras − pagamentos/créditos): NÃO é o total da fatura (F10, auditoria forense Pacote 3). */
  itensTotalCentavos: number
  /** Soma das COMPRAS (lançamentos positivos). */
  comprasCentavos: number
  /** Soma, em módulo, dos créditos/pagamentos (lançamentos negativos) que o arquivo traz. */
  creditosCentavos: number
  /**
   * Nome do arquivo exatamente como o usuário selecionou (achado de auditori: sem NENHUM identificador
   * além de data/contagem/valor, escolher entre reemissões era arriscado). Só EXIBIÇÃO para o humano
   * reconhecer o arquivo que ele mesmo escolheu — nunca usado pelo sistema para inferir mês/competência
   * (mesma disciplina já aplicada a `DocumentoSemCompetenciaIpc` do BTG/Itaú). `null` quando o nome não foi
   * capturado (documento de antes desta captura existir).
   */
  nomeArquivoOriginal: string | null
  /** Fatura repetida sem decisão: `conta` = é a única versão somada por ora; `espera` = não soma até a decisão. Ausente = pendência comum. */
  versao?: 'conta' | 'espera'
}

/** Mesma lista de `listarPendenciasFaturaC6`, com os dados mínimos que a UI de Pendências precisa (nunca cartão, nome de aba nem k/n). */
export async function listarPendenciasFaturaC6Detalhado(db: Kysely<Database>): Promise<DocumentoFaturaC6Pendente[]> {
  const pendentesIds = await listarPendenciasFaturaC6(db)
  if (pendentesIds.length === 0) return []

  const documentos = await db.selectFrom('documento_fisico').select(['id', 'criado_em', 'nome_arquivo_original']).where('id', 'in', pendentesIds).execute()
  const registros = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['dp.documento_fisico_id', 're.payload_json'])
    .where('dp.documento_fisico_id', 'in', pendentesIds)
    .where('re.tipo', '=', 'c6-fatura')
    .execute()

  const porDocumento = new Map<string, { quantidade: number; centavos: number; compras: number; creditos: number }>()
  for (const r of registros) {
    const atual = porDocumento.get(r.documento_fisico_id) ?? { quantidade: 0, centavos: 0, compras: 0, creditos: 0 }
    const payload = JSON.parse(r.payload_json) as { valorReais?: unknown }
    const centavos = Math.round(Number(payload.valorReais ?? 0) * 100)
    atual.quantidade += 1
    atual.centavos += centavos
    if (centavos > 0) atual.compras += centavos
    else atual.creditos += -centavos
    porDocumento.set(r.documento_fisico_id, atual)
  }

  const [provisorias, { emEspera }] = await Promise.all([listarProvisoriasFaturaC6(db), resolverReexportacoesC6(db)])
  return documentos.map((d) => {
    const agregado = porDocumento.get(d.id) ?? { quantidade: 0, centavos: 0, compras: 0, creditos: 0 }
    const versao = provisorias.has(d.id) ? ('conta' as const) : emEspera.has(d.id) ? ('espera' as const) : null
    return {
      ...(versao ? { versao } : {}),
      documentoFisicoId: d.id,
      criadoEm: d.criado_em,
      itensQuantidade: agregado.quantidade,
      itensTotalCentavos: agregado.centavos,
      comprasCentavos: agregado.compras,
      creditosCentavos: agregado.creditos,
      nomeArquivoOriginal: d.nome_arquivo_original
    }
  })
}

/** Sugestões de mês e ano para as pendentes. Falha na sugestão nunca impede a pendência de aparecer. */
export async function sugerirMesDasPendentesC6(db: Kysely<Database>, pendentes: readonly DocumentoFaturaC6Pendente[], saidas: ReadonlyArray<{ data: string; centavos: number }>): Promise<Map<string, SugestaoMesFatura>> {
  const escopos = await db.selectFrom('fatura_escopo').select(['documento_fisico_id as id', 'instituicao', 'periodo_tipo as tipo', 'periodo_referencia as referencia', 'periodo_parcial as parcial']).execute()
  const provados = escopos.filter((e) => e.instituicao === 'c6' && e.tipo === 'vencimento' && e.referencia !== null)
  const ids = new Set(pendentes.map((p) => p.documentoFisicoId))
  const resultado = new Map<string, SugestaoMesFatura>()
  for (const p of pendentes) {
    const e = escopos.find((x) => x.id === p.documentoFisicoId && x.instituicao === 'c6')
    if (!e) continue
    const sugestao = sugerirMesFaturaC6({
      periodoParcial: e.parcial,
      vencimento: e.tipo === 'vencimento' ? e.referencia : null,
      vencimentosProvados: provados.filter((x) => !ids.has(x.id)).map((x) => x.referencia!),
      valoresCentavos: [p.itensTotalCentavos, p.comprasCentavos].filter((v) => v > 0),
      saidas
    })
    if (sugestao) resultado.set(p.documentoFisicoId, sugestao)
  }
  return resultado
}

export interface HistoricoDecisaoFaturaC6 {
  estadoAnterior: string | null
  estadoNovo: string
  motivo: string | null
}

export async function listarHistoricoDecisaoFaturaC6(db: Kysely<Database>, decisaoId: number): Promise<HistoricoDecisaoFaturaC6[]> {
  const linhas = await db.selectFrom('c6_fatura_competencia_decisao_historico').selectAll().where('decisao_id', '=', decisaoId).orderBy('id').execute()
  return linhas.map((l) => ({ estadoAnterior: l.estado_anterior, estadoNovo: l.estado_novo, motivo: l.motivo }))
}
