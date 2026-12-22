import { canonizarDescricaoHistorico, ancoraDaCompra } from '../../domain/chave-historico.js'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import type { EntradaRegra, EntradaTaxonomia } from '../../domain/taxonomia.js'
import { comercianteCanonico, impressaoMes, impressaoPlano, type BancoCompra } from '../../domain/impressao-compra.js'
import type { ImpressaoCompraFonte } from '../../domain/base-conhecimento.js'
import {
  ABA_HISTORICO_CLASSIFICADO,
  ABA_PLANO_DE_CONTAS,
  ABA_TAB_REGRAS,
  COLUNA_HISTORICO_BANCO,
  COLUNA_HISTORICO_CATEGORIA,
  COLUNA_HISTORICO_CONTA,
  COLUNA_HISTORICO_DATA,
  COLUNA_HISTORICO_DESCRICAO,
  COLUNA_HISTORICO_DESPESA,
  COLUNA_HISTORICO_RECEITA,
  COLUNA_HISTORICO_SUBCATEGORIA,
  COLUNA_PLANO_CATEGORIA,
  COLUNA_PLANO_SUBCATEGORIA,
  COLUNA_REGRA_CATEGORIA,
  COLUNA_REGRA_PALAVRA_CHAVE,
  COLUNA_REGRA_SUBCATEGORIA,
  LINHA_CABECALHO_HISTORICO,
  normalizarTexto
} from './estrutura.js'

/** Lançado quando a aba esperada não existe no workbook — nunca importa "melhor esforço" de estrutura não reconhecida. */
export class AbaTaxonomiaNaoEncontradaError extends Error {}

/**
 * Extrai a taxonomia (Plano de Contas) de um workbook real do usuário.
 * Linha estruturalmente vazia (categoria E subcategoria ausentes) é
 * ignorada — não observada no exemplar real, mas não deve virar entrada
 * fantasma. Nenhuma normalização além de trim: grafia é preservada tal
 * como o usuário registrou (reconciliação de divergência é
 * responsabilidade do domínio, não da extração).
 */
export async function extrairPlanoDeContas(bytes: Uint8Array): Promise<EntradaTaxonomia[]> {
  const workbook = await carregarWorkbook(bytes)
  const worksheet = workbook.getWorksheet(ABA_PLANO_DE_CONTAS)
  if (!worksheet) {
    throw new AbaTaxonomiaNaoEncontradaError(`aba "${ABA_PLANO_DE_CONTAS}" não encontrada`)
  }

  const entradas: EntradaTaxonomia[] = []
  const totalLinhas = worksheet.rowCount
  // Linha 1 é o cabeçalho (vazio no exemplar real, mas nunca dado) — dados começam na linha 2, mesma convenção de Banco A/C6.
  for (let numeroLinha = 2; numeroLinha <= totalLinhas; numeroLinha++) {
    const row = worksheet.getRow(numeroLinha)
    const categoria = normalizarTexto(row.getCell(COLUNA_PLANO_CATEGORIA).value)
    const subcategoria = normalizarTexto(row.getCell(COLUNA_PLANO_SUBCATEGORIA).value)
    if (categoria === '' && subcategoria === '') continue
    entradas.push({ categoria, subcategoria })
  }
  return entradas
}

/**
 * Extrai a seed histórica de regras (TabRegras) de um workbook real do
 * usuário. `palavraChave`/`categoria`/`subcategoria` chegam tal como
 * registrados pelo usuário — placeholders ("Analisar") e divergências
 * contra o Plano de Contas nunca são filtrados aqui; reconciliação
 * (`app/domain/taxonomia.ts` `reconciliarRegras`) decide o estado depois.
 */
export async function extrairTabRegras(bytes: Uint8Array): Promise<EntradaRegra[]> {
  const workbook = await carregarWorkbook(bytes)
  const worksheet = workbook.getWorksheet(ABA_TAB_REGRAS)
  if (!worksheet) {
    throw new AbaTaxonomiaNaoEncontradaError(`aba "${ABA_TAB_REGRAS}" não encontrada`)
  }

  const entradas: EntradaRegra[] = []
  const totalLinhas = worksheet.rowCount
  // Linha 1 é o cabeçalho ("Palavra-Chave"/"Categoria"/"Tipo") — dados começam na linha 2.
  for (let numeroLinha = 2; numeroLinha <= totalLinhas; numeroLinha++) {
    const row = worksheet.getRow(numeroLinha)
    const palavraChave = normalizarTexto(row.getCell(COLUNA_REGRA_PALAVRA_CHAVE).value)
    const categoria = normalizarTexto(row.getCell(COLUNA_REGRA_CATEGORIA).value)
    const subcategoria = normalizarTexto(row.getCell(COLUNA_REGRA_SUBCATEGORIA).value)
    if (palavraChave === '' && categoria === '' && subcategoria === '') continue
    entradas.push({ palavraChave, categoria, subcategoria })
  }
  return entradas
}

