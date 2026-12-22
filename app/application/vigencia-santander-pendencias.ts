import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { grupoDocumental, escoposConferidos } from '../persistence/continuidade-documental.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import { avaliarElegibilidadeEscolhaSantander, type DocumentoParaVigencia, type ResumoDiaVigencia } from '../domain/vigencia-extrato-santander.js'
import { contarDecisoesManuaisPorDocumentoSantander, listarCorrecoesNaoReconhecidasSantander } from '../persistence/repositorio-vigencia-extrato-santander.js'
import {
  aplicarEscolhaVigenciaSantander,
  consultarGrupoVigenciaSantander,
  DecisaoVigenciaSantanderRecusadaError,
  reconhecerCorrecoesInativasVigenciaSantander,
  revogarDecisaoVigenciaSantander,
  type CodigoRecusaDecisaoVigenciaSantander,
  type ReferenciaGrupoVigenciaSantander
} from '../persistence/repositorio-decisao-vigencia-santander.js'
import type {
  AplicarVigenciaSantanderInput,
  DiaDivergenteVigenciaSantanderIpc,
  ExtratoVigenciaSantanderIpc,
  GrupoVigenciaSantanderIpc,
  PendenciasVigenciaSantanderIpc,
  ResultadoVigenciaSantanderIpc,
  RevogarVigenciaSantanderInput
} from './ipc-contract.js'

/**
 * Pendências de vigência Santander (resolução humana) — camada de aplicação sobre o backend já testado.
 * SEPARADA das pendências de itens. Nada de conta, hash de documento ou JSON sai daqui: extratos por ordinal
 * de grupo (e1, e2…), grupo por ano-mês-n, impressão opaca (32 hex do estado; o servidor compara com o
 * estado ATUAL dentro da transação). Filtro desligado: nenhum total é alterado por nada disto.
 */

const LIMITE_DIAS = 10
const LIMITE_ITENS_POR_DIA = 12
const PADRAO_GRUPO = /^(\d{4})-(\d{1,2})-(\d{1,2})$/
const PADRAO_IMPRESSAO = /^[0-9a-f]{32}$/
const PADRAO_EXTRATO = /^e([1-9]\d{0,2})$/

export class EntradaVigenciaSantanderInvalidaError extends Error {}

interface LinhaGrupo {
  documento_fisico_id: string
  conta_id: string
  competencia_ano: number
  competencia_mes: number
  estado: string
  dias_saldos_json: string
  resumo_dias_json: string
  resumo_dias_disponivel: number
  lancamentos_quantidade: number
  criado_em: string
  nome_arquivo_original: string | null
  doc_criado_em: string
}

async function carregarLinhas(db: Kysely<Database>): Promise<LinhaGrupo[]> {
  const linhas = (await db
    .selectFrom('extrato_santander_escopo as es')
    .innerJoin('documento_fisico as df', 'df.id', 'es.documento_fisico_id')
    .select([
      'es.documento_fisico_id',
      'es.conta_id',
      'es.competencia_ano',
      'es.competencia_mes',
      'es.estado',
      'es.dias_saldos_json',
      'es.resumo_dias_json',
      'es.resumo_dias_disponivel',
      'es.lancamentos_quantidade',
      'es.criado_em',
      'df.nome_arquivo_original',
      'df.criado_em as doc_criado_em'
    ])
    .execute()) as LinhaGrupo[]
  const provas = await escoposConferidos(db, 'santander')
  for (const l of linhas) {
    l.conta_id = (await grupoDocumental(db, 'santander', l.conta_id)).sort()[0]!
    const p = provas.get(l.documento_fisico_id)
    if (p) { l.resumo_dias_json = JSON.stringify(p.resumoDias); l.lancamentos_quantidade = p.lancamentos.quantidade }
  }
  return linhas
}

/** Ordem canônica dos extratos de um grupo: importação (mais antigo primeiro), desempate pelo id. */
function ordenarExtratos(linhas: LinhaGrupo[]): LinhaGrupo[] {
  return [...linhas].sort((a, b) => a.doc_criado_em.localeCompare(b.doc_criado_em) || a.documento_fisico_id.localeCompare(b.documento_fisico_id))
}

interface GrupoInterno {
  token: string
  ref: ReferenciaGrupoVigenciaSantander
  linhas: LinhaGrupo[]
}

