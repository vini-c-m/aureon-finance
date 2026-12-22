import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarTaxonomia } from '../persistence/repositorio-taxonomia.js'
import { mesclarTaxonomia } from '../domain/taxonomia-padrao.js'
import { listarPadraoDespesasEfetivo } from './taxonomia-padrao.js'
import { determinarFluxoFinanceiro } from '../domain/fluxo-financeiro.js'
import { obterClassificacao, obterOrigemClassificacao, obterProvenienciaAprendidaTransacao } from '../persistence/repositorio-classificacao.js'
import { obterDadosAprendizadoTransacao, obterDadosAprendizadoTransacoes, type DadosAprendizadoTransacao } from '../persistence/repositorio-consulta.js'
import {
  listarRegras,
  motivoDesativacao,
  obterRegraPorId,
  obterRegraPorIdentidade,
  registrarDecisaoNaTransacao,
  registrarExcecaoNaTransacao
} from '../persistence/repositorio-regra-aprendida-transacao.js'
import {
  avaliarCorrecao,
  derivarPadrao,
  normalizarComplementoBancoA,
  divergeDoAlvo,
  resolverRegra,
  type Alvo,
  type EfeitoTransicao,
  type EventoParaAprendizado,
  type PadraoAprendivel,
  type StatusRegra
} from '../domain/aprendizado-classificacao-transacao.js'
import { LARGURA_TRUNCAMENTO_COMPLEMENTO as LARGURA_TRUNCAMENTO_SANTANDER } from '../ingestion/santander/estrutura.js'
import type { EsquecerRegraResult, ResultadoAprendizadoIpc, SugestaoAprendidaIpc } from './ipc-contract.js'
import { identidadeDoPadrao } from '../domain/aprendizado-classificacao-transacao.js'
import { buscarAprendidaBase } from '../persistence/repositorio-base-conhecimento.js'
import { mapaDeAliases } from '../persistence/repositorio-categoria-alias.js'
import { separarParcelaItau } from '../domain/impressao-compra.js'
import { chaveParCategoria } from '../domain/categoria-usuario.js'

/**
 * Aprendizado conservador de Despesas (S3) — ÚNICA cola entre o fluxo real (correção/promoção) e o domínio S1 + persistência S2.
 * Nenhuma lógica de elegibilidade, matching ou transição é decidida aqui: tudo vem de `derivarPadrao`/`avaliarCorrecao`/
 * `resolverRegra`/`aplicarDecisao` (via `registrarDecisaoNaTransacao`).
 *
 * Escopo (S3–S5): Despesas (saída) e Receitas (entrada), N1/N2/N3. N1 ativa na 1ª decisão; N2 (contraparte junto de marcador PIX/TED…) e
 * N3 (parte variável de 4+ dígitos) nascem CANDIDATAS e só se ativam na 2ª decisão humana compatível, conforme S1 (N3: identificador
 * realmente diferente). Candidata nunca classifica sozinha: vira SUGESTÃO que o usuário confirma (`obterSugestaoParaTransacao`).
 * O sentido vem SEMPRE do fluxo canônico sem tipo econômico (`montarEventoParaAprendizado`), nunca do tipo aprendido; só transações
 * (`entidade_definitiva.tipo = 'transacao'`): receita manual e proventos estruturados nunca passam por aqui. N3 fica para a S5 —
 * fora do escopo a correção nunca vira conhecimento e nenhuma regra é aplicada, mesmo que exista uma persistida.
 */

/** Evento do domínio a partir do que o documento realmente observou — o sentido vem do fluxo canônico SEM tipo econômico. */
export function montarEventoParaAprendizado(dados: DadosAprendizadoTransacao): EventoParaAprendizado {
  return {
    origemTipo: dados.origemTipo,
    // No Itaú a parcela pode vir colada ao nome; a identidade da compra é a descrição SEM ela (a 02/05 e a 03/05 são a mesma compra).
    descricao: dados.origemTipo === 'lancamento-fatura-itau' ? separarParcelaItau(dados.descricao).descricao : dados.descricao,
    // No extrato BB o detalhe traz data, hora e documento antes do nome — só o NOME é identidade. Nos demais formatos o complemento segue como veio.
    complemento: dados.origemTipo === 'lancamento-banco-a' ? normalizarComplementoBancoA(dados.complemento) : dados.complemento,
    fluxoSemTipo: determinarFluxoFinanceiro(dados.origemTipo, dados.centavos, null),
    larguraTruncamentoComplemento: dados.origemTipo === 'lancamento-santander' ? LARGURA_TRUNCAMENTO_SANTANDER : undefined
  }
}

