import { coberturaBtg } from './suspensao-btg.js'
import { createHash } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import type { CandidataCorrespondencia } from '../domain/correspondencia-fluxo.js'
import {
  chaveEscopo,
  contasCanonicas,
  NATUREZAS_DECISAO_FLUXO,
  resolverEfeitoNoEscopo,
  validarDecisaoFluxo,
  type CodigoRecusaDecisaoFluxo,
  type NaturezaDecisaoFluxo
} from '../domain/decisao-fluxo.js'
import {
  ChaveSolicitacaoReutilizadaError,
  DecisaoFluxoInexistenteError,
  listarDecisoesDoEscopo,
  listarHistoricoDecisao
} from '../persistence/repositorio-decisao-fluxo.js'
import type { FluxoContaVigente } from '../persistence/repositorio-vigencia-extrato-conta.js'
import { contextoDeEvidencia, decidirFluxo, desfazerDecisao, DecisaoFluxoRecusadaError } from './decisoes-fluxo.js'
import type {
  CandidataFluxoIpc,
  ContaFluxoIpc,
  DecidirFluxoContaInput,
  DesfazerDecisaoFluxoContaInput,
  FluxoRevisaoIpc,
  MotivoRecusaNaturezaFluxoIpc,
  ObterRevisaoFluxosContaInput,
  ResultadoDecisaoFluxoContaIpc,
  RevisaoFluxosContaIpc
} from './ipc-contract.js'

/**
 * Revisão de fluxos da Conta Corrente BTG (camada de UX). Só apresenta a evidência vigente e grava a decisão
 * HUMANA por meio de `decisoes-fluxo`; nada aqui classifica, soma ou publica rentabilidade. O renderer recebe ordinais
 * opacos (`a1` para conta, `f1` para fluxo), nunca conta técnica, hash, referência de documento nem texto de contraparte.
 * Cada decisão carrega a "impressão" do estado que o usuário viu: se a evidência, as candidatas ou a decisão mudaram, o
 * servidor recusa e pede nova revisão (mesmo modelo das pendências de vigência).
 */

const PADRAO_REF_CONTA = /^a([1-9]\d{0,2})$/
const PADRAO_REF_FLUXO = /^f([1-9]\d{0,5})$/
const PADRAO_IMPRESSAO = /^[0-9a-f]{32}$/
const PADRAO_CHAVE = /^[A-Za-z0-9_-]{8,64}$/

/** Só estes meios movem dinheiro entre contas/pessoas e podem ter natureza decidida; fundo e renda fixa são aplicação/resgate do próprio saldo. */
const MEIOS_DECIDIVEIS = new Set(['pix', 'cip', 'transferencia-btg-envio', 'transferencia-btg-recebimento'])

export class EntradaFluxosContaInvalidaError extends Error {}

function refsDeContas(bruto: unknown): string[] {
  if (!Array.isArray(bruto) || bruto.length === 0 || bruto.length > 50) throw new EntradaFluxosContaInvalidaError('escopo')
  const vistos = new Set<string>()
  for (const r of bruto) {
    if (typeof r !== 'string' || !PADRAO_REF_CONTA.test(r) || vistos.has(r)) throw new EntradaFluxosContaInvalidaError('escopo')
    vistos.add(r)
  }
  return [...vistos]
}

const objeto = (bruto: unknown): Record<string, unknown> => {
  if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) throw new EntradaFluxosContaInvalidaError('payload')
  return bruto as Record<string, unknown>
}

export function validarObterRevisaoFluxosContaInput(bruto: unknown): ObterRevisaoFluxosContaInput {
  if (bruto === undefined || bruto === null) return {}
  const o = objeto(bruto)
  if (o['escopo'] === undefined) return {}
  return { escopo: refsDeContas(o['escopo']) }
}

function camposComuns(o: Record<string, unknown>): { fluxoRef: string; escopo: string[]; impressao: string; chaveSolicitacao: string } {
  if (typeof o['fluxoRef'] !== 'string' || !PADRAO_REF_FLUXO.test(o['fluxoRef'])) throw new EntradaFluxosContaInvalidaError('fluxoRef')
  if (typeof o['impressao'] !== 'string' || !PADRAO_IMPRESSAO.test(o['impressao'])) throw new EntradaFluxosContaInvalidaError('impressao')
  if (typeof o['chaveSolicitacao'] !== 'string' || !PADRAO_CHAVE.test(o['chaveSolicitacao'])) throw new EntradaFluxosContaInvalidaError('chaveSolicitacao')
  return { fluxoRef: o['fluxoRef'], escopo: refsDeContas(o['escopo']), impressao: o['impressao'], chaveSolicitacao: o['chaveSolicitacao'] }
}