/** Agrupa por conta+mês; o token é `ano-mês-n` (n = posição da conta entre as contas do mês, ordenadas). */
function agrupar(linhas: LinhaGrupo[]): GrupoInterno[] {
  const porMes = new Map<string, Map<string, LinhaGrupo[]>>()
  for (const l of linhas) {
    const chaveMes = `${l.competencia_ano}-${l.competencia_mes}`
    const contas = porMes.get(chaveMes) ?? new Map<string, LinhaGrupo[]>()
    contas.set(l.conta_id, [...(contas.get(l.conta_id) ?? []), l])
    porMes.set(chaveMes, contas)
  }
  const grupos: GrupoInterno[] = []
  for (const [chaveMes, contas] of porMes) {
    const [ano, mes] = chaveMes.split('-').map(Number) as [number, number]
    ;[...contas.keys()].sort().forEach((contaId, i) => {
      grupos.push({ token: `${ano}-${mes}-${i + 1}`, ref: { contaId, ano, mes }, linhas: ordenarExtratos(contas.get(contaId)!) })
    })
  }
  return grupos.sort((a, b) => a.ref.ano - b.ref.ano || a.ref.mes - b.ref.mes || a.token.localeCompare(b.token))
}

const ultimoDia = (dias: readonly string[]): string | null => (dias.length === 0 ? null : dias.reduce((a, b) => (a > b ? a : b)))

function diasDivergentes(linhas: LinhaGrupo[]): string[] {
  const docs = linhas.map((l) => ({ ultimo: ultimoDia(JSON.parse(l.dias_saldos_json) as string[]), dias: new Map((JSON.parse(l.resumo_dias_json) as ResumoDiaVigencia[]).map((d) => [d.data, d])) }))
  const datas = [...new Set(docs.flatMap((d) => [...d.dias.keys()]))].sort()
  const resultado: string[] = []
  for (const data of datas) {
    const cobrem = docs.filter((d) => d.ultimo === null || data <= d.ultimo)
    const chaves = new Set(cobrem.map((d) => JSON.stringify(d.dias.get(data) ? [d.dias.get(data)!.quantidade, d.dias.get(data)!.liquidoCentavos, d.dias.get(data)!.digest] : [0, 0, ''])))
    if (cobrem.length >= 2 && chaves.size > 1) resultado.push(data)
  }
  return resultado
}

interface RegistroSimples {
  data: string
  descricao: string
  complemento: string
  centavos: number
}

async function registrosDoDocumento(db: Kysely<Database>, documentoFisicoId: string): Promise<RegistroSimples[]> {
  const linhas = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select('re.payload_json as payload')
    .where('dp.documento_fisico_id', '=', documentoFisicoId)
    .where('dp.formato', '=', 'santander')
    .where('re.tipo', '=', 'santander-conta-corrente')
    .execute()
  return linhas.map((l) => {
    const p = JSON.parse(l.payload) as { dataLancamento: string; descricaoLancamento: string; complemento: string | null; valorNormalizado: number }
    return { data: p.dataLancamento, descricao: p.descricaoLancamento, complemento: p.complemento ?? '', centavos: Math.round(p.valorNormalizado * 100) }
  })
}

async function detalharDias(db: Kysely<Database>, linhas: LinhaGrupo[], datas: string[]): Promise<DiaDivergenteVigenciaSantanderIpc[]> {
  const registros = await Promise.all(linhas.map((l) => registrosDoDocumento(db, l.documento_fisico_id)))
  const resumos = linhas.map((l) => new Map((JSON.parse(l.resumo_dias_json) as ResumoDiaVigencia[]).map((d) => [d.data, d])))
  return datas.map((data) => {
    const contagens = new Map<string, { descricao: string; centavos: number; por: number[] }>()
    registros.forEach((regs, i) => {
      for (const r of regs.filter((x) => x.data === data)) {
        const chave = `${r.descricao}|${r.complemento}|${r.centavos}`
        const atual = contagens.get(chave) ?? { descricao: r.descricao, centavos: r.centavos, por: linhas.map(() => 0) }
        atual.por[i]! += 1
        contagens.set(chave, atual)
      }
    })
    const diferentes = [...contagens.values()].filter((c) => new Set(c.por).size > 1)
    return {
      data,
      porExtrato: linhas.map((_, i) => ({ ref: `e${i + 1}`, movimentacoes: resumos[i]!.get(data)?.quantidade ?? 0, liquido: formatarDinheiro({ centavos: resumos[i]!.get(data)?.liquidoCentavos ?? 0 }) })),
      itens: diferentes.slice(0, LIMITE_ITENS_POR_DIA).map((c) => ({
        descricao: c.descricao,
        valor: formatarDinheiro({ centavos: c.centavos }),
        porExtrato: c.por.map((quantidade, i) => ({ ref: `e${i + 1}`, quantidade }))
      })),
      itensTruncados: diferentes.length > LIMITE_ITENS_POR_DIA
    }
  })
}

