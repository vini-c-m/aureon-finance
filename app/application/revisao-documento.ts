import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarLinhasParaRevisaoLote } from '../persistence/repositorio-consulta.js'
import { atualizarFinalidadeNaoIdentificada } from './reconhecer-finalidade-nao-identificada.js'
import { aplicarCorrecaoClassificacaoNaTransacao, obterHistorico } from '../persistence/repositorio-classificacao.js'
import { registrarLoteDocumento } from '../persistence/repositorio-lote-documento.js'
import { ChaveLoteReutilizadaError, RecusaLoteError } from '../persistence/repositorio-lote-classificacao.js'
import { calcularImpactoFluxo, sentidoDe, validarAlvoLote, type SentidoGrupo } from '../domain/revisao-lote-classificacao.js'
import { normalizarNomeTerceiro, origemAceitaTerceiros } from '../domain/terceiros.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import { resolverOpcoesLeitura, type RegimeLeitura } from './regime-leitura-santander.js'
import { taxonomiaListarIpc } from './taxonomia.js'
import { aplicarClassificacaoPorRegra } from './classificar-por-regra.js'
import { validarDocumentoId } from './exclusao-documento.js'
import type { AcoesCorrecaoClassificacao } from '../domain/classificacao.js'
import type {
  AplicarCorrecaoDocumentoInput,
  CorrecaoDocumentoInput,
  PreviaCorrecaoDocumentoIpc,
  ResultadoCorrecaoDocumentoIpc,
  ResultadoDecisaoIndividualIpc
} from './ipc-contract.js'

/**
 * Revisão e correção das classificações de UMA fatura, sem apagar nem reimportar nada: a pessoa marca as compras, escolhe a categoria, vê a
 * prévia do impacto (inclusive quantas decisões suas seriam sobrescritas), confirma, e pode desfazer o lote inteiro (`revisaoLote.desfazer`). O que não foi
 * marcado nunca é tocado; decisão manual só é sobrescrita se o usuário pedir explicitamente; lote nunca ensina regra. Valor, data e titularidade não mudam.
 */
export class EntradaCorrecaoDocumentoInvalidaError extends Error {}

const CHAVE = /^[A-Za-z0-9_-]{8,64}$/
const texto = (v: unknown, campo: string): string | null => {
  if (v === null || v === undefined) return null
  if (typeof v !== 'string' || v.trim() === '' || v.length > 120) throw new EntradaCorrecaoDocumentoInvalidaError(campo)
  return v
}
const objeto = (b: unknown): Record<string, unknown> => {
  if (typeof b !== 'object' || b === null || Array.isArray(b)) throw new EntradaCorrecaoDocumentoInvalidaError('payload')
  return b as Record<string, unknown>
}

export function validarCorrecaoDocumentoInput(bruto: unknown): CorrecaoDocumentoInput {
  const o = objeto(bruto)
  let documentoFisicoId: string
  try { documentoFisicoId = validarDocumentoId(o['documentoFisicoId']) } catch { throw new EntradaCorrecaoDocumentoInvalidaError('documento') }
  const ids = o['entidadeIds']
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 5000 || ids.some((i) => typeof i !== 'number' || !Number.isInteger(i) || i < 1)) throw new EntradaCorrecaoDocumentoInvalidaError('entidadeIds')
  return {
    documentoFisicoId,
    entidadeIds: [...new Set(ids as number[])],
    categoria: texto(o['categoria'], 'categoria'),
    subcategoria: texto(o['subcategoria'], 'subcategoria'),
    tipoEconomico: texto(o['tipoEconomico'], 'tipoEconomico'),
    terceiro: texto(o['terceiro'], 'terceiro'),
    incluirDecisoesManuais: o['incluirDecisoesManuais'] === true
  }
}

export function validarAplicarCorrecaoDocumentoInput(bruto: unknown): AplicarCorrecaoDocumentoInput {
  const base = validarCorrecaoDocumentoInput(bruto)
  const chave = objeto(bruto)['chaveSolicitacao']
  if (typeof chave !== 'string' || !CHAVE.test(chave)) throw new EntradaCorrecaoDocumentoInvalidaError('chave')
  return { ...base, chaveSolicitacao: chave }
}

