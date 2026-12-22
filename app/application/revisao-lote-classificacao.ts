import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import { extrairContraparteDoLancamento } from '../domain/pix-proprio.js'
import { atualizarFinalidadeNaoIdentificada } from './reconhecer-finalidade-nao-identificada.js'
import { ehPixTedMaterial, resumirPixTedMateriais } from '../domain/finalidade-nao-identificada.js'
import {
  calcularImpactoFluxo,
  chaveSugestao,
  estaResolvida,
  montarGrupos,
  resumirMeta,
  sentidoDe,
  sugestoesPorTexto,
  validarAlvoLote,
  type AlvoLote,
  type GrupoRevisao
} from '../domain/revisao-lote-classificacao.js'
import { listarLinhasParaRevisaoLote, nomesDosDocumentos, obterDadosAprendizadoTransacao, type LinhaRevisaoLote } from '../persistence/repositorio-consulta.js'
import { derivarPadrao, temMarcadorDeTransferencia } from '../domain/aprendizado-classificacao-transacao.js'
import { encontrarCorrespondenciaSeletiva } from '../domain/correspondencia-seletiva.js'
import { categoriaPodeSerAutomaticaEmEntrada } from '../domain/categoria-entrada.js'
import { normalizarPalavraChave } from '../domain/taxonomia.js'
import { listarRegrasBaseParaCorrespondencia } from '../persistence/repositorio-base-conhecimento.js'
import {
  ChaveLoteReutilizadaError,
  LoteInexistenteError,
  LoteJaRevertidoError,
  RecusaLoteError,
  listarLotes,
  obterLotePorChave,
  registrarLote,
  reverterLote,
  simularLote,
  type EntradaRegistrarLote
} from '../persistence/repositorio-lote-classificacao.js'
import { regraAprendidaDecidiriaNovaOcorrencia } from './classificar-por-regra.js'
import { obterRegraPorIdentidade } from '../persistence/repositorio-regra-aprendida-transacao.js'
import { resolverOpcoesLeitura, type RegimeLeitura } from './regime-leitura-santander.js'
import { taxonomiaListarIpc } from './taxonomia.js'
import {
  desfazerEnsinoDoLote,
  ensinoDoLote,
  idsComExcecao,
  montarEventoParaAprendizado,
  obterSugestaoParaTransacao,
  preverEnsinoDoLote,
  resolverRegraAprendidaParaTransacao,
  prepararLeituraAprendizadoEmLote,
  dadosDoExemploEmLote,
  regraDaIdentidade,
  type LeituraAprendizadoEmLote
} from './aprendizado-despesas.js'
import type {
  AplicarLoteInput,
  DesfazerLoteInput,
  GrupoRevisaoLoteIpc,
  HistoricoContraparteInput,
  HistoricoContraparteIpc,
  MovimentoHistoricoContraparteIpc,
  PreviaLoteInput,
  PreviaLoteIpc,
  ResultadoAprendizadoIpc,
  ResultadoLoteIpc,
  RevisaoLoteIpc,
  RevisaoLoteResumoIpc
} from './ipc-contract.js'

/**
 * Revisão em lote da classificação (Pacote 2B). Lê no MESMO regime de vigência das demais telas, agrupa só movimentos comprovadamente
 * equivalentes (domínio puro) e grava a decisão humana de forma atômica, com prévia, confirmação e reversão. Não cria regra aprendida, não
 * toca movimento com decisão humana e não altera lançamentos. Nenhum log leva texto de movimento.
 */

const PADRAO_GRUPO = /^g[0-9a-f]{12}$/
const PADRAO_IMPRESSAO = /^[0-9a-f]{32}$/
const PADRAO_MEMBRO = /^m[1-9]\d{0,4}$/
const PADRAO_LOTE = /^l[1-9]\d{0,8}$/
const PADRAO_CHAVE = /^[A-Za-z0-9_-]{8,64}$/

export class EntradaLoteInvalidaError extends Error {}

const objeto = (bruto: unknown): Record<string, unknown> => {
  if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) throw new EntradaLoteInvalidaError('payload')
  return bruto as Record<string, unknown>
}
const textoOuNulo = (v: unknown, campo: string): string | null => {
  if (v === null || v === undefined) return null
  if (typeof v !== 'string' || v.trim() === '' || v.length > 120) throw new EntradaLoteInvalidaError(campo)
  return v
}