export async function obterPendenciasVigenciaSantander(db: Kysely<Database>, filtroAtivo: boolean, santanderIndeterminado: boolean): Promise<PendenciasVigenciaSantanderIpc> {
  try {
    const grupos = agrupar(await carregarLinhas(db)).filter((g) => g.linhas.length >= 2)
    if (grupos.length === 0) return { estado: 'ok', grupos: [], filtroAtivo, santanderIndeterminado }
    const manuais = await contarDecisoesManuaisPorDocumentoSantander(db)
    const naoReconhecidas = new Map((await listarCorrecoesNaoReconhecidasSantander(db)).map((c) => [c.documentoFisicoId, c.naoReconhecidas]))
    const saida: GrupoVigenciaSantanderIpc[] = []
    for (const g of grupos) {
      const consulta = await consultarGrupoVigenciaSantander(db, g.ref)
      const ativa = consulta.decisoes.find((d) => d.aplicavel) ?? null
      const ultima = consulta.decisoes.length > 0 ? consulta.decisoes[consulta.decisoes.length - 1]! : null
      const invalidada = ultima?.estado === 'invalidada'
      const emConflito = g.linhas.some((l) => l.estado === 'conflito')
      const pendentes = g.linhas.reduce((soma, l) => soma + (naoReconhecidas.get(l.documento_fisico_id) ?? 0), 0)
      if (!emConflito && pendentes === 0 && ativa === null) continue // nada a decidir

      const docs: DocumentoParaVigencia[] = g.linhas.map((l) => ({
        documentoFisicoId: l.documento_fisico_id,
        diasTabelaSaldos: JSON.parse(l.dias_saldos_json) as string[],
        resumoDias: JSON.parse(l.resumo_dias_json) as ResumoDiaVigencia[],
        resumoDisponivel: l.resumo_dias_disponivel === 1
      }))
      const todosAvaliaveis = docs.every((d) => d.resumoDisponivel)
      const extratos: ExtratoVigenciaSantanderIpc[] = g.linhas.map((l, i) => {
        const el = todosAvaliaveis ? avaliarElegibilidadeEscolhaSantander(docs, l.documento_fisico_id, manuais) : null
        return {
          ref: `e${i + 1}`,
          rotulo: `Extrato ${i + 1}`,
          nomeArquivo: l.nome_arquivo_original,
          importadoEm: l.doc_criado_em,
          movimentacoes: l.lancamentos_quantidade,
          coberturaAte: ultimoDia(JSON.parse(l.dias_saldos_json) as string[]),
          estado: l.estado as ExtratoVigenciaSantanderIpc['estado'],
          correcoesManuais: manuais.get(l.documento_fisico_id) ?? 0,
          podeSerEscolhido: el !== null && el.elegivel,
          ...(el === null ? { motivoNaoEscolhido: 'nao-avaliado' as const } : el.elegivel ? {} : { motivoNaoEscolhido: 'menor-cobertura' as const })
        }
      })
      const datas = todosAvaliaveis ? diasDivergentes(g.linhas) : []
      const refDe = (id: string | null) => {
        const i = g.linhas.findIndex((l) => l.documento_fisico_id === id)
        return i < 0 ? null : `e${i + 1}`
      }
      saida.push({
        grupo: g.token,
        ano: g.ref.ano,
        mes: g.ref.mes,
        estado: emConflito ? 'em-conflito' : pendentes > 0 ? 'correcoes-inativas' : 'decidido',
        impressao: consulta.impressao.slice(0, 32),
        extratos,
        diasDivergentes: await detalharDias(db, g.linhas, datas.slice(0, LIMITE_DIAS)),
        totalDiasDivergentes: datas.length,
        decisaoAtiva: ativa ? { id: ativa.id, tipo: ativa.tipo as 'escolher-documento' | 'reconhecer-correcoes-inativas', ref: refDe(ativa.documentoEscolhidoId) } : null,
        decisaoInvalidadaPorNovoExtrato: invalidada,
        correcoesNaoReconhecidas: pendentes
      })
    }
    return { estado: 'ok', grupos: saida, filtroAtivo, santanderIndeterminado }
  } catch {
    console.error('[aureon] não foi possível ler as pendências de vigência Santander.')
    return { estado: 'erro' } // falha de leitura NUNCA vira "nenhuma pendência"
  }
}