export function validarDecidirFluxoContaInput(bruto: unknown): DecidirFluxoContaInput {
  const o = objeto(bruto)
  const comuns = camposComuns(o)
  const natureza = o['natureza']
  if (typeof natureza !== 'string' || !(NATUREZAS_DECISAO_FLUXO as readonly string[]).includes(natureza)) throw new EntradaFluxosContaInvalidaError('natureza')
  return { ...comuns, natureza: natureza as DecidirFluxoContaInput['natureza'] }
}

export function validarDesfazerDecisaoFluxoContaInput(bruto: unknown): DesfazerDecisaoFluxoContaInput {
  return camposComuns(objeto(bruto))
}

interface Contexto {
  contasSuspensas: string[]
  referenciasSuspensas: Set<string>
  comprovadosExternos: Set<string>
  comprovadosEntreTitulares: Map<string, { contaContraparteId: string | null }>
  fluxos: FluxoContaVigente[]
  candidatas: CandidataCorrespondencia[]
  contaPorReferencia: Map<string, string>
  contasOrdenadas: string[]
  refPorConta: Map<string, string>
  fluxosDecidiveis: FluxoContaVigente[]
  refPorFluxo: Map<string, string>
  periodos: Map<string, { periodoInicio: string; periodoFim: string }>
}

async function montarContexto(db: Kysely<Database>): Promise<Contexto> {
  const { fluxos, candidatas, contaPorReferencia, contasSuspensas, referenciasSuspensas, comprovadosExternos, comprovadosEntreTitulares } = await contextoDeEvidencia(db)
  const contasOrdenadas = [...new Set(fluxos.map((f) => f.contaId))].sort()
  const refPorConta = new Map(contasOrdenadas.map((c, i) => [c, `a${i + 1}`]))
  const fluxosDecidiveis = fluxos
    .filter((f) => MEIOS_DECIDIVEIS.has(f.meio))
    .sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : a.referencia < b.referencia ? -1 : a.referencia > b.referencia ? 1 : 0))
  const refPorFluxo = new Map(fluxosDecidiveis.map((f, i) => [f.referencia, `f${i + 1}`]))
  const docs = [...new Set(fluxos.map((f) => f.documentoFisicoId))]
  const linhas = docs.length
    ? await db
        .selectFrom('extrato_conta_escopo')
        .select(['documento_fisico_id', 'periodo_inicio', 'periodo_fim'])
        .where('estado', '=', 'vigente')
        .where('documento_fisico_id', 'in', docs)
        .execute()
    : []
  const periodos = new Map(linhas.map((l) => [l.documento_fisico_id, { periodoInicio: l.periodo_inicio, periodoFim: l.periodo_fim }]))
  return { contasSuspensas, referenciasSuspensas, comprovadosExternos, comprovadosEntreTitulares, fluxos, candidatas, contaPorReferencia, contasOrdenadas, refPorConta, fluxosDecidiveis, refPorFluxo, periodos }
}

function escopoParaContas(ctx: Contexto, refs: string[] | undefined): string[] | null {
  if (refs === undefined) return ctx.contasOrdenadas
  const porRef = new Map([...ctx.refPorConta].map(([conta, ref]) => [ref, conta]))
  const contas: string[] = []
  for (const r of refs) {
    const c = porRef.get(r)
    if (c === undefined) return null
    contas.push(c)
  }
  return contasCanonicas(contas)
}

function impressaoDe(ctx: Contexto, f: FluxoContaVigente, escopo: readonly string[], decisao: { natureza: string; estado: string; versao: number } | null, candidatas: CandidataCorrespondencia[]): string {
  const estado = JSON.stringify([f.referencia, ctx.contasSuspensas, [...ctx.referenciasSuspensas].sort(), ctx.contasOrdenadas, chaveEscopo(escopo), decisao, candidatas.map((c) => c.id).sort(), f.valorCentavos, f.data, ctx.comprovadosExternos.has(f.referencia), ctx.comprovadosEntreTitulares.get(f.referencia) ?? null])
  return createHash('sha256').update(estado).digest('hex').slice(0, 32)
}