export function validarPreviaLoteInput(bruto: unknown): PreviaLoteInput {
  const o = objeto(bruto)
  if (typeof o['grupoRef'] !== 'string' || !PADRAO_GRUPO.test(o['grupoRef'])) throw new EntradaLoteInvalidaError('grupoRef')
  if (typeof o['impressao'] !== 'string' || !PADRAO_IMPRESSAO.test(o['impressao'])) throw new EntradaLoteInvalidaError('impressao')
  const alvo = objeto(o['alvo'])
  const excluir = o['excluirMembros'] ?? []
  if (!Array.isArray(excluir) || excluir.length > 5000 || excluir.some((x) => typeof x !== 'string' || !PADRAO_MEMBRO.test(x))) throw new EntradaLoteInvalidaError('excluirMembros')
  if (o['lembrar'] !== undefined && typeof o['lembrar'] !== 'boolean') throw new EntradaLoteInvalidaError('lembrar')
  return {
    grupoRef: o['grupoRef'],
    impressao: o['impressao'],
    alvo: { categoria: textoOuNulo(alvo['categoria'], 'categoria'), subcategoria: textoOuNulo(alvo['subcategoria'], 'subcategoria'), tipoEconomico: textoOuNulo(alvo['tipoEconomico'], 'tipoEconomico') },
    excluirMembros: [...new Set(excluir as string[])],
    lembrar: o['lembrar'] === true
  }
}

export function validarAplicarLoteInput(bruto: unknown): AplicarLoteInput {
  const o = objeto(bruto)
  const previa = validarPreviaLoteInput(o)
  if (typeof o['chaveSolicitacao'] !== 'string' || !PADRAO_CHAVE.test(o['chaveSolicitacao'])) throw new EntradaLoteInvalidaError('chaveSolicitacao')
  return { ...previa, chaveSolicitacao: o['chaveSolicitacao'] }
}

export function validarHistoricoContraparteInput(bruto: unknown): HistoricoContraparteInput {
  const o = objeto(bruto)
  if (typeof o['grupoRef'] !== 'string' || !PADRAO_GRUPO.test(o['grupoRef'])) throw new EntradaLoteInvalidaError('grupoRef')
  return { grupoRef: o['grupoRef'] }
}

export function validarDesfazerLoteInput(bruto: unknown): DesfazerLoteInput {
  const o = objeto(bruto)
  if (typeof o['loteRef'] !== 'string' || !PADRAO_LOTE.test(o['loteRef'])) throw new EntradaLoteInvalidaError('loteRef')
  if (typeof o['chaveSolicitacao'] !== 'string' || !PADRAO_CHAVE.test(o['chaveSolicitacao'])) throw new EntradaLoteInvalidaError('chaveSolicitacao')
  return { loteRef: o['loteRef'], chaveSolicitacao: o['chaveSolicitacao'] }
}

const INSTITUICAO: Record<string, string> = {
  'lancamento-c6': 'Conta C6',
  'lancamento-santander': 'Conta Santander',
  'lancamento-manual': 'Lançamento manual',
  'lancamento-banco-a': 'Conta',
  'lancamento-fatura-c6': 'Fatura C6',
  'lancamento-fatura-itau': 'Fatura Itaú',
  'lancamento-fatura-santander': 'Fatura Santander'
}

const ANTIGO = {
  resultado: 'recusado',
  motivo: 'estado-antigo',
  mensagem: 'Os movimentos mudaram desde que você abriu esta tela. Revise o grupo e decida de novo. Nada foi alterado.',
  requerRevisao: true
} as const

const MOTIVO_ALVO: Record<string, string> = {
  vazio: 'Escolha uma categoria ou o tipo da movimentação. Nada foi alterado.',
  'tipo-invalido': 'Tipo de movimentação inválido. Nada foi alterado.',
  'natureza-com-categoria': 'Pagamento de fatura, transferência, aplicação, resgate e estorno não levam categoria. Nada foi alterado.',
  'categoria-incompleta': 'Escolha a categoria e a subcategoria. Nada foi alterado.',
  'fora-da-taxonomia': 'Esta categoria não existe na lista de categorias. Nada foi alterado.',
  'sentido-incompativel': 'Este tipo não combina com o sentido (entrada ou saída) destes movimentos. Nada foi alterado.'
}

