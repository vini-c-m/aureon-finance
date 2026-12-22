import { createHash } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import { avaliarElegibilidadeEscolhaFatura } from '../domain/decisao-fatura.js'
import { escolherVigenteAutomaticoDeVersoes, sugerirMesPorSequenciaItau } from '../domain/escopo-fatura.js'
import { contarDecisoesManuaisPorDocumentoFatura, listarDocumentosFaturaSemEscopo } from '../persistence/repositorio-escopo-fatura.js'
import {
  aplicarEscolhaFatura,
  consultarGrupoFatura,
  DecisaoFaturaRecusadaError,
  listarGruposFatura,
  revogarDecisaoFatura,
  type CodigoRecusaDecisaoFatura,
  type ReferenciaGrupoFatura
} from '../persistence/repositorio-decisao-fatura.js'
import { avaliarVigenciaItau } from '../persistence/repositorio-vigencia-itau.js'
import { listarCorrespondenciasOcr } from './correspondencia-fatura-ocr-pendencias.js'
import { refDocumento } from './ref-documento.js'
import type {
  PeriodoIpc,
  AplicarFaturaItauInput,
  DocumentoFaturaItauIpc,
  DocumentoSemResolucaoFaturaItauIpc,
  EstadoGrupoFaturaItauIpc,
  GrupoFaturaItauIpc,
  MotivoSemResolucaoFaturaItauIpc,
  PendenciasFaturasItauIpc,
  ResultadoFaturaItauIpc,
  RevogarFaturaItauInput
} from './ipc-contract.js'

/**
 * Pendências de resolução de faturas Itaú (escolha humana) — camada de aplicação sobre o backend já testado. SEPARADA das
 * pendências de itens e das de vigência Santander. Nada de cartão, identidade, hash de documento, conteúdo de item ou JSON sai
 * daqui: grupo por token opaco (`f` + 24 hex derivado, sem revelar a identidade), documentos por ordinal (d1…), impressão opaca
 * (32 hex do estado; o servidor compara com o estado ATUAL dentro da transação). Nenhum filtro é aplicado e nenhum número muda.
 * Documentos sem escopo, `bloqueado` ou `indeterminado` (inclusive dígitos parciais colidentes) ficam FORA da escolha e são
 * apresentados como pendência indeterminada, com a evidência que falta.
 */

const PADRAO_GRUPO = /^f[0-9a-f]{24}$/
const PADRAO_IMPRESSAO = /^[0-9a-f]{32}$/
const PADRAO_DOCUMENTO = /^d([1-9]\d{0,2})$/

export class EntradaFaturaItauInvalidaError extends Error {}

const tokenDoGrupo = (ref: ReferenciaGrupoFatura) => 'f' + createHash('sha256').update(`${ref.instituicao}|${ref.identidadeId}|${ref.periodoReferencia}`).digest('hex').slice(0, 24)

interface MetaDocumento {
  nomeArquivo: string | null
  importadoEm: string
}

async function metaDocumentos(db: Kysely<Database>): Promise<Map<string, MetaDocumento>> {
  const linhas = await db.selectFrom('documento_fisico').select(['id', 'nome_arquivo_original', 'criado_em']).execute()
  return new Map(linhas.map((l) => [l.id, { nomeArquivo: l.nome_arquivo_original, importadoEm: l.criado_em }]))
}

const MOTIVOS_SEM_RESOLUCAO: readonly MotivoSemResolucaoFaturaItauIpc[] = ['periodo-ausente', 'identidade-ausente', 'identidade-colidente', 'identidade-insuficiente']

class FaturaItauRepetida extends Error {}

/**
 * A pessoa informa o mês de uma fatura cujo documento não prova o vencimento. Documento com vencimento lido ou bloqueado por datas contraditórias não aceita.
 * Na mesma transação confere que a fatura passou a valer: se ela parece repetir outra fatura vigente do mês (`possivelMesmaFaturaItau`), é possível reemissão e nada é gravado.
 */