const dinheiro = (centavos: number) => formatarDinheiro({ centavos })
const ANTIGO = { resultado: 'recusado', motivo: 'estado-antigo', mensagem: 'As movimentações desta fatura mudaram desde que você abriu a tela. Atualize e revise de novo. Nada foi alterado.' } as const
const MOTIVO_ALVO: Record<string, string> = {
  vazio: 'Escolha uma categoria ou o tipo da movimentação. Nada foi alterado.',
  'tipo-invalido': 'Tipo de movimentação inválido. Nada foi alterado.',
  'natureza-com-categoria': 'Pagamento de fatura, transferência, aplicação, resgate e estorno não levam categoria. Nada foi alterado.',
  'categoria-incompleta': 'Escolha a categoria e a subcategoria. Nada foi alterado.',
  'fora-da-taxonomia': 'Esta categoria não existe na lista de categorias. Nada foi alterado.',
  'terceiro-obrigatorio': 'Informe o nome da pessoa para quem foi a compra. Nada foi alterado.',
  'sentido-incompativel': 'Este tipo não combina com o sentido (entrada ou saída) destas movimentações. Nada foi alterado.'
}

interface Resolucao {
  ok: true
  selecionadas: Awaited<ReturnType<typeof listarLinhasParaRevisaoLote>>
  manuaisProtegidas: number
  totalDoDocumento: number
  alvo: { categoria: string | null; subcategoria: string | null; tipoEconomico: string | null }
  terceiro: string | null
  sentido: SentidoGrupo
}

async function resolver(db: Kysely<Database>, e: CorrecaoDocumentoInput, regime: RegimeLeitura): Promise<Resolucao | { ok: false; recusa: Extract<PreviaCorrecaoDocumentoIpc, { resultado: 'recusado' }> }> {
  const opcoes = await resolverOpcoesLeitura(db, regime)
  const doDocumento = (await listarLinhasParaRevisaoLote(db, opcoes)).filter((l) => l.documentoFisicoId === e.documentoFisicoId)
  const porId = new Map(doDocumento.map((l) => [l.id, l]))
  if (e.entidadeIds.some((id) => !porId.has(id))) return { ok: false, recusa: { ...ANTIGO } }
  let selecionadas = e.entidadeIds.map((id) => porId.get(id)!)
  const sentidos = new Set(selecionadas.map((l) => sentidoDe(l)))
  const sentido: SentidoGrupo = sentidos.size === 1 ? [...sentidos][0]! : 'indefinido'
  const validacao = validarAlvoLote({ categoria: e.categoria, subcategoria: e.subcategoria, tipoEconomico: e.tipoEconomico }, sentido === 'indefinido' ? 'saida' : sentido, await taxonomiaListarIpc(db), true)
  if (!validacao.valido) return { ok: false, recusa: { resultado: 'recusado', motivo: 'alvo-invalido', mensagem: MOTIVO_ALVO[validacao.motivo] ?? 'Escolha inválida. Nada foi alterado.' } }
  let terceiro: string | null = null
  if (validacao.alvo.tipoEconomico === 'CompraTerceiros') {
    try { terceiro = normalizarNomeTerceiro(e.terceiro) } catch { return { ok: false, recusa: { resultado: 'recusado', motivo: 'alvo-invalido', mensagem: MOTIVO_ALVO['terceiro-obrigatorio']! } } }
    if (selecionadas.some((l) => !origemAceitaTerceiros(l.origemTipo))) return { ok: false, recusa: { resultado: 'recusado', motivo: 'alvo-invalido', mensagem: 'Compra de terceiros só existe em fatura de cartão. Nada foi alterado.' } }
  }
  let manuaisProtegidas = 0
  if (!e.incluirDecisoesManuais) {
    manuaisProtegidas = selecionadas.filter((l) => l.origemClassificacao === 'manual').length
    selecionadas = selecionadas.filter((l) => l.origemClassificacao !== 'manual')
  }
  if (selecionadas.length === 0) return { ok: false, recusa: { resultado: 'recusado', motivo: 'invalido', mensagem: 'Nenhuma movimentação alterável foi escolhida (as decisões suas ficam protegidas). Nada foi alterado.' } }
  return { ok: true, selecionadas, manuaisProtegidas, totalDoDocumento: doDocumento.length, alvo: validacao.alvo, terceiro, sentido }
}