interface Contexto {
  linhas: LinhaRevisaoLote[]
  grupos: GrupoRevisao[]
  /** PIX/TED desconhecidos abaixo da materialidade ("Finalidade não identificada"): fora das pendências, mas reclassificáveis por contraparte pelo mesmo caminho dos demais grupos. */
  gruposSemFinalidade: GrupoRevisao[]
  taxonomia: Array<{ categoria: string; subcategoria: string }>
}

async function montarContexto(db: Kysely<Database>, regime: RegimeLeitura): Promise<Contexto> {
  const opcoes = await resolverOpcoesLeitura(db, regime)
  const linhas = await listarLinhasParaRevisaoLote(db, opcoes)
  return { linhas, grupos: montarGrupos(linhas), gruposSemFinalidade: montarGrupos(linhas, 'sem-finalidade'), taxonomia: await taxonomiaListarIpc(db) }
}

const dinheiro = (centavos: number) => formatarDinheiro({ centavos })

/**
 * Sugestão para o grupo: 1) regra APRENDIDA ativa (decisão humana anterior já confirmada, escopo exato do aprendizado conservador);
 * 2) movimentos já classificados com o mesmo texto e sentido, todos concordando. Nunca é aplicada sozinha: só pré-seleciona a escolha.
 */
async function sugestaoDoGrupo(db: Kysely<Database>, g: GrupoRevisao, sugestoes: ReturnType<typeof sugestoesPorTexto>, leitura?: LeituraAprendizadoEmLote): Promise<GrupoRevisaoLoteIpc['sugestao']> {
  try {
    const regra = await resolverRegraAprendidaParaTransacao(db, g.membros[0]!.id, leitura)
    if (regra !== null) return { categoria: regra.alvo.categoria, subcategoria: regra.alvo.subcategoria, fonte: 'regra-aprendida', baseadaEm: null }
  } catch {
    // regra ilegível: sem sugestão por regra (nunca bloqueia a revisão)
  }
  const s = sugestoes.get(chaveSugestao(g.sentido, g.rotulo))
  if (s) return { categoria: s.categoria, subcategoria: s.subcategoria, fonte: 'ja-classificado', baseadaEm: s.baseadaEm }
  // Padrão que você decidiu UMA vez (candidata N2/N3): aguarda a segunda decisão; só pré-seleciona.
  try {
    const c = await obterSugestaoParaTransacao(db, g.membros[0]!.id, leitura)
    if (c !== null && c.categoria !== null && c.subcategoria !== null) return { categoria: c.categoria, subcategoria: c.subcategoria, fonte: 'regra-candidata', baseadaEm: null }
  } catch {
    // sem sugestão por candidata
  }
  return null
}

/**
 * As regras da versão ativa do pacote são as mesmas para todos os grupos de UMA leitura (nenhuma escrita acontece entre os grupos).
 * Antes eram lidas e reinterpretadas uma vez por grupo e por tipo de sugestão (22 vezes no corpus real); agora uma vez por leitura.
 */
type RegrasBase = ReturnType<typeof listarRegrasBaseParaCorrespondencia>
function regrasBaseDaLeitura(db: Kysely<Database>): () => RegrasBase {
  let regras: RegrasBase | null = null
  return () => (regras ??= listarRegrasBaseParaCorrespondencia(db))
}

/**
 * O grupo de sentido INDEFINIDO é o crédito de fatura de cartão. Nele, sugestão de histórico ou de classe só de regra que não seja de saída e só de família de
 * crédito (a mesma trava F6/R1 da classificação automática): sugerir uma categoria de despesa para um crédito induziria exatamente o erro que a trava impede.
 */
const elegivelNoSentidoDoGrupo = (g: GrupoRevisao, r: { sentido?: string | null }) => g.sentido !== 'indefinido' || r.sentido !== 'saida'
const sugestaoCabeNoSentido = (g: GrupoRevisao, categoria: string) => g.sentido !== 'indefinido' || categoriaPodeSerAutomaticaEmEntrada(categoria)

/**
 * Histórico do usuário que o pacote PRESERVA mas não deixa decidir sozinho (uma compra isolada: `suporte_insuficiente`, sem nenhum outro motivo). Pré-seleciona a
 * categoria quando exatamente um alvo casa com o texto do grupo — a decisão continua sendo da pessoa. Texto de transferência (PIX/TED…) nunca recebe sugestão daqui:
 * mesma pessoa não implica mesma finalidade.
 */