// --- fronteira de IPC: validação dos argumentos -------------------------------------------------

function textoObjeto(bruto: unknown): Record<string, unknown> {
  if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) throw new EntradaVigenciaSantanderInvalidaError('payload')
  return bruto as Record<string, unknown>
}
function validarGrupo(v: unknown): string {
  if (typeof v !== 'string' || !PADRAO_GRUPO.test(v)) throw new EntradaVigenciaSantanderInvalidaError('grupo')
  return v
}
function validarImpressao(v: unknown): string {
  if (typeof v !== 'string' || !PADRAO_IMPRESSAO.test(v)) throw new EntradaVigenciaSantanderInvalidaError('impressao')
  return v
}
function validarExtrato(v: unknown): string {
  if (typeof v !== 'string' || !PADRAO_EXTRATO.test(v)) throw new EntradaVigenciaSantanderInvalidaError('extrato')
  return v
}
function validarReconhecidas(v: unknown): Record<string, number> {
  const o = textoObjeto(v)
  const saida: Record<string, number> = {}
  for (const [k, n] of Object.entries(o)) {
    if (!PADRAO_EXTRATO.test(k) || typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 1_000_000) throw new EntradaVigenciaSantanderInvalidaError('correcoesReconhecidas')
    // Contagem ZERO não é reconhecimento: não há correção a reconhecer. Descartada — nunca exigida nem contada.
    if (n > 0) saida[k] = n
  }
  return saida
}

export function validarAplicarVigenciaSantanderInput(bruto: unknown): AplicarVigenciaSantanderInput {
  const o = textoObjeto(bruto)
  if (o['tipo'] === 'escolher') {
    return { tipo: 'escolher', grupo: validarGrupo(o['grupo']), impressao: validarImpressao(o['impressao']), extrato: validarExtrato(o['extrato']), correcoesReconhecidas: validarReconhecidas(o['correcoesReconhecidas']) }
  }
  if (o['tipo'] === 'reconhecer') {
    return { tipo: 'reconhecer', grupo: validarGrupo(o['grupo']), impressao: validarImpressao(o['impressao']), correcoesReconhecidas: validarReconhecidas(o['correcoesReconhecidas']) }
  }
  throw new EntradaVigenciaSantanderInvalidaError('tipo')
}

export function validarRevogarVigenciaSantanderInput(bruto: unknown): RevogarVigenciaSantanderInput {
  const o = textoObjeto(bruto)
  const decisao = o['decisao']
  if (typeof decisao !== 'number' || !Number.isInteger(decisao) || decisao < 1) throw new EntradaVigenciaSantanderInvalidaError('decisao')
  return { grupo: validarGrupo(o['grupo']), impressao: validarImpressao(o['impressao']), decisao }
}

const MENSAGENS: Record<CodigoRecusaDecisaoVigenciaSantander, { mensagem: string; revisao: boolean }> = {
  'estado-antigo': { mensagem: 'Os extratos deste mês mudaram desde que você abriu esta decisão. Revise as informações e decida de novo.', revisao: true },
  'grupo-inexistente': { mensagem: 'Este grupo de extratos não existe mais. Atualize a tela.', revisao: true },
  'grupo-com-documento-nao-avaliavel': { mensagem: 'Há um extrato deste mês que ainda não pôde ser avaliado. Ele precisa ser reprocessado antes da decisão.', revisao: false },
  'grupo-sem-escolha': { mensagem: 'Há só um extrato neste mês: não há o que escolher.', revisao: true },
  'documento-fora-do-grupo': { mensagem: 'O extrato escolhido não faz parte deste grupo. Atualize a tela.', revisao: true },
  'menor-cobertura': { mensagem: 'Este extrato cobre menos dias que outro e tiraria movimentos dos totais. Escolha o de maior cobertura.', revisao: false },
  'reconhecimento-obrigatorio': { mensagem: 'Confirme que entende que as correções listadas ficarão inativas.', revisao: false },
  'reconhecimento-divergente': { mensagem: 'As correções mudaram desde que você abriu esta decisão. Revise e confirme de novo.', revisao: true },
  'ja-decidido-por-escolha': { mensagem: 'Já existe uma escolha ativa para este mês. Altere ou revogue essa escolha.', revisao: true },
  'sem-vigente-definido': { mensagem: 'Este mês ainda não tem extrato em uso definido. Escolha um extrato.', revisao: true },
  'sem-correcoes-a-reconhecer': { mensagem: 'Não há correções a reconhecer neste mês. Atualize a tela.', revisao: true },
  'decisao-inexistente': { mensagem: 'Esta decisão não existe mais. Atualize a tela.', revisao: true },
  'decisao-nao-ativa': { mensagem: 'Esta decisão já não está ativa (por exemplo, chegou um extrato novo). Revise o mês.', revisao: true }
}