/**
 * Extrai conhecimento determinístico adicional do histórico já classificado
 * pelo próprio usuário (aba Extrato — pós-F3-F: "não
 * desperdiçar" esse conhecimento). Cada linha com Descrição + Categoria +
 * Subcategoria preenchidas vira uma `EntradaRegra` cuja "palavra-chave" é a
 * própria descrição completa (nunca um token extraído/heurístico — extrair
 * merchant de uma descrição de banco seria heurística nova, fora de
 * escopo). Linha com Categoria OU Subcategoria ausente é evidência
 * incompleta e é ignorada aqui — nunca inventa o campo que falta.
 *
 * Consistência (mesma descrição normalizada → SEMPRE a mesma Categoria/
 * Subcategoria) é responsabilidade de quem reconcilia
 * (`app/domain/taxonomia.ts` `reconciliarRegras`, já feito para TabRegras
 * na F3-E): combinar esta lista com a de TabRegras antes de reconciliar
 * detecta automaticamente tanto inconsistência interna do histórico quanto
 * divergência entre histórico e TabRegras — sem nenhum código novo de
 * votação por maioria.
 */
export async function extrairHistoricoClassificado(bytes: Uint8Array): Promise<EntradaRegra[]> {
  const workbook = await carregarWorkbook(bytes)
  const worksheet = workbook.getWorksheet(ABA_HISTORICO_CLASSIFICADO)
  if (!worksheet) {
    throw new AbaTaxonomiaNaoEncontradaError(`aba "${ABA_HISTORICO_CLASSIFICADO}" não encontrada`)
  }

  const entradas: EntradaRegra[] = []
  const totalLinhas = worksheet.rowCount
  for (let numeroLinha = LINHA_CABECALHO_HISTORICO + 1; numeroLinha <= totalLinhas; numeroLinha++) {
    const row = worksheet.getRow(numeroLinha)
    const descricao = textoDaCelula(row.getCell(COLUNA_HISTORICO_DESCRICAO).value)
    const categoria = textoDaCelula(row.getCell(COLUNA_HISTORICO_CATEGORIA).value)
    const subcategoria = textoDaCelula(row.getCell(COLUNA_HISTORICO_SUBCATEGORIA).value)
    if (descricao === '' || categoria === '' || subcategoria === '') continue
    entradas.push({ palavraChave: descricao, categoria, subcategoria })
  }
  return entradas
}

/** Sentido financeiro de uma linha do histórico do usuário — `null` quando a própria linha não o comprova. */
export type SentidoHistorico = 'entrada' | 'saida'

export interface EntradaHistoricoComSentido extends EntradaRegra {
  sentido: SentidoHistorico | null
}

/**
 * Texto de célula que também entende texto formatado (`{ richText: [...] }`), hiperlink (`{ text }`) e fórmula (`{ result }`). O
 * `normalizarTexto` direto transforma esses objetos em "[object Object]" — defeito observado no histórico real numa célula de Categoria
 * (o extrator legado `extrairHistoricoClassificado` ainda o tem; a correção dele fica para a etapa que muda o motor, E2).
 */
function textoDaCelula(valor: unknown): string {
  const v = valorCelula(valor as Parameters<typeof valorCelula>[0]) as unknown
  if (v !== null && typeof v === 'object') {
    if ('richText' in v && Array.isArray((v as { richText: unknown }).richText)) return normalizarTexto((v as { richText: Array<{ text?: unknown }> }).richText.map((p) => String(p.text ?? '')).join(''))
    if ('text' in v) return normalizarTexto((v as { text: unknown }).text)
    return ''
  }
  return normalizarTexto(v)
}

function numeroDaCelula(valor: unknown): number | null {
  const v = valorCelula(valor as Parameters<typeof valorCelula>[0])
  return typeof v === 'number' && Number.isFinite(v) && v !== 0 ? v : null
}