export async function informarMesFaturaItau(db: Kysely<Database>, documentoRef: string, periodo: PeriodoIpc, agora: Date = new Date()): Promise<{ aplicado: boolean; motivo?: 'possivel-mesma-fatura' | 'nao-elegivel' }> {
  const candidatos = await db.selectFrom('fatura_escopo').select(['documento_fisico_id as id', 'estado', 'motivo_estado as motivo', 'periodo_referencia as ref']).where('instituicao', '=', 'itau').execute()
  const alvo = candidatos.find((c) => refDocumento(c.id) === documentoRef)
  if (!alvo || alvo.ref !== null || alvo.estado !== 'indeterminado' || alvo.motivo !== 'periodo-ausente') return { aplicado: false, motivo: 'nao-elegivel' }
  try {
    await db.transaction().execute(async (trx) => {
      await trx
        .insertInto('itau_mes_informado')
        .values({ documento_fisico_id: alvo.id, ano: periodo.ano, mes: periodo.mes, informado_em: agora.toISOString() })
        .onConflict((oc) => oc.column('documento_fisico_id').doUpdateSet({ ano: periodo.ano, mes: periodo.mes, informado_em: agora.toISOString() }))
        .execute()
      if (!(await avaliarVigenciaItau(trx)).documentosVigentes.has(alvo.id)) throw new FaturaItauRepetida()
    })
  } catch (e) {
    if (e instanceof FaturaItauRepetida) return { aplicado: false, motivo: 'possivel-mesma-fatura' }
    throw e
  }
  return { aplicado: true }
}