function acoesDoAlvo(alvo: Resolucao['alvo'], terceiro: string | null): AcoesCorrecaoClassificacao {
  const a: AcoesCorrecaoClassificacao = {}
  if (alvo.tipoEconomico !== null) a.tipoEconomico = { acao: 'definir', valor: alvo.tipoEconomico as never }
  if (terceiro !== null) a.terceiro = { acao: 'definir', valor: terceiro }
  if (alvo.categoria !== null && alvo.subcategoria !== null) {
    a.categoria = { acao: 'definir', valor: alvo.categoria }
    a.subcategoria = { acao: 'definir', valor: alvo.subcategoria }
  }
  return a
}

export async function previaCorrecaoDocumento(db: Kysely<Database>, entrada: CorrecaoDocumentoInput, regime: RegimeLeitura = {}): Promise<PreviaCorrecaoDocumentoIpc> {
  try {
    const r = await resolver(db, entrada, regime)
    if (!r.ok) return r.recusa
    const impacto = calcularImpactoFluxo(r.selecionadas, (r.alvo.tipoEconomico as never) ?? null)
    const jaIguais = r.selecionadas.filter((l) => (r.alvo.categoria === null || (l.categoria === r.alvo.categoria && l.subcategoria === r.alvo.subcategoria)) && (r.alvo.tipoEconomico === null || l.tipoEconomico === r.alvo.tipoEconomico)).length
    return {
      resultado: 'ok',
      selecionadas: r.selecionadas.length,
      aAlterar: r.selecionadas.length - jaIguais,
      semMudanca: jaIguais,
      manuaisSobrescritas: r.selecionadas.filter((l) => l.origemClassificacao === 'manual').length,
      manuaisProtegidas: r.manuaisProtegidas,
      naoSelecionadasPreservadas: r.totalDoDocumento - r.selecionadas.length - r.manuaisProtegidas,
      totalValor: dinheiro(r.selecionadas.reduce((s, m) => s + Math.abs(m.centavos), 0)),
      mudaFluxo: impacto.mudaFluxo,
      saidasAntes: dinheiro(impacto.saidasAntesCentavos),
      saidasDepois: dinheiro(impacto.saidasDepoisCentavos),
      entradasAntes: dinheiro(impacto.entradasAntesCentavos),
      entradasDepois: dinheiro(impacto.entradasDepoisCentavos)
    }
  } catch {
    console.error('[aureon] falha ao montar a prévia da correção do documento.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível montar a prévia. Nada foi alterado.' }
  }
}

export async function aplicarCorrecaoDocumento(db: Kysely<Database>, entrada: AplicarCorrecaoDocumentoInput, regime: RegimeLeitura = {}): Promise<ResultadoCorrecaoDocumentoIpc> {
  try {
    const r = await resolver(db, entrada, regime)
    if (!r.ok) return r.recusa
    const { loteId, aplicados, manuaisSobrescritas } = await registrarLoteDocumento(db, {
      chaveSolicitacao: entrada.chaveSolicitacao,
      rotulo: 'Correção da fatura',
      documentoFisicoId: entrada.documentoFisicoId,
      alvo: { ...r.alvo, limpar: false },
      acoes: acoesDoAlvo(r.alvo, r.terceiro),
      itens: r.selecionadas.map((l) => ({ entidadeDefinitivaId: l.id, versaoEsperada: l.versaoClassificacao })),
      permitirManual: entrada.incluirDecisoesManuais,
      vigencia: { filtroVigenciaItauAtivo: regime.filtroVigenciaItau === true, filtroVigenciaSantanderAtivo: regime.filtroVigenciaSantander === true }
    })
    await atualizarFinalidadeNaoIdentificada(db)
    return { resultado: 'aplicado', loteRef: `l${loteId}`, aplicados, manuaisSobrescritas }
  } catch (e) {
    if (e instanceof RecusaLoteError) return { ...ANTIGO, mensagem: 'Alguma movimentação mudou durante a gravação (ou deixou de estar em uso). Nada foi alterado: revise a fatura e tente de novo.' }
    if (e instanceof ChaveLoteReutilizadaError) return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Este pedido já foi aplicado. Nada foi duplicado.' }
    console.error('[aureon] falha ao gravar a correção do documento.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível gravar a correção. Nada foi alterado.' }
  }
}

// ----- decisões individuais: voltar ao anterior / devolver ao automático / regra que a decisão ensinou -----------------------------------------------