/**
 * Sentido pelas colunas "Receita"/"Despesa" da própria linha (base de conhecimento, E1). Só uma das duas preenchida comprova o sentido:
 * receita positiva = entrada; despesa positiva = saída; despesa NEGATIVA = entrada (é como o usuário lança um estorno — comprovado no
 * histórico real: a compra parcelada "X 02/06" é despesa positiva e o estorno "X" é despesa negativa). As duas preenchidas, nenhuma, ou
 * célula não numérica → `null` (nunca adivinhado). O VALOR em si nunca sai desta função.
 */
export function sentidoDaLinhaHistorico(receita: unknown, despesa: unknown): SentidoHistorico | null {
  const r = numeroDaCelula(receita)
  const d = numeroDaCelula(despesa)
  if (r !== null && d === null) return r > 0 ? 'entrada' : 'saida'
  if (d !== null && r === null) return d > 0 ? 'saida' : 'entrada'
  return null
}

/**
 * Mesma leitura de `extrairHistoricoClassificado`, acrescida do SENTIDO de cada linha (gerador da base de conhecimento, E1). Data, ano, mês,
 * banco, conta e valores nunca são devolvidos: as colunas de valor são lidas apenas para derivar o sentido.
 */
export async function extrairHistoricoComSentido(bytes: Uint8Array): Promise<EntradaHistoricoComSentido[]> {
  return (await extrairHistoricoComApoio(bytes, { canonico: false })).map(({ ancora: _ancora, plano: _plano, ...entrada }) => entrada)
}

/**
 * Observação INDEPENDENTE do histórico (base de conhecimento): a mesma linha, com a descrição CANÔNICA (F3: sem índice de cartão, data de compra, valor final
 * nem parcela) e uma âncora opaca que identifica a COMPRA, não a parcela. As parcelas de uma compra repetem a mesma âncora — são UMA decisão do usuário, não
 * três. Serve só para CONTAR evidência independente na montagem (ver `MIN_APOIO_INDEPENDENTE`); é uma impressão digital curta que nunca entra no pacote, e a
 * data/valor continuam sem sair da extração.
 */
export interface EntradaHistoricoComApoio extends EntradaHistoricoComSentido {
  ancora: string | null
  /** Total de parcelas quando a linha é uma parcela; a regra de continuidade usa só isto — nunca a data nem o valor. */
  plano: number | null
}

/** Data da linha (célula Date ou texto "dd/mm/aaaa") → mês absoluto e AAAA-MM-DD; só para a âncora, nunca devolvidos. */
function dataDaLinha(valor: unknown): { mes: number; iso: string } | null {
  let d: Date | null = null
  if (valor instanceof Date) d = valor
  else if (typeof valor === 'string') {
    const m = /^\s*(\d{2})\/(\d{2})\/(\d{4})/.exec(valor)
    if (m) d = new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])))
  }
  return d === null || Number.isNaN(d.getTime()) ? null : { mes: d.getUTCFullYear() * 12 + d.getUTCMonth(), iso: d.toISOString().slice(0, 10) }
}

export async function extrairHistoricoComApoio(bytes: Uint8Array, opcoes: { canonico?: boolean } = {}): Promise<EntradaHistoricoComApoio[]> {
  const canonico = opcoes.canonico !== false
  const workbook = await carregarWorkbook(bytes)
  const worksheet = workbook.getWorksheet(ABA_HISTORICO_CLASSIFICADO)
  if (!worksheet) {
    throw new AbaTaxonomiaNaoEncontradaError(`aba "${ABA_HISTORICO_CLASSIFICADO}" não encontrada`)
  }

  const entradas: EntradaHistoricoComApoio[] = []
  for (let numeroLinha = LINHA_CABECALHO_HISTORICO + 1; numeroLinha <= worksheet.rowCount; numeroLinha++) {
    const row = worksheet.getRow(numeroLinha)
    const descricao = textoDaCelula(row.getCell(COLUNA_HISTORICO_DESCRICAO).value)
    const categoria = textoDaCelula(row.getCell(COLUNA_HISTORICO_CATEGORIA).value)
    const subcategoria = textoDaCelula(row.getCell(COLUNA_HISTORICO_SUBCATEGORIA).value)
    if (descricao === '' || categoria === '' || subcategoria === '') continue
    const sentido = sentidoDaLinhaHistorico(row.getCell(COLUNA_HISTORICO_RECEITA).value, row.getCell(COLUNA_HISTORICO_DESPESA).value)
    const canonica = canonizarDescricaoHistorico(descricao)
    const dataLinha = dataDaLinha(valorCelula(row.getCell(COLUNA_HISTORICO_DATA).value as Parameters<typeof valorCelula>[0]) as unknown)
    const ancora = ancoraDaCompra(canonica, dataLinha?.mes ?? null, dataLinha?.iso ?? null)
    entradas.push({
      palavraChave: canonico && canonica.chave !== '' ? canonica.chave : descricao,
      categoria,
      subcategoria,
      sentido,
      ancora,
      plano: canonica.parcela?.total ?? null
    })
  }
  return entradas
}