const candidatasDoFluxo = (ctx: Contexto, f: FluxoContaVigente): CandidataCorrespondencia[] =>
  ctx.candidatas.filter((c) => c.referenciaBtg === f.referencia || c.referenciaContraparte === f.referencia)

function candidataParaIpc(ctx: Contexto, f: FluxoContaVigente, c: CandidataCorrespondencia): CandidataFluxoIpc {
  const ladoBtg = c.referenciaBtg === f.referencia
  if (c.tipo === 'btg-santander') {
    return { tipo: 'btg-santander', confianca: c.confianca, contraparte: 'Lançamento do extrato Santander', alternativasNoOutroLado: c.criterios.alternativasDoLadoContraparte }
  }
  const outra = ladoBtg ? c.referenciaContraparte : c.referenciaBtg
  const contaOutra = ctx.contaPorReferencia.get(outra)
  const ref = contaOutra === undefined ? null : ctx.refPorConta.get(contaOutra)
  return {
    tipo: 'btg-btg',
    confianca: c.confianca,
    contraparte: ref === null || ref === undefined ? 'Outra conta BTG' : `Conta BTG ${ref.slice(1)}`,
    alternativasNoOutroLado: ladoBtg ? c.criterios.alternativasDoLadoContraparte : c.criterios.alternativasDoLadoBtg
  }
}