async function sugestaoDoHistorico(regrasBase: () => RegrasBase, g: GrupoRevisao): Promise<GrupoRevisaoLoteIpc['sugestao']> {
  try {
    const texto = normalizarPalavraChave(g.rotulo)
    if (temMarcadorDeTransferencia(texto)) return null
    const { emRevisao } = await regrasBase()
    const fracas = emRevisao
      // Também o histórico de plataforma de intermediação (`intermediario`), com ou sem pouco apoio — nunca com outro motivo (conflito, placeholder, alvo fora…)
      .filter((r) => r.motivos.length > 0 && r.motivos.every((m) => m === 'suporte_insuficiente' || m === 'intermediario'))
      .map((r) => ({ id: r.id, chaveNormalizada: r.chaveNormalizada, categoria: r.categoria, subcategoria: r.subcategoria, versao: 0, sentido: r.sentido }))
      .filter((r) => elegivelNoSentidoDoGrupo(g, r))
    const c = encontrarCorrespondenciaSeletiva(g.rotulo, g.sentido === 'indefinido' ? null : g.sentido, fracas, [], { especificaPrevalece: true })
    return c.tipo === 'correspondencia_unica' && sugestaoCabeNoSentido(g, c.categoria) ? { categoria: c.categoria, subcategoria: c.subcategoria, fonte: 'historico-do-cliente', baseadaEm: 1 } : null
  } catch {
    return null
  }
}

/**
 * Sugestão por CLASSE de comerciante cujo histórico do usuário aponta o mesmo destino em 75–95% das compras (`pureza_insuficiente`): forte demais para ignorar
 * fraca demais para classificar sozinha. Só pré-seleciona; texto de transferência nunca recebe; só se UM destino casa.
 */
async function sugestaoDaClasse(regrasBase: () => RegrasBase, g: GrupoRevisao): Promise<GrupoRevisaoLoteIpc['sugestao']> {
  try {
    const texto = normalizarPalavraChave(g.rotulo)
    if (temMarcadorDeTransferencia(texto)) return null
    const { emRevisao } = await regrasBase()
    const classes = emRevisao
      .filter((r) => r.motivos.length === 1 && r.motivos[0] === 'pureza_insuficiente')
      .map((r) => ({ id: r.id, chaveNormalizada: r.chaveNormalizada, categoria: r.categoria, subcategoria: r.subcategoria, versao: 0, sentido: r.sentido }))
      .filter((r) => elegivelNoSentidoDoGrupo(g, r))
    const c = encontrarCorrespondenciaSeletiva(g.rotulo, g.sentido === 'indefinido' ? null : g.sentido, classes, [], { especificaPrevalece: false })
    return c.tipo === 'correspondencia_unica' && sugestaoCabeNoSentido(g, c.categoria) ? { categoria: c.categoria, subcategoria: c.subcategoria, fonte: 'classe-do-comerciante', baseadaEm: null } : null
  } catch {
    return null
  }
}

function paraGrupoIpc(g: GrupoRevisao, sugestao: GrupoRevisaoLoteIpc['sugestao'], ensina: GrupoRevisaoLoteIpc['ensina'], excecoes: ReadonlySet<number>, documentos: ReadonlyMap<string, string | null> = new Map()): GrupoRevisaoLoteIpc {
  return {
    ref: g.ref,
    escopo: g.escopo,
    instituicao: INSTITUICAO[g.origemTipo] ?? 'Movimentação',
    sentido: g.sentido,
    rotulo: g.rotulo,
    quantidade: g.membros.length,
    totalValor: dinheiro(g.totalCentavos),
    possivelmenteTruncado: g.possivelmenteTruncado,
    creditoContaSalario: g.creditoContaSalario,
    seguro: g.seguroParaLote,
    pixTedMaterial: g.membros.length > 0 && g.membros.every(ehPixTedMaterial),
    ensina,
    membros: g.membros.map((m, i) => ({
      ref: `m${i + 1}`,
      data: m.dataBruta,
      valor: dinheiro(Math.abs(m.centavos)),
      excecao: excecoes.has(m.id),
      instituicao: INSTITUICAO[m.origemTipo] ?? 'Movimentação',
      documentoNome: documentos.get(m.documentoFisicoId ?? '') ?? null
    })),
    sugestao,
    impressao: g.impressao
  }
}