/** Banco da planilha → emissor da fatura. Só linhas de CARTÃO (a coluna "Conta" não é conta corrente): PIX/TED/boleto não são compras. */
function bancoDoCartao(banco: string, conta: string): BancoCompra | null {
  if (conta === '' || /conta\s+corrente/i.test(conta)) return null
  const b = banco.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  if (b.startsWith('c6')) return 'c6'
  if (b.startsWith('santander')) return 'santander'
  if (b.startsWith('itau')) return 'itau'
  return null
}

/**
 * Impressões das COMPRAS de cartão da planilha (aba Extrato), com a decisão do usuário para cada uma (categoria vazia = linha que ele não classificou). Data, valor
 * banco e conta são lidos SÓ para formar as impressões opacas (`impressao-compra.ts`) e nunca saem daqui em claro:
 * - `mes`:   a linha (banco + comerciante + parcela + valor + mês da fatura);
 * - `plano`: a compra parcelada (banco + comerciante + data da compra + total de parcelas), quando a linha traz a data da compra e a parcela.
 */
export async function extrairImpressoesCompraHistorico(bytes: Uint8Array): Promise<ImpressaoCompraFonte[]> {
  const workbook = await carregarWorkbook(bytes)
  const worksheet = workbook.getWorksheet(ABA_HISTORICO_CLASSIFICADO)
  if (!worksheet) throw new AbaTaxonomiaNaoEncontradaError(`aba "${ABA_HISTORICO_CLASSIFICADO}" não encontrada`)
  const saida: ImpressaoCompraFonte[] = []
  for (let numeroLinha = LINHA_CABECALHO_HISTORICO + 1; numeroLinha <= worksheet.rowCount; numeroLinha++) {
    const row = worksheet.getRow(numeroLinha)
    const banco = bancoDoCartao(textoDaCelula(row.getCell(COLUNA_HISTORICO_BANCO).value), textoDaCelula(row.getCell(COLUNA_HISTORICO_CONTA).value))
    const descricao = textoDaCelula(row.getCell(COLUNA_HISTORICO_DESCRICAO).value)
    if (banco === null || descricao === '') continue
    const receita = numeroDaCelula(row.getCell(COLUNA_HISTORICO_RECEITA).value)
    const despesa = numeroDaCelula(row.getCell(COLUNA_HISTORICO_DESPESA).value)
    // Uma só coluna preenchida comprova o valor com sinal (despesa positiva = compra; negativa ou receita = crédito). As duas, ou nenhuma: sem impressão.
    if ((receita === null) === (despesa === null)) continue
    const centavos = despesa !== null ? Math.round(despesa * 100) : -Math.round(receita! * 100)
    const data = dataDaLinha(valorCelula(row.getCell(COLUNA_HISTORICO_DATA).value as Parameters<typeof valorCelula>[0]) as unknown)
    const categoria = textoDaCelula(row.getCell(COLUNA_HISTORICO_CATEGORIA).value)
    const subcategoria = textoDaCelula(row.getCell(COLUNA_HISTORICO_SUBCATEGORIA).value)
    const c = comercianteCanonico(banco, descricao)
    if (c.compacto === '') continue
    if (data !== null) saida.push({ impressao: impressaoMes({ banco, compacto: c.compacto, parcela: c.parcela, centavos, mes: data.iso.slice(0, 7) }), tipo: 'mes', categoria, subcategoria })
    if (c.parcela !== null && c.dataCompra !== null && centavos > 0) saida.push({ impressao: impressaoPlano({ banco, compacto: c.compacto, dataCompra: c.dataCompra, total: c.parcela.total }), tipo: 'plano', categoria, subcategoria })
  }
  return saida
}