export async function obterRevisaoFluxosConta(db: Kysely<Database>, entrada: ObterRevisaoFluxosContaInput = {}): Promise<RevisaoFluxosContaIpc> {
  try {
    const ctx = await montarContexto(db)
    const parcial = await coberturaBtg(db, ctx.contasSuspensas)
    const escopo = escopoParaContas(ctx, entrada.escopo)
    if (escopo === null || escopo.length === 0) {
      if (ctx.contasOrdenadas.length === 0 && entrada.escopo === undefined) {
        return { estado: 'ok', ...(parcial ? { coberturaBtg: parcial } : {}), contas: [], escopo: [], fluxos: [], resumo: { total: 0, semDecisao: 0, comDecisao: 0, comprovadosPorDocumentos: 0, naoResolvidos: 0, movimentosDeAplicacao: 0 } }
      }
      return { estado: 'erro' }
    }
    const conjunto = new Set(escopo)
    const decisoes = new Map((await listarDecisoesDoEscopo(db, escopo)).map((d) => [d.fluxoReferencia, d]))

    const contas: ContaFluxoIpc[] = ctx.contasOrdenadas.map((conta) => {
      const doConta = ctx.fluxos.filter((f) => f.contaId === conta)
      const periodos = [...new Set(doConta.map((f) => f.documentoFisicoId))].map((d) => ctx.periodos.get(d)).filter((p): p is NonNullable<typeof p> => p !== undefined)
      const ref = ctx.refPorConta.get(conta) as string
      return {
        ref,
        rotulo: `Conta BTG ${ref.slice(1)}`,
        coberturaInicio: periodos.map((p) => p.periodoInicio).sort()[0] ?? '',
        coberturaFim: periodos.map((p) => p.periodoFim).sort().at(-1) ?? '',
        totalFluxos: doConta.filter((f) => MEIOS_DECIDIVEIS.has(f.meio)).length,
        noEscopo: conjunto.has(conta)
      }
    })

    const fluxos: FluxoRevisaoIpc[] = []
    for (const f of ctx.fluxosDecidiveis.filter((x) => conjunto.has(x.contaId))) {
      const d = decisoes.get(f.referencia) ?? null
      const ativa = d !== null && d.estado === 'ativa' ? d : null
      const natureza = ativa?.natureza ?? null
      const suspenso = ctx.referenciasSuspensas.has(f.referencia)
      const efeito = suspenso ? { efeito: 'nao-resolvido' as const, motivo: 'temporariamente-suspenso' as const } : resolverEfeitoNoEscopo({ fluxo: f, natureza, escopo, candidatas: ctx.candidatas, contaDoFluxoPorReferencia: ctx.contaPorReferencia, comprovadoExterno: ctx.comprovadosExternos.has(f.referencia), comprovadoEntreTitulares: ctx.comprovadosEntreTitulares.get(f.referencia) })
      const cands = candidatasDoFluxo(ctx, f)
      const historico = (await listarHistoricoDecisao(db, f.referencia, escopo)).map((h) => ({
        natureza: h.naturezaNova as FluxoRevisaoIpc['historico'][number]['natureza'],
        estado: h.estadoNovo as 'ativa' | 'revogada',
        alteradoEm: h.alteradoEm
      }))
      const periodo = ctx.periodos.get(f.documentoFisicoId) ?? { periodoInicio: '', periodoFim: '' }
      fluxos.push({
        ref: ctx.refPorFluxo.get(f.referencia) as string,
        conta: `Conta BTG ${(ctx.refPorConta.get(f.contaId) as string).slice(1)}`,
        meio: f.meio,
        data: f.data,
        sentido: f.sentido,
        valorCentavos: f.valorCentavos,
        origem: { periodoInicio: periodo.periodoInicio, periodoFim: periodo.periodoFim, linha: f.provenancia.linha },
        natureza,
        efeito: { tipo: efeito.efeito, motivo: efeito.efeito === 'nao-resolvido' ? efeito.motivo : null },
        candidatas: cands.map((c) => candidataParaIpc(ctx, f, c)),
        opcoes: NATUREZAS_DECISAO_FLUXO.map((n) => {
          const recusa = suspenso ? 'temporariamente-suspenso' : validarDecisaoFluxo({ fluxo: f, natureza: n, escopo, candidatas: ctx.candidatas, contaDoFluxoPorReferencia: ctx.contaPorReferencia })
          return { natureza: n, permitida: recusa === null, motivoRecusa: recusa === null ? null : (recusa as MotivoRecusaNaturezaFluxoIpc) }
        }),
        comprovadoPorDocumentos: ctx.comprovadosExternos.has(f.referencia) || ctx.comprovadosEntreTitulares.has(f.referencia),
        ...(ctx.comprovadosEntreTitulares.has(f.referencia) ? { comprovadoEntreTitulares: true } : {}),
        historico,
        impressao: impressaoDe(ctx, f, escopo, d ? { natureza: d.natureza, estado: d.estado, versao: d.versao } : null, cands)
      })
    }

    const semDecisao = fluxos.filter((x) => x.natureza === null && !x.comprovadoPorDocumentos).length
    const comprovadosPorDocumentos = fluxos.filter((x) => x.natureza === null && x.comprovadoPorDocumentos).length
    return {
      estado: 'ok',
      ...(parcial ? { coberturaBtg: parcial } : {}),
      contas,
      escopo: contas.filter((c) => c.noEscopo).map((c) => c.ref),
      fluxos,
      resumo: {
        total: fluxos.length,
        semDecisao,
        comDecisao: fluxos.filter((x) => x.natureza !== null).length,
        comprovadosPorDocumentos,
        naoResolvidos: fluxos.filter((x) => x.efeito.tipo === 'nao-resolvido').length,
        movimentosDeAplicacao: ctx.fluxos.filter((f) => !MEIOS_DECIDIVEIS.has(f.meio) && conjunto.has(f.contaId)).length
      }
    }
  } catch {
    console.error('[aureon] não foi possível montar a revisão de fluxos da Conta BTG.')
    return { estado: 'erro' } // falha de leitura NUNCA vira "nenhum fluxo"
  }
}

const MENSAGENS_RECUSA: Record<CodigoRecusaDecisaoFluxo | 'fluxo-inexistente-ou-nao-vigente' | 'temporariamente-suspenso', string> = {
  'temporariamente-suspenso': 'A evidência ou sua contraparte está temporariamente suspensa. A decisão anterior foi preservada. Resolva o conflito em Pendências.',
  'escopo-vazio': 'Escolha ao menos uma conta para a seleção. Nada foi alterado.',
  'fluxo-fora-do-escopo': 'Este movimento é de uma conta que não está na seleção escolhida. Nada foi alterado.',
  'natureza-incompativel-com-o-sentido': 'Esta natureza não combina com o sentido do movimento (entrada ou saída). Nada foi alterado.',
  'interna-exige-contraparte-provada-no-escopo': 'Só dá para marcar como transferência interna quando o outro lado aparece em uma conta da seleção. Nada foi alterado.',
  'contraparte-dentro-do-escopo': 'O outro lado deste movimento está dentro da seleção, então ele não pode ser aporte nem retirada. Nada foi alterado.',
  'meio-sem-contraparte-possivel': 'Este tipo de movimento não tem outro lado a classificar. Nada foi alterado.',
  'fluxo-inexistente-ou-nao-vigente': 'Este movimento não está mais disponível. Atualize a tela.'
}