export async function obterPendenciasFaturasItau(db: Kysely<Database>, filtroAtivo: boolean, itauIndeterminado: boolean): Promise<PendenciasFaturasItauIpc> {
  try {
    const meta = await metaDocumentos(db)
    const manuais = await contarDecisoesManuaisPorDocumentoFatura(db)
    const grupos: GrupoFaturaItauIpc[] = []
    const semResolucao: DocumentoSemResolucaoFaturaItauIpc[] = []
    const idsEmGrupoResolvivel = new Set<string>()

    for (const ref of await listarGruposFatura(db)) {
      const consulta = await consultarGrupoFatura(db, ref)
      const docs = consulta.documentos
      const todosAvaliados = docs.every((d) => d.estado === 'equivalente' || d.estado === 'conteudo-distinto' || d.estado === 'conflito')
      if (!todosAvaliados) continue // indeterminado (colisão/insuficiência): vai para `semResolucao`, nunca é escolhido
      for (const d of docs) idsEmGrupoResolvivel.add(d.documentoFisicoId)
      const ativa = consulta.decisoes.find((d) => d.aplicavel) ?? null
      const ultima = consulta.decisoes.length > 0 ? consulta.decisoes[consulta.decisoes.length - 1]! : null
      // Versões idênticas ou contidas resolvem sozinhas (vigente automático): não há o que a pessoa decidir, o grupo não é pendência.
      if (ativa === null && escolherVigenteAutomaticoDeVersoes(docs) !== null) continue
      const invalidada = ativa === null && ultima?.estado === 'invalidada'
      const estadoAvaliacao: EstadoGrupoFaturaItauIpc = docs.some((d) => d.estado === 'conflito') ? 'em-conflito' : docs.some((d) => d.estado === 'conteudo-distinto') ? 'conteudo-distinto' : 'equivalentes'
      const paraEscolha = docs.map((d) => ({ documentoFisicoId: d.documentoFisicoId, estado: d.estado, itensDigests: d.itensDigests }))
      const documentos: DocumentoFaturaItauIpc[] = docs.map((d, i) => {
        const el = avaliarElegibilidadeEscolhaFatura(paraEscolha, d.documentoFisicoId)
        const m = meta.get(d.documentoFisicoId)
        return {
          ref: `d${i + 1}`,
          rotulo: `Fatura ${i + 1}`,
          nomeArquivo: m?.nomeArquivo ?? null,
          importadoEm: m?.importadoEm ?? '',
          itens: d.itensQuantidade,
          total: formatarDinheiro({ centavos: d.itensTotalCentavos }),
          emissaoDeclarada: d.emissaoDeclarada,
          estado: d.estado as 'equivalente' | 'conteudo-distinto' | 'conflito',
          correcoesManuais: d.correcoesManuais,
          podeSerEscolhido: el.elegivel,
          ...(el.elegivel ? {} : { motivoNaoEscolhido: 'menor-conteudo' as const })
        }
      })
      const refDe = (id: string | null) => {
        const i = docs.findIndex((d) => d.documentoFisicoId === id)
        return i < 0 ? null : `d${i + 1}`
      }
      grupos.push({
        grupo: tokenDoGrupo(ref),
        vencimento: ref.periodoReferencia,
        estado: ativa ? 'decidido' : invalidada ? 'escolha-invalidada' : estadoAvaliacao,
        impressao: consulta.impressao.slice(0, 32),
        documentos,
        decisaoAtiva: ativa ? { id: ativa.id, ref: refDe(ativa.documentoEscolhidoId) } : null,
        decisaoInvalidadaPorNovoDocumento: invalidada,
        correcoesEmDocumentosNaoEscolhidos: ativa ? docs.filter((d) => d.documentoFisicoId !== ativa.documentoEscolhidoId).reduce((s, d) => s + d.correcoesManuais, 0) : null
      })
    }

    // Documentos Itaú FORA da escolha: sem escopo, bloqueados, indeterminados (período/identidade ausentes, colisão, insuficiência).
    const escopos = await db
      .selectFrom('fatura_escopo')
      .select(['documento_fisico_id', 'estado', 'motivo_estado', 'periodo_referencia', 'itens_quantidade', 'identidade_id', 'emissao_declarada'])
      .where('instituicao', '=', 'itau')
      .where('estado', 'in', ['bloqueado', 'indeterminado'])
      .orderBy('documento_fisico_id')
      .execute()
    const fora: Omit<DocumentoSemResolucaoFaturaItauIpc, 'ref'>[] = []
    const informados = new Map((await db.selectFrom('itau_mes_informado').selectAll().execute()).map((i) => [i.documento_fisico_id, { ano: i.ano, mes: i.mes }]))
    const vigentes = informados.size > 0 ? (await avaliarVigenciaItau(db)).documentosVigentes : new Set<string>()
    // Meses já conhecidos de cada cartão (vencimento lido ou mês confirmado pela pessoa) e quantas faturas dele ainda esperam o mês.
    const doCartao = await db.selectFrom('fatura_escopo').select(['documento_fisico_id', 'identidade_id', 'periodo_referencia', 'motivo_estado']).where('instituicao', '=', 'itau').where('identidade_id', 'is not', null).execute()
    const sugerir = (identidade: string | null, emissao: string | null) => {
      if (identidade === null) return null
      const irmas = doCartao.filter((d) => d.identidade_id === identidade)
      if (irmas.filter((d) => d.periodo_referencia === null && d.motivo_estado === 'periodo-ausente' && !informados.has(d.documento_fisico_id)).length !== 1) return null
      const mesesConhecidos = irmas.flatMap((d) => {
        if (d.periodo_referencia !== null) return [{ ano: Number(d.periodo_referencia.slice(0, 4)), mes: Number(d.periodo_referencia.slice(5, 7)) }]
        const i = informados.get(d.documento_fisico_id)
        return i ? [i] : []
      })
      return sugerirMesPorSequenciaItau({ mesesConhecidos, emissaoDeclarada: emissao })
    }
    for (const e of escopos) {
      if (idsEmGrupoResolvivel.has(e.documento_fisico_id)) continue
      const m = meta.get(e.documento_fisico_id)
      const motivo: MotivoSemResolucaoFaturaItauIpc = e.estado === 'bloqueado' ? 'bloqueado' : (MOTIVOS_SEM_RESOLUCAO as readonly string[]).includes(e.motivo_estado ?? '') ? (e.motivo_estado as MotivoSemResolucaoFaturaItauIpc) : 'periodo-ausente'
      const informado = informados.get(e.documento_fisico_id)
      const sugerido = motivo === 'periodo-ausente' && e.periodo_referencia === null && !informado ? sugerir(e.identidade_id, e.emissao_declarada) : null
      fora.push({
        nomeArquivo: m?.nomeArquivo ?? null,
        importadoEm: m?.importadoEm ?? '',
        motivo,
        vencimento: e.periodo_referencia,
        itens: e.itens_quantidade,
        correcoesManuais: manuais.get(e.documento_fisico_id) ?? 0,
        ...(motivo === 'periodo-ausente' && e.periodo_referencia === null ? { documentoRef: refDocumento(e.documento_fisico_id) } : {}),
        ...(sugerido ? { mesSugerido: sugerido } : {}),
        ...(informado && vigentes.has(e.documento_fisico_id) ? { mesInformado: informado } : {})
      })
    }
    for (const d of (await listarDocumentosFaturaSemEscopo(db)).filter((x) => x.instituicao === 'itau')) {
      const m = meta.get(d.documentoFisicoId)
      fora.push({ nomeArquivo: m?.nomeArquivo ?? null, importadoEm: m?.importadoEm ?? '', motivo: 'sem-escopo', vencimento: null, itens: null, correcoesManuais: manuais.get(d.documentoFisicoId) ?? 0 })
    }
    fora.forEach((d, i) => semResolucao.push({ ref: `s${i + 1}`, ...d }))
    const correspondenciasOcr = await listarCorrespondenciasOcr(db)
    return { estado: 'ok', grupos, semResolucao, correspondenciasOcr, filtroAtivo, itauIndeterminado }
  } catch {
    console.error('[aureon] não foi possível ler as pendências de faturas Itaú.')
    return { estado: 'erro' } // falha de leitura NUNCA vira "nenhuma pendência"
  }
}