/** Padrão do grupo para "lembrar": nível aprendível do exemplo (sem alvo ainda). Grupo não seguro nunca ensina (a identidade não está comprovada). */
async function ensinoPossivel(db: Kysely<Database>, g: GrupoRevisao, leitura?: LeituraAprendizadoEmLote): Promise<GrupoRevisaoLoteIpc['ensina']> {
  if (!g.seguroParaLote) return null
  try {
    const dados = leitura ? await dadosDoExemploEmLote(db, g.membros[0]!.id, leitura) : await obterDadosAprendizadoTransacao(db, g.membros[0]!.id)
    if (dados === null) return null
    const p = derivarPadrao(montarEventoParaAprendizado(dados))
    if (!p.elegivel) return null
    // A dica da caixa não promete "classificar sozinho" quando já existe regra suspensa/esquecida para este padrão.
    const regraExistente = (await regraDaIdentidade(db, p, leitura))?.estado.status ?? null
    return { nivel: p.nivel as 'N1' | 'N2' | 'N3', ativaNaHora: p.nivel === 'N1' && (regraExistente === null || regraExistente === 'ativa' || regraExistente === 'desativada'), regraExistente }
  } catch {
    return null
  }
}

export async function obterRevisaoLote(db: Kysely<Database>, regime: RegimeLeitura = {}): Promise<RevisaoLoteIpc> {
  try {
    const ctx = await montarContexto(db, regime)
    const sugestoes = sugestoesPorTexto(ctx.linhas)
    const lotes = (await listarLotes(db)).map((l) => ({
      ref: `l${l.id}`,
      rotulo: l.rotulo,
      quantidade: l.quantidade,
      categoria: l.alvo.categoria,
      subcategoria: l.alvo.subcategoria,
      tipoEconomico: l.alvo.tipoEconomico,
      estado: l.estado,
      criadoEm: l.criadoEm,
      revertidoEm: l.revertidoEm,
      itensNaoRevertidos: l.itensNaoRevertidos
    }))
    const todosOsGrupos = [...ctx.grupos, ...ctx.gruposSemFinalidade]
    const excecoes = await idsComExcecao(db, todosOsGrupos.flatMap((g) => g.membros.map((m) => m.id)))
    const documentos = await nomesDosDocumentos(db, todosOsGrupos.flatMap((g) => g.membros.map((m) => m.documentoFisicoId ?? '')))
    const regrasBase = regrasBaseDaLeitura(db)
    const leitura = await prepararLeituraAprendizadoEmLote(db, todosOsGrupos.map((g) => g.membros[0]!.id))
    const montar = (grupos: GrupoRevisao[]) =>
      Promise.all(grupos.map(async (g) => ({ g, ensina: await ensinoPossivel(db, g, leitura), sugestao: (await sugestaoDoGrupo(db, g, sugestoes, leitura)) ?? (await sugestaoDoHistorico(regrasBase, g)) ?? (await sugestaoDaClasse(regrasBase, g)) })))
    const montados = await montar(ctx.grupos)
    const montadosSemFinalidade = await montar(ctx.gruposSemFinalidade)
    // Prioridade = impacto na cobertura (nº de movimentos que UMA decisão resolve), depois grupo seguro e padrão que continua rendendo (aprendível); nunca o valor.
    const rankEnsino = (e: GrupoRevisaoLoteIpc['ensina']) => (e === null ? 0 : e.ativaNaHora ? 2 : 1)
    montados.sort((a, b) => b.g.membros.length - a.g.membros.length || Number(b.g.seguroParaLote) - Number(a.g.seguroParaLote) || rankEnsino(b.ensina) - rankEnsino(a.ensina) || a.g.ref.localeCompare(b.g.ref))
    // PIX/TED sem finalidade: agrupados por contraparte (e direção), do que mais se repete ao que menos; nunca ordenados por valor (a ordem não sugere importância financeira).
    montadosSemFinalidade.sort((a, b) => b.g.membros.length - a.g.membros.length || a.g.rotulo.localeCompare(b.g.rotulo) || a.g.ref.localeCompare(b.g.ref))
    return {
      estado: 'ok',
      resumo: { ...resumirMeta(ctx.linhas, ctx.grupos), pixTedMateriais: ((r) => ({ quantidade: r.quantidade, valor: dinheiro(r.centavos) }))(resumirPixTedMateriais(ctx.linhas)) },
      grupos: montados.map((m) => paraGrupoIpc(m.g, m.sugestao, m.ensina, excecoes, documentos)),
      semFinalidade: montadosSemFinalidade.map((m) => paraGrupoIpc(m.g, m.sugestao, m.ensina, excecoes, documentos)),
      lotes
    }
  } catch {
    console.error('[aureon] não foi possível montar a revisão em lote da classificação.')
    return { estado: 'erro' } // falha de leitura NUNCA vira "nada a revisar"
  }
}