const ANTIGO: ResultadoDecisaoFluxoContaIpc = {
  resultado: 'recusado',
  motivo: 'estado-antigo',
  mensagem: 'Os extratos ou a decisão mudaram desde que você abriu esta tela. Revise as informações e decida de novo. Nada foi alterado.',
  requerRevisao: true
}

async function localizar(db: Kysely<Database>, fluxoRef: string, escopoRefs: string[], impressao: string) {
  const ctx = await montarContexto(db)
  const escopo = escopoParaContas(ctx, escopoRefs)
  const fluxo = ctx.fluxosDecidiveis.find((f) => ctx.refPorFluxo.get(f.referencia) === fluxoRef)
  if (escopo === null || fluxo === undefined) return null
  const d = (await listarDecisoesDoEscopo(db, escopo)).find((x) => x.fluxoReferencia === fluxo.referencia) ?? null
  const esperado = impressaoDe(ctx, fluxo, escopo, d ? { natureza: d.natureza, estado: d.estado, versao: d.versao } : null, candidatasDoFluxo(ctx, fluxo))
  return { fluxo, escopo, atual: d, impressaoConfere: esperado === impressao }
}

export async function decidirFluxoConta(db: Kysely<Database>, entrada: DecidirFluxoContaInput): Promise<ResultadoDecisaoFluxoContaIpc> {
  try {
    const alvo = await localizar(db, entrada.fluxoRef, entrada.escopo, entrada.impressao)
    if (alvo === null) return ANTIGO
    if (!alvo.impressaoConfere) return ANTIGO
    const r = await decidirFluxo(db, {
      fluxoReferencia: alvo.fluxo.referencia,
      escopoContas: alvo.escopo,
      natureza: entrada.natureza as NaturezaDecisaoFluxo,
      chaveSolicitacao: entrada.chaveSolicitacao
    })
    return { resultado: r.resultado === 'sem-alteracao' ? 'sem-alteracao' : 'aplicado' }
  } catch (e) {
    if (e instanceof DecisaoFluxoRecusadaError) return { resultado: 'recusado', motivo: 'recusada', mensagem: MENSAGENS_RECUSA[e.codigo], requerRevisao: false }
    if (e instanceof ChaveSolicitacaoReutilizadaError) return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false }
    console.error('[aureon] falha ao registrar a decisão de fluxo da Conta BTG.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível registrar a decisão. Nada foi alterado.', requerRevisao: true }
  }
}

export async function desfazerDecisaoFluxoConta(db: Kysely<Database>, entrada: DesfazerDecisaoFluxoContaInput): Promise<ResultadoDecisaoFluxoContaIpc> {
  try {
    const alvo = await localizar(db, entrada.fluxoRef, entrada.escopo, entrada.impressao)
    if (alvo === null || !alvo.impressaoConfere) return ANTIGO
    if (alvo.atual === null) return { resultado: 'recusado', motivo: 'recusada', mensagem: 'Não há decisão para desfazer nesta seleção. Nada foi alterado.', requerRevisao: true }
    const r = await desfazerDecisao(db, { fluxoReferencia: alvo.fluxo.referencia, escopoContas: alvo.escopo, chaveSolicitacao: entrada.chaveSolicitacao })
    return { resultado: r.resultado === 'sem-alteracao' ? 'sem-alteracao' : 'aplicado' }
  } catch (e) {
    if (e instanceof DecisaoFluxoInexistenteError) return { resultado: 'recusado', motivo: 'recusada', mensagem: 'Não há decisão para desfazer nesta seleção. Nada foi alterado.', requerRevisao: true }
    console.error('[aureon] falha ao desfazer a decisão de fluxo da Conta BTG.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível desfazer a decisão. Nada foi alterado.', requerRevisao: true }
  }
}