const CAMPOS = ['tipoEconomico', 'categoria', 'subcategoria', 'carteira', 'terceiro'] as const

/** Desfaz a ÚLTIMA correção do lançamento: devolve os campos ao valor anterior (como decisão sua, com histórico). Nada mais é tocado. */
export async function voltarAoAnterior(db: Kysely<Database>, entidadeDefinitivaId: number, versaoEsperada: number): Promise<ResultadoDecisaoIndividualIpc> {
  try {
    const historico = await obterHistorico(db, entidadeDefinitivaId)
    if (historico.length === 0) return { resultado: 'recusado', motivo: 'sem-historico', mensagem: 'Esta movimentação ainda não teve nenhuma correção para desfazer.' }
    const ultimoQuando = historico[historico.length - 1]!.alteradoEm
    const ultimos = historico.filter((h) => h.alteradoEm === ultimoQuando)
    const acoes: AcoesCorrecaoClassificacao = {}
    for (const h of ultimos) {
      if (!(CAMPOS as readonly string[]).includes(h.campo)) continue
      const anterior = h.valorAnterior
      acoes[h.campo as (typeof CAMPOS)[number]] = (anterior === null ? { acao: 'limpar' } : { acao: 'definir', valor: anterior }) as never
    }
    const r = await db.transaction().execute((trx) => aplicarCorrecaoClassificacaoNaTransacao(trx, entidadeDefinitivaId, versaoEsperada, acoes, { origem: 'manual' }))
    if (!r.sucesso) return { resultado: 'recusado', motivo: 'estado-antigo', mensagem: 'Esta movimentação mudou desde que você abriu a tela. Atualize e tente de novo. Nada foi alterado.' }
    await atualizarFinalidadeNaoIdentificada(db)
    return { resultado: 'aplicado', versao: r.versao }
  } catch {
    console.error('[aureon] falha ao voltar ao anterior.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível desfazer. Nada foi alterado.' }
  }
}

/**
 * Tira a decisão manual e deixa o Aureon decidir de novo pelas regras atuais (referência, regra padrão, regra aprendida ATIVA). Se uma regra aprendida
 * errada produziu a classificação, ela volta a ser aplicada: quem corrige é "Esquecer regra" (mostrado junto), nunca esta ação em silêncio.
 */
export async function devolverAoAutomatico(db: Kysely<Database>, entidadeDefinitivaId: number, versaoEsperada: number): Promise<ResultadoDecisaoIndividualIpc> {
  try {
    const r = await db.transaction().execute((trx) =>
      aplicarCorrecaoClassificacaoNaTransacao(trx, entidadeDefinitivaId, versaoEsperada, { tipoEconomico: { acao: 'limpar' }, categoria: { acao: 'limpar' }, subcategoria: { acao: 'limpar' } }, { origem: 'regra' })
    )
    if (!r.sucesso) return { resultado: 'recusado', motivo: 'estado-antigo', mensagem: 'Esta movimentação mudou desde que você abriu a tela. Atualize e tente de novo. Nada foi alterado.' }
    await aplicarClassificacaoPorRegra(db, entidadeDefinitivaId)
    await atualizarFinalidadeNaoIdentificada(db)
    return { resultado: 'aplicado', versao: r.versao }
  } catch {
    console.error('[aureon] falha ao devolver ao automático.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível concluir. Nada foi alterado.' }
  }
}

/** A decisão desta movimentação ensinou (ou alimenta) alguma regra aprendida? Só leitura — para avisar antes de desfazer e oferecer "Esquecer regra". */
export async function regraDaDecisao(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<{ ensinou: boolean; regraAtiva: boolean; status: string | null; categoria: string | null; subcategoria: string | null }> {
  const e = await db.selectFrom('regra_aprendida_classificacao_transacao_evidencia as ev').innerJoin('regra_aprendida_classificacao_transacao as r', 'r.id', 'ev.regra_id').select(['r.status as status', 'r.categoria as categoria', 'r.subcategoria as subcategoria']).where('ev.entidade_definitiva_id', '=', entidadeDefinitivaId).where('ev.vigente', '=', 1).executeTakeFirst()
  if (!e) return { ensinou: false, regraAtiva: false, status: null, categoria: null, subcategoria: null }
  return { ensinou: true, regraAtiva: e.status === 'ativa', status: e.status, categoria: e.categoria, subcategoria: e.subcategoria }
}