/**
 *  (pós-homologação 2027): o selo de pendências só precisa da contagem de PIX/TED materiais sem finalidade. Mesma leitura (`resolverOpcoesLeitura` +
 * `listarLinhasParaRevisaoLote`) e mesma função (`resumirPixTedMateriais`) da revisão completa — o número é idêntico —, mas sem agrupar, sugerir nem ler a
 * taxonomia (≈ 98% do custo da revisão em lote, medido). Falha NUNCA vira zero: `{ estado: 'erro' }`.
 */
export async function obterResumoRevisaoLote(db: Kysely<Database>, regime: RegimeLeitura = {}): Promise<RevisaoLoteResumoIpc> {
  try {
    const opcoes = await resolverOpcoesLeitura(db, regime)
    const linhas = await listarLinhasParaRevisaoLote(db, opcoes)
    const r = resumirPixTedMateriais(linhas)
    return { estado: 'ok', pixTedMateriais: { quantidade: r.quantidade, valor: dinheiro(r.centavos) } }
  } catch {
    console.error('[aureon] não foi possível montar o resumo da revisão em lote da classificação.')
    return { estado: 'erro' }
  }
}

type Resolucao = { ok: true; grupo: GrupoRevisao; alvo: AlvoLote; selecionados: GrupoRevisao['membros']; ctx: Contexto } | { ok: false; recusa: Extract<PreviaLoteIpc, { resultado: 'recusado' }> }

async function resolver(db: Kysely<Database>, entrada: PreviaLoteInput, regime: RegimeLeitura): Promise<Resolucao> {
  const ctx = await montarContexto(db, regime)
  const grupo = [...ctx.grupos, ...ctx.gruposSemFinalidade].find((g) => g.ref === entrada.grupoRef)
  if (!grupo || grupo.impressao !== entrada.impressao) return { ok: false, recusa: ANTIGO }
  const validacao = validarAlvoLote(entrada.alvo, grupo.sentido, ctx.taxonomia)
  if (!validacao.valido) return { ok: false, recusa: { resultado: 'recusado', motivo: 'alvo-invalido', mensagem: MOTIVO_ALVO[validacao.motivo] ?? 'Escolha inválida. Nada foi alterado.', requerRevisao: false } }
  const excluidos = new Set(entrada.excluirMembros)
  const selecionados = grupo.membros.filter((_, i) => !excluidos.has(`m${i + 1}`))
  if (selecionados.length === 0) return { ok: false, recusa: { resultado: 'recusado', motivo: 'invalido', mensagem: 'Nenhum movimento foi escolhido. Nada foi alterado.', requerRevisao: false } }
  return { ok: true, grupo, alvo: validacao.alvo, selecionados, ctx }
}

/** Gravação do lote — a MESMA entrada para a prévia simulada e para a gravação real (a prévia anuncia o que a gravação faz). */
function entradaDoLote(entrada: PreviaLoteInput, r: Extract<Resolucao, { ok: true }>, regime: RegimeLeitura, chaveSolicitacao: string, ensina: boolean): EntradaRegistrarLote {
  return {
    chaveSolicitacao,
    rotulo: r.grupo.rotulo,
    origemTipo: r.grupo.origemTipo,
    sentido: r.grupo.sentido,
    alvo: r.alvo,
    itens: r.selecionados.map((m) => ({ entidadeDefinitivaId: m.id, versaoEsperada: m.versaoClassificacao })),
    vigencia: { filtroVigenciaItauAtivo: regime.filtroVigenciaItau === true, filtroVigenciaSantanderAtivo: regime.filtroVigenciaSantander === true },
    ...(ensina ? { ensinar: ensinoDoLote(regraAprendidaDecidiriaNovaOcorrencia) } : {})
  }
}

const ANUNCIA_ATIVA: ReadonlySet<ResultadoAprendizadoIpc> = new Set(['criada', 'ativada', 'atualizada', 'reaprendida', 'confirmada'])