// --- fronteira de IPC: validação dos argumentos -------------------------------------------------

function objeto(bruto: unknown): Record<string, unknown> {
  if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) throw new EntradaFaturaItauInvalidaError('payload')
  return bruto as Record<string, unknown>
}
function validarGrupo(v: unknown): string {
  if (typeof v !== 'string' || !PADRAO_GRUPO.test(v)) throw new EntradaFaturaItauInvalidaError('grupo')
  return v
}
function validarImpressao(v: unknown): string {
  if (typeof v !== 'string' || !PADRAO_IMPRESSAO.test(v)) throw new EntradaFaturaItauInvalidaError('impressao')
  return v
}
function validarDocumento(v: unknown): string {
  if (typeof v !== 'string' || !PADRAO_DOCUMENTO.test(v)) throw new EntradaFaturaItauInvalidaError('documento')
  return v
}
function validarReconhecidas(v: unknown): Record<string, number> {
  const o = objeto(v)
  const saida: Record<string, number> = {}
  for (const [k, n] of Object.entries(o)) {
    if (!PADRAO_DOCUMENTO.test(k) || typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 1_000_000) throw new EntradaFaturaItauInvalidaError('correcoesReconhecidas')
    if (n > 0) saida[k] = n // contagem ZERO não é reconhecimento
  }
  return saida
}

export function validarAplicarFaturaItauInput(bruto: unknown): AplicarFaturaItauInput {
  const o = objeto(bruto)
  return { grupo: validarGrupo(o['grupo']), impressao: validarImpressao(o['impressao']), documento: validarDocumento(o['documento']), correcoesReconhecidas: validarReconhecidas(o['correcoesReconhecidas']) }
}

export function validarRevogarFaturaItauInput(bruto: unknown): RevogarFaturaItauInput {
  const o = objeto(bruto)
  const decisao = o['decisao']
  if (typeof decisao !== 'number' || !Number.isInteger(decisao) || decisao < 1) throw new EntradaFaturaItauInvalidaError('decisao')
  return { grupo: validarGrupo(o['grupo']), impressao: validarImpressao(o['impressao']), decisao }
}

const MENSAGENS: Record<CodigoRecusaDecisaoFatura, { mensagem: string; revisao: boolean }> = {
  'estado-antigo': { mensagem: 'As faturas deste vencimento mudaram desde que você abriu esta decisão. Revise as informações e decida de novo.', revisao: true },
  'grupo-inexistente': { mensagem: 'Este grupo de faturas não existe mais. Atualize a tela.', revisao: true },
  'grupo-sem-escolha': { mensagem: 'Há só uma fatura neste vencimento: não há o que escolher.', revisao: true },
  'grupo-indeterminado': { mensagem: 'Há uma fatura deste grupo cuja identidade não é comprovada. O grupo não pode ser resolvido até haver evidência suficiente.', revisao: true },
  'documento-fora-do-grupo': { mensagem: 'A fatura escolhida não faz parte deste grupo. Atualize a tela.', revisao: true },
  'menor-conteudo': { mensagem: 'Esta fatura tem menos lançamentos que outra do grupo e tiraria compras dos totais de um futuro filtro. Escolha a de maior conteúdo.', revisao: false },
  'reconhecimento-obrigatorio': { mensagem: 'Confirme que entende que as correções listadas ficarão inativas nas faturas não escolhidas.', revisao: false },
  'reconhecimento-divergente': { mensagem: 'As correções mudaram desde que você abriu esta decisão. Revise e confirme de novo.', revisao: true },
  'decisao-inexistente': { mensagem: 'Esta decisão não existe mais. Atualize a tela.', revisao: true },
  'decisao-nao-ativa': { mensagem: 'Esta decisão já não está ativa (por exemplo, chegou uma fatura nova). Revise o grupo.', revisao: true }
}