/** Resolve `grupo` e ordinais para referências reais, sempre a partir do estado ATUAL. */
async function resolverGrupo(db: Kysely<Database>, token: string): Promise<GrupoInterno> {
  const g = agrupar(await carregarLinhas(db)).find((x) => x.token === token)
  if (!g) throw new DecisaoVigenciaSantanderRecusadaError('grupo-inexistente')
  return g
}

function ordinalParaDocumento(g: GrupoInterno, ref: string): string {
  const i = Number(PADRAO_EXTRATO.exec(ref)![1]) - 1
  const l = g.linhas[i]
  if (!l) throw new DecisaoVigenciaSantanderRecusadaError('documento-fora-do-grupo')
  return l.documento_fisico_id
}

function recusa(codigo: CodigoRecusaDecisaoVigenciaSantander): ResultadoVigenciaSantanderIpc {
  const m = MENSAGENS[codigo]
  return { resultado: 'recusado', motivo: codigo === 'estado-antigo' ? 'estado-antigo' : 'recusada', mensagem: m.mensagem, requerRevisao: m.revisao }
}

export async function aplicarVigenciaSantander(db: Kysely<Database>, input: AplicarVigenciaSantanderInput): Promise<ResultadoVigenciaSantanderIpc> {
  try {
    const g = await resolverGrupo(db, input.grupo)
    const reconhecidas: Record<string, number> = {}
    for (const [ref, n] of Object.entries(input.correcoesReconhecidas)) reconhecidas[ordinalParaDocumento(g, ref)] = n
    const impressaoEsperada = input.impressao
    const r =
      input.tipo === 'escolher'
        ? await aplicarEscolhaVigenciaSantander(db, { referencia: g.ref, impressaoEsperada, documentoEscolhidoId: ordinalParaDocumento(g, input.extrato), correcoesReconhecidas: reconhecidas })
        : await reconhecerCorrecoesInativasVigenciaSantander(db, { referencia: g.ref, impressaoEsperada, correcoesReconhecidas: reconhecidas })
    return { resultado: r.reaproveitado ? 'reaproveitado' : 'aplicado' }
  } catch (erro) {
    if (erro instanceof DecisaoVigenciaSantanderRecusadaError) return recusa(erro.codigo)
    console.error('[aureon] falha ao aplicar decisão de vigência Santander.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível registrar a decisão. Nada foi alterado. Tente de novo.', requerRevisao: true }
  }
}

export async function revogarVigenciaSantander(db: Kysely<Database>, input: RevogarVigenciaSantanderInput): Promise<ResultadoVigenciaSantanderIpc> {
  try {
    const g = await resolverGrupo(db, input.grupo)
    const doGrupo = await db
      .selectFrom('vigencia_santander_decisao')
      .select('id')
      .where('id', '=', input.decisao)
      .where('conta_id', 'in', await grupoDocumental(db, 'santander', g.ref.contaId))
      .where('competencia_ano', '=', g.ref.ano)
      .where('competencia_mes', '=', g.ref.mes)
      .executeTakeFirst()
    if (!doGrupo) throw new DecisaoVigenciaSantanderRecusadaError('decisao-inexistente')
    const r = await revogarDecisaoVigenciaSantander(db, { decisaoId: input.decisao, impressaoEsperada: input.impressao })
    return { resultado: r.reaproveitado ? 'reaproveitado' : 'aplicado' }
  } catch (erro) {
    if (erro instanceof DecisaoVigenciaSantanderRecusadaError) return recusa(erro.codigo)
    console.error('[aureon] falha ao revogar decisão de vigência Santander.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível revogar a decisão. Nada foi alterado. Tente de novo.', requerRevisao: true }
  }
}