/** "Lembrar" só ensina quando pedido, o grupo é seguro e o alvo é aprendível; devolve o nível (ou `null`). */
async function previsaoDeEnsino(db: Kysely<Database>, entrada: PreviaLoteInput, r: Extract<Resolucao, { ok: true }>): Promise<{ nivel: 'N1' | 'N2' | 'N3'; ativaNaHora: boolean } | null> {
  if (entrada.lembrar !== true || !r.grupo.seguroParaLote) return null
  try {
    const p = await preverEnsinoDoLote(db, r.selecionados[0]!.id, r.alvo)
    return p.ensina ? { nivel: p.nivel, ativaNaHora: p.ativaNaHora } : null
  } catch {
    return null
  }
}

export async function previaDecisaoLote(db: Kysely<Database>, entrada: PreviaLoteInput, regime: RegimeLeitura = {}): Promise<PreviaLoteIpc> {
  try {
    const r = await resolver(db, entrada, regime)
    if (!r.ok) return r.recusa
    const impacto = calcularImpactoFluxo(r.selecionados, r.alvo.tipoEconomico)
    const meta = resumirMeta(r.ctx.linhas, r.ctx.grupos)
    const previsto = await previsaoDeEnsino(db, entrada, r)
    // A situação vem da MESMA gravação, simulada e desfeita (estado real da regra: suspensa, esquecida, candidata, protegida…).
    let ensinaDepois: (typeof previsto & { situacao?: ResultadoAprendizadoIpc }) | null = previsto
    if (previsto !== null) {
      try {
        const sim = await simularLote(db, entradaDoLote(entrada, r, regime, `simulacao-${Date.now()}-${Math.random().toString(36).slice(2)}`, true))
        const situacao = sim.aprendizado as ResultadoAprendizadoIpc | undefined
        ensinaDepois = situacao === undefined ? previsto : { ...previsto, ativaNaHora: ANUNCIA_ATIVA.has(situacao), situacao }
      } catch {
        ensinaDepois = previsto
      }
    }
    return {
      resultado: 'ok',
      quantidade: r.selecionados.length,
      totalValor: dinheiro(r.selecionados.reduce((s, m) => s + Math.abs(m.centavos), 0)),
      mudaFluxo: impacto.mudaFluxo,
      entradasAntes: dinheiro(impacto.entradasAntesCentavos),
      saidasAntes: dinheiro(impacto.saidasAntesCentavos),
      entradasDepois: dinheiro(impacto.entradasDepoisCentavos),
      saidasDepois: dinheiro(impacto.saidasDepoisCentavos),
      resolvidasDepois: meta.resolvidas + r.selecionados.length,
      total: meta.total,
      ensinaDepois
    }
  } catch {
    console.error('[aureon] falha ao montar a prévia da decisão em lote.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível montar a prévia. Nada foi alterado.', requerRevisao: true }
  }
}

export async function aplicarDecisaoLote(db: Kysely<Database>, entrada: AplicarLoteInput, regime: RegimeLeitura = {}): Promise<ResultadoLoteIpc> {
  try {
    // Reenvio da MESMA solicitação (retry/duplo clique): idempotente, nunca aplica duas vezes.
    const anterior = await obterLotePorChave(db, entrada.chaveSolicitacao)
    if (anterior) return { resultado: 'aplicado', loteRef: `l${anterior.id}`, aplicados: anterior.quantidade }
    const r = await resolver(db, entrada, regime)
    if (!r.ok) return r.recusa
    const ensina = (await previsaoDeEnsino(db, entrada, r)) !== null
    const { loteId, aplicados, aprendizado } = await registrarLote(db, entradaDoLote(entrada, r, regime, entrada.chaveSolicitacao, ensina))
    // classificação legítima nova desfaz o estado "Finalidade não identificada" das linhas decididas
    await atualizarFinalidadeNaoIdentificada(db)
    return { resultado: 'aplicado', loteRef: `l${loteId}`, aplicados, ...(ensina && aprendizado !== undefined ? { aprendizado: aprendizado as ResultadoAprendizadoIpc } : {}) }
  } catch (e) {
    if (e instanceof RecusaLoteError) return { ...ANTIGO, mensagem: 'Algum movimento mudou durante a gravação (ou deixou de estar em uso). Nada foi alterado: revise o grupo e decida de novo.' }
    if (e instanceof ChaveLoteReutilizadaError) return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false }
    console.error('[aureon] falha ao gravar a decisão em lote.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível gravar a decisão. Nada foi alterado.', requerRevisao: true }
  }
}