function recusa(codigo: CodigoRecusaDecisaoFatura): ResultadoFaturaItauIpc {
  const m = MENSAGENS[codigo]
  return { resultado: 'recusado', motivo: codigo === 'estado-antigo' ? 'estado-antigo' : 'recusada', mensagem: m.mensagem, requerRevisao: m.revisao }
}

/** Resolve o token e os ordinais para referências reais, sempre a partir do estado ATUAL. */
async function resolverGrupo(db: Kysely<Database>, token: string) {
  const ref = (await listarGruposFatura(db)).find((r) => tokenDoGrupo(r) === token)
  if (!ref) throw new DecisaoFaturaRecusadaError('grupo-inexistente')
  return { ref, consulta: await consultarGrupoFatura(db, ref) }
}

function ordinalParaDocumento(ids: readonly string[], ordinal: string): string {
  const id = ids[Number(PADRAO_DOCUMENTO.exec(ordinal)![1]) - 1]
  if (!id) throw new DecisaoFaturaRecusadaError('documento-fora-do-grupo')
  return id
}

export async function aplicarFaturaItau(db: Kysely<Database>, input: AplicarFaturaItauInput): Promise<ResultadoFaturaItauIpc> {
  try {
    const { ref, consulta } = await resolverGrupo(db, input.grupo)
    const ids = consulta.documentos.map((d) => d.documentoFisicoId)
    const reconhecidas: Record<string, number> = {}
    for (const [o, n] of Object.entries(input.correcoesReconhecidas)) reconhecidas[ordinalParaDocumento(ids, o)] = n
    const r = await aplicarEscolhaFatura(db, { referencia: ref, impressaoEsperada: input.impressao, documentoEscolhidoId: ordinalParaDocumento(ids, input.documento), correcoesReconhecidas: reconhecidas })
    return { resultado: r.reaproveitado ? 'reaproveitado' : 'aplicado' }
  } catch (erro) {
    if (erro instanceof DecisaoFaturaRecusadaError) return recusa(erro.codigo)
    console.error('[aureon] falha ao aplicar a escolha de fatura Itaú.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível registrar a decisão. Nada foi alterado. Tente de novo.', requerRevisao: true }
  }
}

export async function revogarFaturaItau(db: Kysely<Database>, input: RevogarFaturaItauInput): Promise<ResultadoFaturaItauIpc> {
  try {
    const { ref } = await resolverGrupo(db, input.grupo)
    const doGrupo = await db
      .selectFrom('fatura_vigencia_decisao')
      .select('id')
      .where('id', '=', input.decisao)
      .where('instituicao', '=', ref.instituicao)
      .where('identidade_id', '=', ref.identidadeId)
      .where('periodo_referencia', '=', ref.periodoReferencia)
      .executeTakeFirst()
    if (!doGrupo) throw new DecisaoFaturaRecusadaError('decisao-inexistente')
    const r = await revogarDecisaoFatura(db, { decisaoId: input.decisao, impressaoEsperada: input.impressao })
    return { resultado: r.reaproveitado ? 'reaproveitado' : 'aplicado' }
  } catch (erro) {
    if (erro instanceof DecisaoFaturaRecusadaError) return recusa(erro.codigo)
    console.error('[aureon] falha ao revogar a escolha de fatura Itaú.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível revogar a decisão. Nada foi alterado. Tente de novo.', requerRevisao: true }
  }
}
