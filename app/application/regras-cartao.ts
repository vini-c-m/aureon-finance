import { sql, type Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { alterarRegraCartao, listarRegrasCartao, registrarSeAusente, type AlteracaoRegraCartao } from '../persistence/repositorio-regra-cartao.js'
import {
  chaveDoCartao,
  classificacaoPorRegraDeCartao,
  decisoesDeCartaoValidas,
  indexarRegras,
  provenienciaDaRegraCartao,
  type RegraCartao
} from '../domain/regra-cartao.js'
import { obterOrigemClassificacao, corrigirClassificacao } from '../persistence/repositorio-classificacao.js'
import { determinarFluxoFinanceiro } from '../domain/fluxo-financeiro.js'

/**
 * Regras de cartão da fatura Santander (decisão do usuário, que viaja SÓ no pacote protegido da base de conhecimento) — registro, alteração e aplicação ao histórico.
 *
 * - `garantirRegrasDeCartaoDoPacote`: registra as decisões do pacote já verificado e ativado, uma única vez (idempotente); nunca desfaz uma alteração posterior do usuário.
 * - `alterarRegra`: nova versão + histórico; devolve quantos lançamentos já gravados dependem do tratamento antigo (a reaplicação é explícita, com prévia).
 * - `aplicarRegrasDeCartaoAoHistorico`: leva as compras JÁ gravadas dos cartões com tratamento de aporte ao tratamento decidido. Decisão manual (inclusive
 *   aprendida) é preservada; não cria posição, ativo nem patrimônio; não toca valor, data, cartão, documento nem pagamento/crédito/encargo.
 */
export async function garantirRegrasDeCartaoDoPacote(db: Kysely<Database>, decisoes: unknown, agora?: Date): Promise<number> {
  let criadas = 0
  for (const d of decisoesDeCartaoValidas(decisoes)) if (await registrarSeAusente(db, d, agora)) criadas++
  return criadas
}

export async function obterRegrasDeCartao(db: Kysely<Database>): Promise<ReadonlyMap<string, RegraCartao>> {
  return indexarRegras(await listarRegrasCartao(db))
}

export interface ResultadoAlteracaoRegra {
  regra: RegraCartao
  /** Compras já gravadas deste cartão cuja classificação pode mudar na reaplicação (nada é reaplicado sozinho). */
  comprasDoCartao: number
}

export async function alterarRegra(db: Kysely<Database>, alteracao: AlteracaoRegraCartao): Promise<ResultadoAlteracaoRegra> {
  const regra = await alterarRegraCartao(db, alteracao)
  const candidatas = await entidadesDeCompraDoCartao(db, alteracao.cartao)
  return { regra, comprasDoCartao: candidatas.length }
}

/**
 * Classificação imposta pela regra de cartão a UMA entidade (compra de fatura Santander num cartão com tratamento de aporte), ou `null`. Usada pelo motor de
 * classificação (promoção, reavaliação) e pela aplicação ao histórico — uma única definição, para a reavaliação nunca retirar o que a regra pôs.
 */
export async function resolverClassificacaoPorCartao(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<{ cartao: string; versao: number; alvo: NonNullable<ReturnType<typeof classificacaoPorRegraDeCartao>> } | null> {
  const l = await sql<{ natureza: string | null; cartao: string | null; origemTipo: string }>`
    SELECT json_extract(ed.payload_json, '$.natureza') AS natureza, json_extract(ed.payload_json, '$.cartaoObservado') AS cartao, ip.tipo AS origemTipo
    FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id
    WHERE ed.id = ${entidadeDefinitivaId} AND ed.tipo = 'transacao'
  `.execute(db)
  const linha = l.rows[0]
  if (!linha || linha.origemTipo !== 'lancamento-fatura-santander' || linha.natureza === null) return null
  const chave = chaveDoCartao(linha.cartao)
  if (chave === null) return null
  const regra = (await obterRegrasDeCartao(db)).get(chave)
  const alvo = classificacaoPorRegraDeCartao(regra, linha.natureza)
  return alvo === null || !regra ? null : { cartao: chave, versao: regra.versao, alvo }
}

interface EntidadeDeCompra {
  id: number
  cartao: string
  centavos: number
  origemTipo: string
}

async function entidadesDeCompraDoCartao(db: Kysely<Database>, cartao?: string): Promise<EntidadeDeCompra[]> {
  const linhas = (
    await sql<{ id: number; cartao: string | null; centavos: number; origemTipo: string }>`
      SELECT ed.id AS id, json_extract(ed.payload_json, '$.cartaoObservado') AS cartao, ed.valor_principal_centavos AS centavos, ip.tipo AS origemTipo
      FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id
      WHERE ed.tipo = 'transacao' AND ed.excluida_em IS NULL AND ip.tipo = 'lancamento-fatura-santander'
        AND json_extract(ed.payload_json, '$.natureza') = 'compra'
      ORDER BY ed.id
    `.execute(db)
  ).rows
  return linhas
    .map((l) => ({ id: l.id, cartao: chaveDoCartao(l.cartao), centavos: l.centavos, origemTipo: l.origemTipo }))
    .filter((l): l is EntidadeDeCompra => l.cartao !== null && (cartao === undefined || l.cartao === cartao))
}

export interface ResultadoAplicacaoRegrasCartao {
  aplicada: boolean
  /** Compras gravadas em cartões com tratamento de aporte. */
  comprasEmCartaoDeAporte: number
  /** Já estão no tratamento decidido (nada a fazer). */
  semMudanca: number
  /** Passam (ou passaram) a Investimento / Cotas Gouveias, tipo AporteInvestimento. */
  reclassificadas: number
  /** Classificação manual (ou aprendida de decisão manual): preservada. Subconjunto: as que divergem do tratamento do cartão. */
  manualPreservada: number
  manualDivergenteDoCartao: number
  /** Têm natureza econômica estrutural já determinada (estorno, pagamento de fatura, transferência…): preservada. */
  naturezaEstruturalPreservada: number
  /** Soma (centavos, módulo) das compras que saem das despesas de consumo para aporte. */
  deslocadoParaAporteCentavos: number
  /** Compras de cartões de consumo classificadas como terceiros por decisão manual: preservadas (informativo para o usuário rever). */
  consumoComTratamentoDeTerceiros: number
}

const TIPOS_ESTRUTURAIS = new Set(['PagamentoFatura', 'Estorno', 'TransferenciaInterna', 'ResgateInvestimento'])

/**
 * Prévia (`aplicar: false`) ou aplicação. A aplicação passa por `corrigirClassificacao` (histórico de classificação de sempre, versão otimista) com origem
 * `regra` e proveniência `cartao-santander:<cartão>` + versão da regra; é idempotente (a segunda execução não encontra nada).
 */
export async function aplicarRegrasDeCartaoAoHistorico(db: Kysely<Database>, opcoes: { aplicar?: boolean } = {}): Promise<ResultadoAplicacaoRegrasCartao> {
  const aplicar = opcoes.aplicar === true
  const regras = indexarRegras(await listarRegrasCartao(db))
  const r: ResultadoAplicacaoRegrasCartao = {
    aplicada: aplicar,
    comprasEmCartaoDeAporte: 0,
    semMudanca: 0,
    reclassificadas: 0,
    manualPreservada: 0,
    manualDivergenteDoCartao: 0,
    naturezaEstruturalPreservada: 0,
    deslocadoParaAporteCentavos: 0,
    consumoComTratamentoDeTerceiros: 0
  }
  for (const e of await entidadesDeCompraDoCartao(db)) {
    const regra = regras.get(e.cartao)
    const alvo = classificacaoPorRegraDeCartao(regra, 'compra')
    const atual = await db.selectFrom('classificacao_financeira').select(['categoria', 'subcategoria', 'tipo_economico', 'tratamento']).where('entidade_definitiva_id', '=', e.id).executeTakeFirst()
    if (alvo === null) {
      if (regra?.ativa && regra.tratamento === 'consumo' && (atual as { tratamento?: string | null } | undefined)?.tratamento === 'terceiros') r.consumoComTratamentoDeTerceiros++
      continue
    }
    r.comprasEmCartaoDeAporte++
    const jaNoAlvo = atual?.categoria === alvo.categoria && atual?.subcategoria === alvo.subcategoria && atual?.tipo_economico === alvo.tipoEconomico
    const origem = await obterOrigemClassificacao(db, e.id)
    if (origem.origem === 'manual') {
      r.manualPreservada++
      if (!jaNoAlvo) r.manualDivergenteDoCartao++
      continue
    }
    if (jaNoAlvo) {
      r.semMudanca++
      continue
    }
    if (atual?.tipo_economico && TIPOS_ESTRUTURAIS.has(atual.tipo_economico)) {
      r.naturezaEstruturalPreservada++
      continue
    }
    r.reclassificadas++
    const antesExcluido = determinarFluxoFinanceiro(e.origemTipo, e.centavos, atual?.tipo_economico as never ?? null).tipo === 'excluido'
    if (!antesExcluido) r.deslocadoParaAporteCentavos += Math.abs(e.centavos)
    if (!aplicar) continue
    await corrigirClassificacao(
      db,
      e.id,
      origem.versao,
      { categoria: { acao: 'definir', valor: alvo.categoria }, subcategoria: { acao: 'definir', valor: alvo.subcategoria }, tipoEconomico: { acao: 'definir', valor: alvo.tipoEconomico } },
      { origem: 'regra', regraPadraoChave: provenienciaDaRegraCartao(e.cartao), regraPadraoVersaoAplicada: regra!.versao }
    )
  }
  return r
}

// ───────────────────────── R2: cartão novo na fatura Santander ─────────────────────────

/** Produto do cartão como a fatura imprime ("BLACK MASTERCARD contendo compras…" → "black mastercard"); `null` sem produto observado. */
export function produtoDoCartao(produtoObservado: string | null | undefined): string | null {
  if (!produtoObservado) return null
  const p = produtoObservado.split(/\s+contendo\b/i)[0]!.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
  return p === '' ? null : p
}

interface CompraDeCartaoComProduto {
  id: number
  cartao: string
  produto: string | null
  centavos: number
}

async function comprasSantanderComProduto(db: Kysely<Database>, entidadeId?: number): Promise<CompraDeCartaoComProduto[]> {
  const linhas = (
    await sql<{ id: number; cartao: string | null; produto: string | null; centavos: number }>`
      SELECT ed.id AS id, json_extract(ed.payload_json, '$.cartaoObservado') AS cartao, json_extract(ed.payload_json, '$.produtoObservado') AS produto, ed.valor_principal_centavos AS centavos
      FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id
      WHERE ed.tipo = 'transacao' AND ed.excluida_em IS NULL AND ip.tipo = 'lancamento-fatura-santander'
        AND json_extract(ed.payload_json, '$.natureza') = 'compra'
        AND (${entidadeId ?? null} IS NULL OR ed.id = ${entidadeId ?? null})
      ORDER BY ed.id
    `.execute(db)
  ).rows
  return linhas.map((l) => ({ id: l.id, cartao: chaveDoCartao(l.cartao), produto: produtoDoCartao(l.produto), centavos: l.centavos })).filter((l): l is CompraDeCartaoComProduto => l.cartao !== null)
}

/** Produtos (da fatura) em que já apareceu algum cartão com regra ESPECIAL ativa (tratamento diferente de consumo). */
async function produtosComCartaoEspecial(db: Kysely<Database>, regras: ReadonlyMap<string, RegraCartao>): Promise<Set<string>> {
  const especiais = new Set([...regras.values()].filter((r) => r.ativa && r.tratamento !== 'consumo').map((r) => r.cartao))
  if (especiais.size === 0) return new Set()
  return new Set((await comprasSantanderComProduto(db)).filter((c) => especiais.has(c.cartao) && c.produto !== null).map((c) => c.produto!))
}

/**
 * Compra de fatura Santander num cartão SEM regra, no MESMO produto em que existe um cartão com regra especial (hoje o de aporte). Pode ser a
 * reemissão desse cartão — ou um cartão de consumo novo: o Aureon não presume que seja aporte. Até a pessoa decidir o cartão (`decidirCartaoNovoSantander`), a compra recebe a classificação normal de loja.
 * Cartões de outro produto (em que nenhum cartão tem regra especial) seguem a classificação normal.
 */
export async function cartaoAguardaDecisao(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<boolean> {
  const [compra] = await comprasSantanderComProduto(db, entidadeDefinitivaId)
  if (!compra || compra.produto === null) return false
  const regras = await obterRegrasDeCartao(db)
  if (regras.has(compra.cartao)) return false
  return (await produtosComCartaoEspecial(db, regras)).has(compra.produto)
}

export interface CartaoNovoSantander {
  cartao: string
  produto: string
  compras: number
  totalCentavos: number
}

export async function listarCartoesNovosSantander(db: Kysely<Database>): Promise<{ cartoes: CartaoNovoSantander[]; cartoesComRegra: RegraCartao[] }> {
  const regras = await obterRegrasDeCartao(db)
  const produtos = await produtosComCartaoEspecial(db, regras)
  const porCartao = new Map<string, CartaoNovoSantander>()
  for (const c of await comprasSantanderComProduto(db)) {
    if (regras.has(c.cartao) || c.produto === null || !produtos.has(c.produto)) continue
    const atual = porCartao.get(c.cartao) ?? { cartao: c.cartao, produto: c.produto, compras: 0, totalCentavos: 0 }
    atual.compras++
    atual.totalCentavos += Math.abs(c.centavos)
    porCartao.set(c.cartao, atual)
  }
  return { cartoes: [...porCartao.values()].sort((a, b) => a.cartao.localeCompare(b.cartao)), cartoesComRegra: [...regras.values()].filter((r) => r.ativa) }
}

export type DecisaoCartaoNovo = { cartao: string; decisao: 'consumo' } | { cartao: string; decisao: 'substitui'; cartaoAnterior: string }

export class DecisaoCartaoNovoError extends Error {
  constructor(readonly codigo: 'cartao-nao-pendente' | 'cartao-anterior-sem-regra') {
    super(`cartão novo: ${codigo}`)
  }
}

/**
 * Registra a decisão da pessoa sobre o cartão novo como uma REGRA de cartão (versionada, com histórico): "substitui o cartão X" herda o tratamento e a atribuição de X;
 * "cartão de consumo" registra o tratamento de consumo. Não reclassifica nada sozinho — quem chama reaplica as regras de cartão e reavalia (ver `cartao-novo-santander.ts`).
 */
export async function registrarDecisaoCartaoNovo(db: Kysely<Database>, d: DecisaoCartaoNovo, agora = new Date()): Promise<RegraCartao> {
  const { cartoes } = await listarCartoesNovosSantander(db)
  if (!cartoes.some((c) => c.cartao === d.cartao)) throw new DecisaoCartaoNovoError('cartao-nao-pendente')
  const regras = await obterRegrasDeCartao(db)
  const anterior = d.decisao === 'substitui' ? regras.get(d.cartaoAnterior) : undefined
  if (d.decisao === 'substitui' && (!anterior || !anterior.ativa)) throw new DecisaoCartaoNovoError('cartao-anterior-sem-regra')
  await registrarSeAusente(
    db,
    {
      cartao: d.cartao,
      tratamento: anterior?.tratamento ?? 'consumo',
      atribuicaoEconomica: anterior?.atribuicaoEconomica ?? 'titular-principal',
      portadorDistinto: anterior?.portadorDistinto ?? false,
      observacao: anterior ? `Decisão do usuário: o cartão ${d.cartao} substitui o cartão ${anterior.cartao} (mesmo tratamento).` : `Decisão do usuário: o cartão ${d.cartao} é de consumo.`
    },
    agora
  )
  return (await obterRegrasDeCartao(db)).get(d.cartao)!
}

export interface AtribuicaoEconomicaDaTransacao {
  cartao: string
  /** O que o DOCUMENTO imprime como portador do cartão: identificação documental, nunca alterada pela regra. */
  portadorDocumental: string | null
  /** De quem é o gasto/aporte no acompanhamento financeiro, segundo a regra (nunca inferido do portador). */
  atribuicaoEconomica: 'titular-principal'
  tratamento: 'consumo' | 'aporte-cotas-gouveias'
  portadorDistinto: boolean
  regraVersao: number
}

/** Rastreia o que a regra de cartão decidiu para uma transação de fatura Santander: portador documental × atribuição econômica × tratamento. `null` sem regra ativa. */
export async function obterAtribuicaoEconomicaDaTransacao(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<AtribuicaoEconomicaDaTransacao | null> {
  const l = (
    await sql<{ cartao: string | null; titular: string | null }>`
      SELECT json_extract(ed.payload_json, '$.cartaoObservado') AS cartao, json_extract(ed.payload_json, '$.titularObservado') AS titular
      FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id
      WHERE ed.id = ${entidadeDefinitivaId} AND ip.tipo = 'lancamento-fatura-santander'
    `.execute(db)
  ).rows[0]
  const chave = chaveDoCartao(l?.cartao)
  if (!l || chave === null) return null
  const regra = (await obterRegrasDeCartao(db)).get(chave)
  if (!regra || !regra.ativa) return null
  return { cartao: chave, portadorDocumental: l.titular, atribuicaoEconomica: regra.atribuicaoEconomica, tratamento: regra.tratamento, portadorDistinto: regra.portadorDistinto, regraVersao: regra.versao }
}

export interface PossivelDuplicidadeDeAporte {
  compraDeCartaoId: number
  lancamentoBancarioId: number
  valorCentavos: number
}

/**
 * Aporte em Cotas Gouveias pago no cartão (compra de cartão com tratamento de aporte) e o MESMO valor lançado como aporte no mesmo destino por extrato bancário, em
 * competência igual ou vizinha: pode ser o mesmo dinheiro contado duas vezes. É só um alerta para a pessoa decidir — nada é excluído nem reclassificado sozinho.
 * O pagamento da fatura no extrato NÃO entra aqui: é `PagamentoFatura`, fora do fluxo, e é isso que evita a contagem dupla ordinária.
 */
export async function detectarPossiveisDuplicidadesDeAporte(db: Kysely<Database>): Promise<PossivelDuplicidadeDeAporte[]> {
  const linhas = (
    await sql<{ id: number; origemTipo: string; centavos: number; mes: number }>`
      SELECT ed.id AS id, ip.tipo AS origemTipo, ABS(ed.valor_principal_centavos) AS centavos, (ed.periodo_ano * 12 + ed.periodo_mes) AS mes
      FROM entidade_definitiva ed
      JOIN item_proposto ip ON ip.id = ed.item_proposto_id
      JOIN classificacao_financeira cf ON cf.entidade_definitiva_id = ed.id
      WHERE ed.tipo = 'transacao' AND ed.excluida_em IS NULL AND ed.periodo_ano IS NOT NULL
        AND cf.tipo_economico = 'AporteInvestimento' AND cf.subcategoria = 'Cotas Gouveias'
    `.execute(db)
  ).rows
  const cartao = linhas.filter((l) => l.origemTipo === 'lancamento-fatura-santander')
  const banco = linhas.filter((l) => l.origemTipo !== 'lancamento-fatura-santander')
  const achados: PossivelDuplicidadeDeAporte[] = []
  for (const c of cartao) for (const b of banco) if (c.centavos === b.centavos && Math.abs(c.mes - b.mes) <= 1) achados.push({ compraDeCartaoId: c.id, lancamentoBancarioId: b.id, valorCentavos: c.centavos })
  return achados
}