export async function desfazerDecisaoLote(db: Kysely<Database>, entrada: DesfazerLoteInput): Promise<ResultadoLoteIpc> {
  try {
    const r = await reverterLote(db, Number(entrada.loteRef.slice(1)), entrada.chaveSolicitacao, (trx, args) => desfazerEnsinoDoLote(trx, args))
    await atualizarFinalidadeNaoIdentificada(db)
    return { resultado: 'revertido', revertidos: r.revertidos, naoRevertidos: r.naoRevertidos, ...(r.regraDesativada ? { regraDesativada: true } : {}) }
  } catch (e) {
    if (e instanceof LoteInexistenteError || e instanceof LoteJaRevertidoError) return { resultado: 'recusado', motivo: 'estado-antigo', mensagem: 'Esta decisão em lote não pode ser desfeita (já revertida ou inexistente). Nada foi alterado.', requerRevisao: true }
    if (e instanceof ChaveLoteReutilizadaError) return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false }
    console.error('[aureon] falha ao desfazer a decisão em lote.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível desfazer. Nada foi alterado.', requerRevisao: true }
  }
}

/**
 * Histórico de PIX/TED de uma contraparte (a pessoa do grupo escolhido), em TODAS as direções, bancos e situações — para a pessoa decidir com o quadro completo na frente. A identidade é o nome
 * normalizado extraído pelo molde comprovado do lançamento; sem molde, o texto completo normalizado. Só leitura: nunca classifica, nunca agrupa por semelhança.
 */
export async function obterHistoricoContraparte(db: Kysely<Database>, entrada: HistoricoContraparteInput, regime: RegimeLeitura = {}): Promise<HistoricoContraparteIpc> {
  try {
    const ctx = await montarContexto(db, regime)
    const grupo = [...ctx.grupos, ...ctx.gruposSemFinalidade].find((g) => g.ref === entrada.grupoRef)
    if (!grupo) return { estado: 'recusado', mensagem: 'Os movimentos mudaram desde que você abriu esta tela. Atualize e tente de novo.' }
    const identidade = (l: { texto: string; origemTipo: string }): string => extrairContraparteDoLancamento(l.texto, l.origemTipo)?.nomeNormalizado ?? `texto:${normalizarPalavraChave(l.texto)}`
    const alvo = identidade(grupo.membros[0]!)
    const doNome = ctx.linhas.filter((l) => /^(pix|ted)(\s|$|-)/.test(normalizarPalavraChave(l.texto)) && identidade(l) === alvo)
    const documentos = await nomesDosDocumentos(db, doNome.map((l) => l.documentoFisicoId))
    const movimentos: MovimentoHistoricoContraparteIpc[] = [...doNome]
      .sort((a, b) => a.dataBruta.localeCompare(b.dataBruta) || a.id - b.id)
      .map((l) => ({
        data: l.dataBruta,
        valor: dinheiro(Math.abs(l.centavos)),
        sentido: sentidoDe(l),
        instituicao: INSTITUICAO[l.origemTipo] ?? 'Movimentação',
        documentoNome: documentos.get(l.documentoFisicoId) ?? null,
        situacao: l.semFinalidade
          ? { tipo: 'sem-finalidade' }
          : estaResolvida(l)
            ? { tipo: 'classificada', categoria: l.categoria, subcategoria: l.subcategoria, tipoEconomico: l.tipoEconomico, origem: l.origemClassificacao }
            : { tipo: 'obrigatoria' }
      }))
    const soma = (s: 'entrada' | 'saida') => dinheiro(doNome.filter((l) => sentidoDe(l) === s).reduce((t, l) => t + Math.abs(l.centavos), 0))
    return { estado: 'ok', contraparte: grupo.rotulo, movimentos, totalEntradas: soma('entrada'), totalSaidas: soma('saida'), possivelmenteTruncado: grupo.possivelmenteTruncado }
  } catch {
    console.error('[aureon] não foi possível montar o histórico da contraparte.')
    return { estado: 'recusado', mensagem: 'Não foi possível montar o histórico. Nada foi alterado.' }
  }
}