/** Taxonomia efetiva (padrão do Aureon, que inclui Receitas/…, + referência importada) — a mesma que a UI lista. */
async function taxonomiaDespesas(db: Kysely<Database>) {
  // O par que o usuário renomeou deixou de existir — uma correção para o NOME ANTIGO não vira conhecimento (o nome novo já está na taxonomia persistida).
  const aliases = await mapaDeAliases(db)
  return mesclarTaxonomia(await listarPadraoDespesasEfetivo(db), await listarTaxonomia(db)).filter((e) => !aliases.has(chaveParCategoria(e.categoria, e.subcategoria)))
}

export interface RegraAprendidaAplicavel {
  regraId: number
  versao: number
  alvo: Alvo
}

/**
 * Regra aprendida ATIVA aplicável a uma Transação (promoção de ocorrência nova). `null` em qualquer dúvida: evento inelegível, fora do
 * escopo S3, sem regra, regra candidata/suspensa/desativada ou conflito de identidade (decisão do `resolverRegra`).
 */
/**
 *  (pós-homologação 2027): leitura única para varrer muitos grupos (revisão em lote). Os dados dos exemplos vêm em UMA consulta em lote e a regra de cada identidade é
 * lida uma vez; antes eram 2–3 consultas por grupo (2.575 grupos no perfil de dezembro). Só vale para uma leitura sem escrita no meio (resultado idêntico ao por-grupo).
 */
export interface LeituraAprendizadoEmLote {
  dados: Map<number, DadosAprendizadoTransacao>
  regras: Map<string, ReturnType<typeof obterRegraPorIdentidade>>
}
export async function prepararLeituraAprendizadoEmLote(db: Kysely<Database>, ids: readonly number[]): Promise<LeituraAprendizadoEmLote> {
  return { dados: await obterDadosAprendizadoTransacoes(db, ids), regras: new Map() }
}
async function dadosDoExemplo(db: Kysely<Database>, id: number, leitura?: LeituraAprendizadoEmLote): Promise<DadosAprendizadoTransacao | null> {
  if (leitura?.dados.has(id)) return leitura.dados.get(id)!
  return leitura ? null : obterDadosAprendizadoTransacao(db, id)
}
export function regraDaIdentidade(db: Kysely<Database>, padrao: Parameters<typeof obterRegraPorIdentidade>[1], leitura?: LeituraAprendizadoEmLote) {
  if (!leitura) return obterRegraPorIdentidade(db, padrao)
  const chave = identidadeDoPadrao(padrao)
  let r = leitura.regras.get(chave)
  if (!r) { r = obterRegraPorIdentidade(db, padrao); leitura.regras.set(chave, r) }
  return r
}
export async function dadosDoExemploEmLote(db: Kysely<Database>, id: number, leitura: LeituraAprendizadoEmLote) { return dadosDoExemplo(db, id, leitura) }

export async function resolverRegraAprendidaParaTransacao(db: Kysely<Database>, entidadeDefinitivaId: number, leitura?: LeituraAprendizadoEmLote): Promise<RegraAprendidaAplicavel | null> {
  const dados = await dadosDoExemplo(db, entidadeDefinitivaId, leitura)
  if (dados === null) return null
  const evento = montarEventoParaAprendizado(dados)
  const padrao = derivarPadrao(evento)
  if (!padrao.elegivel) return null

  const regra = await regraDaIdentidade(db, padrao, leitura)
  if (regra === null) return null
  const resolucao = resolverRegra(evento, [regra.estado])
  if (resolucao.tipo !== 'aplicar') return null
  return { regraId: regra.id, versao: regra.versao, alvo: resolucao.alvo }
}

/**
 * Regra aprendida EXPORTADA para o pacote (de outra instalação): mesma derivação de padrão e mesma identidade (origem + sentido + modo + texto) da regra local.
 * Só é consultada quando NÃO há regra local com essa identidade (a local, em qualquer estado, sempre vence: uma suspensa localmente não é ressuscitada pelo pacote).
 */
export async function resolverAprendidaDaBaseParaTransacao(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<{ id: number; versao: number; alvo: Alvo } | null> {
  const dados = await obterDadosAprendizadoTransacao(db, entidadeDefinitivaId)
  if (dados === null) return null
  const padrao = derivarPadrao(montarEventoParaAprendizado(dados))
  if (!padrao.elegivel) return null
  if ((await obterRegraPorIdentidade(db, padrao)) !== null) return null
  const base = await buscarAprendidaBase(db, { origemTipo: padrao.origemTipo, sentido: padrao.sentido, modo: padrao.modo, chave: padrao.chave })
  return base === null ? null : { id: base.id, versao: base.versao, alvo: { categoria: base.categoria, subcategoria: base.subcategoria, tipoEconomico: base.tipoEconomico } }
}

/**
 * O resultado reflete o ESTADO REAL da regra depois da decisão — `evidencia-registrada`/`ignorada` não são "aprendeu": numa regra ativa é a confirmação
 * de uma regra que vale; numa candidata, ainda falta decisão; numa suspensa/desativada, a decisão ficou só registrada (não memorizada).
 */
function resultadoParaIpc(efeito: EfeitoTransicao, status: StatusRegra | null, statusAnterior: StatusRegra | null = null): ResultadoAprendizadoIpc {
  switch (efeito) {
    case 'criada-ativa':
      return 'criada'
    case 'criada-candidata':
    case 'reaprendida-candidata':
      return 'candidata'
    case 'candidata-confirmada':
      return 'ativada'
    case 'regra-atualizada':
      return 'atualizada'
    case 'reaprendida':
      return 'reaprendida'
    case 'suspensa-segunda-correcao':
      return 'suspensa'
    case 'suspensa-divergencia':
      // Candidata suspensa por decisões divergentes: nunca foi uma regra ATIVA, então não é "contradição de regra aprendida".
      return statusAnterior === 'candidata' ? 'candidata-suspensa' : 'suspensa-contradicao'
    case 'evidencia-registrada':
    case 'ignorada':
      return status === 'ativa' ? 'confirmada' : status === 'candidata' ? 'candidata' : status === 'suspensa' ? 'nao-memorizada-conflito' : status === 'desativada' ? 'nao-memorizada-esquecida' : 'nenhum'
    default:
      return 'nenhum'
  }
}

/** Pedido de aprendizado: `padrao` (editor, sem "Só desta vez"), `lembrar-lote` (caixa marcada no lote) ou `voltar-a-lembrar` (botão explícito do aviso). */
export type PedidoAprendizado = 'padrao' | 'lembrar-lote' | 'voltar-a-lembrar'

/** A regra desta identidade decidiria uma ocorrência NOVA equivalente? Injetada por quem conhece o classificador (evita ciclo de importação). */
export type SondaEfetividade = (trx: Kysely<Database>, entidadeDefinitivaId: number, status: 'ativa' | 'candidata') => Promise<boolean>

/**
 * Uma regra inativa só é reaprendida por pedido EXPLÍCITO, e o que conta como explícito depende de POR QUE ela está inativa
 * - sem evidência (exclusão do documento que a sustentava): a nova decisão comum reaprende, como uma regra nova;
 * - esquecida por você (Esquecer, lote desfeito): só "Lembrar esta escolha" no lote ou "Voltar a lembrar";
 * - suspensa por decisões suas diferentes (divergência, correções que oscilam): só "Voltar a lembrar" (o lote nunca a reabre).
 */
async function podeReaprender(trx: Kysely<Database>, regra: { id: number; estado: { status: StatusRegra } }, pedido: PedidoAprendizado): Promise<boolean> {
  if (regra.estado.status === 'suspensa') return pedido === 'voltar-a-lembrar'
  if (regra.estado.status !== 'desativada') return false
  if (pedido !== 'padrao') return true
  return (await motivoDesativacao(trx, regra.id)) === 'sem-evidencia'
}

/** Confirma, depois de gravar, que a regra que o resultado anuncia realmente decidiria uma ocorrência nova igual; senão o resultado honesto é `registrada-protegida`. */
async function efetivo(trx: Kysely<Database>, entidadeDefinitivaId: number, resultado: ResultadoAprendizadoIpc, sonda: SondaEfetividade | undefined): Promise<ResultadoAprendizadoIpc> {
  if (sonda === undefined) return resultado
  const anunciaAtiva = resultado === 'criada' || resultado === 'ativada' || resultado === 'atualizada' || resultado === 'reaprendida' || resultado === 'confirmada'
  if (anunciaAtiva) return (await sonda(trx, entidadeDefinitivaId, 'ativa')) ? resultado : 'registrada-protegida'
  if (resultado === 'candidata') return (await sonda(trx, entidadeDefinitivaId, 'candidata')) ? resultado : 'registrada-protegida'
  return resultado
}

/**
 * O que ler ANTES de aplicar a correção (ela limpa a proveniência da ocorrência): se esta ocorrência tinha sido classificada por
 * alguma regra aprendida, e qual.
 */
export interface ContextoAprendizadoCorrecao {
  regraAnteriorId: number | null
}

export async function lerContextoAprendizadoCorrecao(trx: Kysely<Database>, entidadeDefinitivaId: number): Promise<ContextoAprendizadoCorrecao> {
  const proveniencia = await obterProvenienciaAprendidaTransacao(trx, entidadeDefinitivaId)
  return { regraAnteriorId: proveniencia?.regraId ?? null }
}

/**
 * Registra, NA MESMA transação da correção da ocorrência (já aplicada em `trx`), o que ela significa para o conhecimento:
 * - `soDestaVez`: só registra a exceção — nunca ensina, confirma, contradiz nem suspende;
 * - sem mudança efetiva: nada;
 * - mudança com categoria definida explicitamente nesta correção e alvo aprendível: `ensino` (a máquina de estados decide se cria,
 *   atualiza ou suspende — `aplicadaPelaRegra` quando a ocorrência vinha DESTA regra);
 * - ocorrência classificada por uma regra ATIVA, corrigida para algo que diverge do alvo aplicado e SEM novo alvo aprendível seguro:
 *   `contradicao` (suspende na hora). "Não aprendível" sozinho nunca suspende: precisa haver proveniência E divergência real.
 * Qualquer erro propaga e desfaz a correção junto (atomicidade correção + aprendizado).
 */
export async function registrarAprendizadoDaCorrecao(
  trx: Kysely<Database>,
  args: {
    entidadeDefinitivaId: number
    contexto: ContextoAprendizadoCorrecao
    alterado: boolean
    soDestaVez: boolean
    /** Categoria OU subcategoria definida explicitamente nesta correção (só então a correção pode virar conhecimento). */
    categoriaDefinidaNestaCorrecao: boolean
    /** De onde vem o pedido de aprender (padrão: editor comum). */
    pedido?: PedidoAprendizado
    /** Verificação de efetividade depois de gravar (o editor e o lote a injetam). */
    sonda?: SondaEfetividade
  }
): Promise<ResultadoAprendizadoIpc> {
  const { entidadeDefinitivaId, contexto } = args
  const pedido = args.pedido ?? 'padrao'
  const dados = await obterDadosAprendizadoTransacao(trx, entidadeDefinitivaId)
  if (dados === null) return 'nenhum'

  const evento = montarEventoParaAprendizado(dados)
  const padraoEvento = derivarPadrao(evento)

  if (args.soDestaVez) {
    await registrarExcecaoNaTransacao(trx, { entidadeDefinitivaId, padrao: padraoEvento.elegivel ? padraoEvento : undefined })
    return 'so-desta-vez'
  }
  if (pedido === 'voltar-a-lembrar') return voltarALembrar(trx, entidadeDefinitivaId, evento, args.sonda)
  if (!args.alterado) return 'nenhum'

  const final = await obterClassificacao(trx, entidadeDefinitivaId)
  const avaliacao =
    args.categoriaDefinidaNestaCorrecao && padraoEvento.elegivel
      ? avaliarCorrecao(evento, { categoria: final.categoria, subcategoria: final.subcategoria, tipoEconomico: final.tipoEconomico }, await taxonomiaDespesas(trx))
      : null
  if (avaliacao === null || !avaliacao.aprendivel) {
    const r = await contradizerRegraAplicada(trx, entidadeDefinitivaId, contexto, final)
    // Categoria escolhida, mas a decisão não pode virar conhecimento: dizer isso (antes era silêncio).
    return r === 'nenhum' && args.categoriaDefinidaNestaCorrecao ? 'nao-memorizada-restricao' : r
  }

  const regra = await obterRegraPorIdentidade(trx, avaliacao.padrao)
  if (regra !== null && (await podeReaprender(trx, regra, pedido))) {
    return efetivo(trx, entidadeDefinitivaId, await reaprender(trx, regra, entidadeDefinitivaId, avaliacao.alvo, avaliacao.padrao), args.sonda)
  }
  const resultado = await registrarDecisaoNaTransacao(trx, {
    padrao: avaliacao.padrao,
    decisao: {
      tipo: 'ensino',
      eventoId: String(entidadeDefinitivaId),
      alvo: avaliacao.alvo,
      variaveis: avaliacao.padrao.variaveis,
      aplicadaPelaRegra: regra !== null && contexto.regraAnteriorId === regra.id
    },
    versaoEsperada: regra?.versao ?? 0,
    origemEntidadeDefinitivaId: entidadeDefinitivaId
  })
  if (!resultado.sucesso) throw new Error('conflito de versão da regra aprendida dentro da transação de correção')
  return efetivo(trx, entidadeDefinitivaId, resultadoParaIpc(resultado.efeito, resultado.status, regra?.estado.status ?? null), args.sonda)
}

async function reaprender(trx: Kysely<Database>, regra: { versao: number; estado: { padrao: PadraoAprendivel } }, entidadeDefinitivaId: number, alvo: Alvo, padraoEvento: PadraoAprendivel): Promise<ResultadoAprendizadoIpc> {
  const r = await registrarDecisaoNaTransacao(trx, {
    padrao: regra.estado.padrao,
    decisao: { tipo: 'reaprendizado', eventoId: String(entidadeDefinitivaId), alvo, variaveis: padraoEvento.variaveis },
    versaoEsperada: regra.versao,
    origemEntidadeDefinitivaId: entidadeDefinitivaId
  })
  if (!r.sucesso) throw new Error('conflito de versão da regra aprendida dentro da transação de correção')
  return resultadoParaIpc(r.efeito, r.status)
}

/**
 * "Voltar a lembrar": usa a classificação que a pessoa salvou NESTA movimentação (decisão manual direta, nunca a reaplicada por regra) para reaprender a regra
 * inativa da mesma identidade. Nada é gravado quando a regra não está inativa (2º clique, outra aba): devolve o estado real, sem nova evidência nem nova versão.
 */
async function voltarALembrar(trx: Kysely<Database>, entidadeDefinitivaId: number, evento: EventoParaAprendizado, sonda: SondaEfetividade | undefined): Promise<ResultadoAprendizadoIpc> {
  const [origem, proveniencia, final] = await Promise.all([
    obterOrigemClassificacao(trx, entidadeDefinitivaId),
    obterProvenienciaAprendidaTransacao(trx, entidadeDefinitivaId),
    obterClassificacao(trx, entidadeDefinitivaId)
  ])
  if (origem.origem !== 'manual' || proveniencia !== null) return 'nenhum'
  const avaliacao = avaliarCorrecao(evento, { categoria: final.categoria, subcategoria: final.subcategoria, tipoEconomico: final.tipoEconomico }, await taxonomiaDespesas(trx))
  if (!avaliacao.aprendivel) return 'nao-memorizada-restricao'
  const regra = await obterRegraPorIdentidade(trx, avaliacao.padrao)
  if (regra === null) return 'nenhum'
  if (!(await podeReaprender(trx, regra, 'voltar-a-lembrar'))) return efetivo(trx, entidadeDefinitivaId, resultadoParaIpc('ignorada', regra.estado.status), sonda)
  return efetivo(trx, entidadeDefinitivaId, await reaprender(trx, regra, entidadeDefinitivaId, avaliacao.alvo, avaliacao.padrao), sonda)
}

/**
 * Sem novo alvo aprendível seguro: se a ocorrência vinha de uma regra aprendida ATIVA e a classificação final diverge do alvo que ela
 * aplicou, a decisão humana provou que a regra errou → `contradicao` (suspende na hora). Sem proveniência, ou sem divergência real
 * (mesma categoria/subcategoria e tipo compatível, ex.: só tipo `Despesa`/`null`), nada acontece: "não aprendível" ≠ "contradição".
 */
async function contradizerRegraAplicada(
  trx: Kysely<Database>,
  entidadeDefinitivaId: number,
  contexto: ContextoAprendizadoCorrecao,
  final: { categoria: string | null; subcategoria: string | null; tipoEconomico: string | null }
): Promise<ResultadoAprendizadoIpc> {
  if (contexto.regraAnteriorId === null) return 'nenhum'
  const regra = await obterRegraPorId(trx, contexto.regraAnteriorId)
  if (regra === null || regra.estado.status !== 'ativa') return 'nenhum'
  if (!divergeDoAlvo(regra.estado.alvo, regra.estado.padrao.sentido, final)) return 'nenhum'

  const resultado = await registrarDecisaoNaTransacao(trx, {
    padrao: regra.estado.padrao,
    decisao: { tipo: 'contradicao', eventoId: String(entidadeDefinitivaId) },
    versaoEsperada: regra.versao,
    origemEntidadeDefinitivaId: entidadeDefinitivaId
  })
  if (!resultado.sucesso) throw new Error('conflito de versão da regra aprendida dentro da transação de correção')
  return resultadoParaIpc(resultado.efeito, resultado.status, 'ativa')
}

const SEM_CLASSIFICACAO = (c: { categoria: string | null; subcategoria: string | null; tipoEconomico: string | null }) =>
  c.categoria === null && c.subcategoria === null && c.tipoEconomico === null

function sugestaoDe(estado: { alvo: Alvo; padrao: { nivel: string } }): SugestaoAprendidaIpc {
  return { categoria: estado.alvo.categoria, subcategoria: estado.alvo.subcategoria, tipoEconomico: estado.alvo.tipoEconomico, nivel: estado.padrao.nivel as 'N2' | 'N3' }
}

export async function idsComExcecao(db: Kysely<Database>, ids: readonly number[]): Promise<Set<number>> {
  const set = new Set<number>()
  for (let i = 0; i < ids.length; i += 500) {
    const linhas = await db
      .selectFrom('regra_aprendida_classificacao_transacao_excecao')
      .select('entidade_definitiva_id')
      .where('entidade_definitiva_id', 'in', ids.slice(i, i + 500) as number[])
      .execute()
    for (const l of linhas) set.add(l.entidade_definitiva_id)
  }
  return set
}

/**
 * Sugestão de uma regra CANDIDATA (N2/N3) para uma ocorrência SEM nenhuma classificação: nunca aplica sozinha. Some quando a ocorrência já
 * tem classificação (de qualquer origem), quando não corresponde exatamente à identidade da candidata ou quando o usuário a recusou
 * (registro de exceção — a ocorrência não conta como evidência nem contradição).
 */
export async function obterSugestaoParaTransacao(db: Kysely<Database>, entidadeDefinitivaId: number, leitura?: LeituraAprendizadoEmLote): Promise<SugestaoAprendidaIpc | null> {
  const dados = await dadosDoExemplo(db, entidadeDefinitivaId, leitura)
  if (dados === null) return null
  const padrao = derivarPadrao(montarEventoParaAprendizado(dados))
  if (!padrao.elegivel) return null
  const regra = await regraDaIdentidade(db, padrao, leitura)
  if (regra === null || regra.estado.status !== 'candidata') return null
  if (!SEM_CLASSIFICACAO(await obterClassificacao(db, entidadeDefinitivaId))) return null
  if ((await idsComExcecao(db, [entidadeDefinitivaId])).size > 0) return null
  return sugestaoDe(regra.estado)
}

/** Anexa `sugestaoAprendida` às movimentações SEM classificação (uma leitura das candidatas; nada é feito quando não há candidata). */
export async function anexarSugestoesAprendidas<T extends { id: number; categoria: string | null; subcategoria: string | null; tipoEconomico: string | null }>(
  db: Kysely<Database>,
  movimentacoes: readonly T[]
): Promise<Array<T & { sugestaoAprendida?: SugestaoAprendidaIpc | null }>> {
  const candidatas = (await listarRegras(db)).filter((r) => r.estado.status === 'candidata')
  if (candidatas.length === 0) return [...movimentacoes]
  const porIdentidade = new Map(candidatas.map((r) => [identidadeDoPadrao(r.estado.padrao), r.estado]))
  const semClassificacao = movimentacoes.filter(SEM_CLASSIFICACAO).map((m) => m.id)
  const [dados, excecoes] = await Promise.all([obterDadosAprendizadoTransacoes(db, semClassificacao), idsComExcecao(db, semClassificacao)])
  return movimentacoes.map((m) => {
    const d = dados.get(m.id)
    if (d === undefined || excecoes.has(m.id)) return m
    const padrao = derivarPadrao(montarEventoParaAprendizado(d))
    const estado = padrao.elegivel ? porIdentidade.get(identidadeDoPadrao(padrao)) : undefined
    return estado === undefined ? m : { ...m, sugestaoAprendida: sugestaoDe(estado) }
  })
}

/** "Não aplicar": a ocorrência não vira classificação nem evidência (registro de exceção, sem tocar a regra); a sugestão deixa de aparecer. */
export async function recusarSugestaoAprendidaIpc(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<EsquecerRegraResult> {
  return db.transaction().execute(async (trx) => {
    if ((await obterSugestaoParaTransacao(trx, entidadeDefinitivaId)) === null) return { sucesso: false as const, mensagem: 'Esta sugestão não está mais disponível.' }
    const dados = await obterDadosAprendizadoTransacao(trx, entidadeDefinitivaId)
    const padrao = dados === null ? null : derivarPadrao(montarEventoParaAprendizado(dados))
    await registrarExcecaoNaTransacao(trx, { entidadeDefinitivaId, padrao: padrao?.elegivel ? padrao : undefined })
    return { sucesso: true as const, desativada: false }
  })
}

/**
 * "Esquecer regra" (ação humana explícita) a partir de uma ocorrência classificada por ela: a regra vira `desativada` — nada é apagado
 * (regra, evidências e histórico ficam) e ocorrências NOVAS deixam de recebê-la. Ocorrências já classificadas não mudam.
 */
export async function esquecerRegraAprendidaIpc(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<EsquecerRegraResult> {
  return db.transaction().execute(async (trx) => {
    const proveniencia = await obterProvenienciaAprendidaTransacao(trx, entidadeDefinitivaId)
    if (proveniencia === null) return { sucesso: false as const, mensagem: 'Esta movimentação não foi classificada por uma regra aprendida.' }
    const regra = await obterRegraPorId(trx, proveniencia.regraId)
    if (regra === null) return { sucesso: false as const, mensagem: 'A regra aprendida não foi encontrada.' }

    const resultado = await registrarDecisaoNaTransacao(trx, {
      padrao: regra.estado.padrao,
      decisao: { tipo: 'desativacao' },
      versaoEsperada: regra.versao,
      origemEntidadeDefinitivaId: entidadeDefinitivaId
    })
    if (!resultado.sucesso) return { sucesso: false as const, mensagem: 'A regra foi alterada em outro lugar. Recarregue e tente novamente.' }
    return { sucesso: true as const, desativada: resultado.alterado && resultado.status === 'desativada' }
  })
}

// ───────────────────────── lote com "lembrar esta escolha" (opt-in) ─────────────────────────

/**
 * O que `lembrar` faria com UM exemplo do grupo, sem gravar nada: o nível do padrão (N1 = texto exato; N2/N3 = candidata, só ativa com uma 2ª decisão
 * compatível) e se o alvo escolhido é aprendível (categoria na taxonomia, tipo compatível com o sentido, sem natureza estrutural). `null` = não ensina.
 */
export type PrevisaoEnsinoLote = { ensina: true; nivel: 'N1' | 'N2' | 'N3'; ativaNaHora: boolean } | { ensina: false; motivo: 'padrao-inelegivel' | 'alvo-nao-aprendivel' }

export async function preverEnsinoDoLote(
  db: Kysely<Database>,
  exemploId: number,
  alvo: { categoria: string | null; subcategoria: string | null; tipoEconomico: string | null }
): Promise<PrevisaoEnsinoLote> {
  const dados = await obterDadosAprendizadoTransacao(db, exemploId)
  if (dados === null) return { ensina: false, motivo: 'padrao-inelegivel' }
  const evento = montarEventoParaAprendizado(dados)
  const padrao = derivarPadrao(evento)
  if (!padrao.elegivel) return { ensina: false, motivo: 'padrao-inelegivel' }
  const avaliacao = avaliarCorrecao(evento, { categoria: alvo.categoria, subcategoria: alvo.subcategoria, tipoEconomico: alvo.tipoEconomico }, await taxonomiaDespesas(db))
  if (!avaliacao.aprendivel) return { ensina: false, motivo: 'alvo-nao-aprendivel' }
  return { ensina: true, nivel: padrao.nivel as 'N1' | 'N2' | 'N3', ativaNaHora: padrao.nivel === 'N1' }
}

/**
 * Gancho do lote (registrar): o EXEMPLO do grupo vira UMA decisão de ensino — nunca uma por movimento (os demais são só replicação). A caixa "Lembrar esta escolha" é pedido
 * explícito (`lembrar-lote`): reaprende regra esquecida, nunca regra suspensa por conflito. Devolve o resultado real.
 */
export function ensinoDoLote(sonda?: SondaEfetividade) {
  return {
    contexto: (trx: Kysely<Database>, entidadeDefinitivaId: number) => lerContextoAprendizadoCorrecao(trx, entidadeDefinitivaId),
    aplicar: (trx: Kysely<Database>, contexto: unknown, args: { entidadeDefinitivaId: number; alterado: boolean }): Promise<ResultadoAprendizadoIpc> =>
      registrarAprendizadoDaCorrecao(trx, {
        entidadeDefinitivaId: args.entidadeDefinitivaId,
        contexto: contexto as ContextoAprendizadoCorrecao,
        alterado: args.alterado,
        soDestaVez: false,
        categoriaDefinidaNestaCorrecao: true,
        pedido: 'lembrar-lote',
        ...(sonda ? { sonda } : {})
      })
  }
}

/**
 * Gancho do lote (reverter): se o lote ensinou (o item-exemplo tem evidência vigente criada a partir do nascimento do lote) E a regra não foi mexida por
 * nenhuma decisão posterior (a última transição do histórico veio deste exemplo), ela é DESATIVADA — nada é apagado; decisão posterior de outra ocorrência
 * nunca é desfeita aqui. Devolve se desativou.
 */
export async function desfazerEnsinoDoLote(trx: Kysely<Database>, args: { entidadeExemploId: number; loteCriadoEm: string }): Promise<boolean> {
  const dados = await obterDadosAprendizadoTransacao(trx, args.entidadeExemploId)
  if (dados === null) return false
  const padrao = derivarPadrao(montarEventoParaAprendizado(dados))
  if (!padrao.elegivel) return false
  const regra = await obterRegraPorIdentidade(trx, padrao)
  if (regra === null || regra.estado.status === 'desativada') return false
  const evidencia = await trx
    .selectFrom('regra_aprendida_classificacao_transacao_evidencia')
    .select('id')
    .where('regra_id', '=', regra.id)
    .where('entidade_definitiva_id', '=', args.entidadeExemploId)
    .where('vigente', '=', 1)
    .where('registrado_em', '>=', args.loteCriadoEm)
    .executeTakeFirst()
  if (!evidencia) return false
  const ultima = await trx
    .selectFrom('regra_aprendida_classificacao_transacao_historico')
    .select(['origem_entidade_definitiva_id'])
    .where('regra_id', '=', regra.id)
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst()
  if (!ultima || ultima.origem_entidade_definitiva_id !== args.entidadeExemploId) return false
  const r = await registrarDecisaoNaTransacao(trx, { padrao: regra.estado.padrao, decisao: { tipo: 'desativacao' }, versaoEsperada: regra.versao, origemEntidadeDefinitivaId: args.entidadeExemploId })
  return r.sucesso && r.alterado
}
