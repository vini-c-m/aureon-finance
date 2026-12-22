import { createHmac } from 'node:crypto'
// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- build Node/legacy do pdfjs-dist, sem globais de DOM.
import type * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import { pdfjs as carregarPdfjs } from '../shared/bibliotecas.js'
import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import { extrairRegistrosSantander, itensDaPagina } from './extrair.js'
import { CampoInesperadoErrorSantander, FormatoNaoReconhecidoErrorSantander } from './estrutura.js'
import { reconstruirLinhasPagina } from './reconstruir-linhas.js'

/**
 * Contrato de extração do ESCOPO de um extrato Santander (conta corrente) —
 * identidade da conta, competência e evidência de cobertura. Só extrai e
 * valida; não persiste, não decide vigência e não toca nos lançamentos
 * (`extrairRegistrosSantander` segue como está).
 *
 * Evidência real (3 extratos do corpus, auditoria read-only):
 * - O documento NÃO declara período, data de emissão nem saldo de abertura/fechamento.
 * - O rodapé `… - dd/mm/aaaa` é a versão do formulário (idêntica nos 3 arquivos), nunca emissão.
 * - `PERIODO: dd/mm A dd/mm/aa` aparece dentro da tabela de movimentação como COMPLEMENTO de um
 *   lançamento (texto de terceiros) — nunca é lido aqui como período do extrato.
 * - O mês/ano do banner (`março/2026`) fica no topo de cada página e concorda com as datas dos lançamentos.
 * - A conta corrente é a linha `agência conta` imediatamente antes do marcador `Movimentação`; a
 *   seção `Poupança` traz OUTRA linha do mesmo formato (também seguida de `Movimentação`).
 * - A tabela "Saldos por Período" lista um dia por linha (dia útil) seguido de valores.
 *
 * Grau de certeza: a cobertura é sempre `inferida`. Nada no documento declara "mês completo"; a
 * tabela alcançar o último dia de semana do mês é apenas um INDÍCIO (sem calendário de feriados),
 * registrado como tal — nunca convertido em cobertura completa.
 *
 * Ambiguidade (conta, banner, datas) devolve `bloqueado` com motivos explícitos e nenhum dado de
 * identidade. Nunca usa nome de arquivo, rodapé nem o texto `PERIODO:` de complemento.
 */

export type MotivoBloqueioEscopoSantander =
  | 'documento-ilegivel'
  | 'conta-corrente-ausente'
  | 'conta-corrente-ambigua'
  | 'conta-corrente-igual-a-poupanca'
  | 'banner-ausente'
  | 'banner-ambiguo'
  | 'lancamentos-ilegiveis'
  | 'lancamento-fora-do-mes-do-banner'
  | 'tabela-saldos-inconsistente'

/** Indício (nunca declaração) sobre o fim da cobertura dentro do mês do banner. */
export type IndicioFimDoMesSantander =
  | 'tabela-alcanca-ultimo-dia-de-semana'
  | 'tabela-termina-antes-do-ultimo-dia-de-semana'
  | 'sem-tabela'

export interface CoberturaSantander {
  /** Sempre `inferida`: o documento não declara período. */
  certeza: 'inferida'
  /** Literal `false`: "mês completo" nunca é afirmado por este contrato. */
  mesInteiroDeclarado: false
  inicioMes: string
  fimMes: string
  /** Dias (ISO) da tabela "Saldos por Período", em ordem estritamente crescente. Colunas de valores não são interpretadas. */
  diasTabelaSaldos: string[]
  indicioFimDoMes: IndicioFimDoMesSantander
}

export interface EscopoExtratoSantander {
  documentoFisicoId: string
  /**
   * Identificação bruta da conta corrente, só para derivar o identificador técnico (HMAC com
   * namespace da instituição) na fatia de persistência. PII financeira: nunca logar nem expor.
   */
  contaCorrente: { agencia: string; numero: string }
  /** Havia seção Poupança (com conta própria, jamais confundida com a corrente). */
  poupancaDetectada: boolean
  competencia: { ano: number; mes: number }
  lancamentos: { quantidade: number; primeiraData: string | null; ultimaData: string | null }
  /**
   * Movimentos por dia (quantidade, líquido em centavos e as chaves de conteúdo de cada item). As chaves
   * carregam texto do documento: existem SÓ em memória e viram HMAC em `paraEscopoPersistivel`.
   */
  movimentosPorDia: MovimentosDoDiaSantander[]
  cobertura: CoberturaSantander
}

/** Lançamento já extraído (mesmos campos de `RegistroExtraidoContaCorrenteSantander` usados para conteúdo). */
export interface LancamentoDoEscopo {
  data: string
  descricao: string
  complemento: string | null
  valorNormalizado: number
}

export interface MovimentosDoDiaSantander {
  data: string
  quantidade: number
  liquidoCentavos: number
  /** Uma chave por item (descrição, complemento e valor) — multiconjunto: itens repetidos aparecem repetidos. */
  chavesItens: string[]
}

export type ResultadoEscopoSantander =
  | { estado: 'ok'; escopo: EscopoExtratoSantander }
  | { estado: 'bloqueado'; documentoFisicoId: string; motivos: MotivoBloqueioEscopoSantander[] }

export interface LinhaPaginaEscopo {
  y: number
  /** Linha inteira reconstruída (todas as colunas). */
  texto: string
}

export interface PaginaEscopo {
  altura: number
  /** Ordem de leitura (topo → base). */
  linhas: LinhaPaginaEscopo[]
}

const MESES: Readonly<Record<string, number>> = {
  janeiro: 1,
  fevereiro: 2,
  marco: 3,
  abril: 4,
  maio: 5,
  junho: 6,
  julho: 7,
  agosto: 8,
  setembro: 9,
  outubro: 10,
  novembro: 11,
  dezembro: 12
}

/** Banner só vale no topo da página — um texto igual no corpo (ex.: complemento) nunca é banner. */
const FRACAO_TOPO_BANNER = 0.9
/**
 * AUR-GEN-04: o real imprime `março/2026` numa linha só. Variações de apresentação aceitas, e só elas: espaço em torno da barra (`julho/ 2026`) e o ano
 * como texto separado logo abaixo do `mês/` (`julho/` + `2026` a no máximo `DISTANCIA_MAX_ANO_DO_BANNER`, também no topo). Mês sem ano, ano sem mês, ano
 * distante ou fora do topo continuam sem banner — a competência nunca é deduzida das datas dos lançamentos.
 */
const PADRAO_BANNER = /^([A-Za-zÀ-ÿ]+)\s*\/\s*(20\d{2})$/
const PADRAO_BANNER_SO_MES = /^([A-Za-zÀ-ÿ]+)\s*\/$/
const PADRAO_ANO_DO_BANNER = /^(20\d{2})$/
const DISTANCIA_MAX_ANO_DO_BANNER = 12
const PADRAO_LINHA_CONTA = /^(\d{4}) (\d{2}\.\d{6}-\d)$/
const PADRAO_LINHA_SALDO_DIA = /^(\d{2})((?: -?[\d.]+,\d{2}-?)+)$/

function normalizar(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

const dois = (n: number) => String(n).padStart(2, '0')

function diasNoMes(ano: number, mes: number): number {
  return new Date(Date.UTC(ano, mes, 0)).getUTCDate()
}

function ultimoDiaDeSemana(ano: number, mes: number): number {
  let dia = diasNoMes(ano, mes)
  while (new Date(Date.UTC(ano, mes - 1, dia)).getUTCDay() % 6 === 0) dia--
  return dia
}

interface ContaEncontrada {
  valor: string
  agencia: string
  numero: string
  poupanca: boolean
  ancorada: boolean
}

type EventoSecao = 'movimentacao' | 'poupanca' | 'limite' | 'resumo' | 'saldos' | 'conta'

/** Banner `mês/ano` na linha `indice` (só no topo da página), nas apresentações descritas em `PADRAO_BANNER`. */
function bannerNoTopo(pagina: PaginaEscopo, indice: number, texto: string): { mes: string; ano: string } | null {
  const topo = pagina.altura * FRACAO_TOPO_BANNER
  const linha = pagina.linhas[indice]!
  if (linha.y < topo) return null
  const completo = PADRAO_BANNER.exec(texto)
  if (completo) return { mes: completo[1]!, ano: completo[2]! }
  const soMes = PADRAO_BANNER_SO_MES.exec(texto)
  const seguinte = pagina.linhas[indice + 1]
  if (!soMes || !seguinte || seguinte.y < topo || Math.abs(linha.y - seguinte.y) > DISTANCIA_MAX_ANO_DO_BANNER) return null
  const ano = PADRAO_ANO_DO_BANNER.exec(seguinte.texto.replace(/\s+/g, ' ').trim())
  return ano ? { mes: soMes[1]!, ano: ano[1]! } : null
}

/**
 * Análise pura sobre as linhas já reconstruídas — testável com fixtures sem PDF nem dado pessoal.
* `lancamentos` são os lançamentos já extraídos (fonte separada da tabela de saldos).
 */
/** Movimentos por dia a partir dos lançamentos (mesma regra na extração e no reparo de escopos legados). */
export function agruparPorDia(lancamentos: readonly LancamentoDoEscopo[]): MovimentosDoDiaSantander[] {
  const porDia = new Map<string, MovimentosDoDiaSantander>()
  for (const l of lancamentos) {
    const centavos = Math.round(l.valorNormalizado * 100)
    const dia = porDia.get(l.data) ?? { data: l.data, quantidade: 0, liquidoCentavos: 0, chavesItens: [] }
    dia.quantidade += 1
    dia.liquidoCentavos += centavos
    dia.chavesItens.push([l.descricao, l.complemento ?? '', String(centavos)].map(normalizarParteIdentidade).join('|'))
    porDia.set(l.data, dia)
  }
  return [...porDia.values()].sort((a, b) => a.data.localeCompare(b.data))
}

export function analisarEscopoSantander(
  documentoFisicoId: string,
  paginas: readonly PaginaEscopo[],
  lancamentos: readonly LancamentoDoEscopo[]
): ResultadoEscopoSantander {
  const motivos = new Set<MotivoBloqueioEscopoSantander>()

  const banners = new Set<string>()
  const contas: ContaEncontrada[] = []
  let ultimaConta: ContaEncontrada | null = null
  let poupancaDetectada = false
  let secaoPoupanca = false
  let tabelaIniciada = false
  let tabelaEncerrada = false
  const diasTabela: number[] = []

  for (const pagina of paginas) {
    for (const [indice, linha] of pagina.linhas.entries()) {
      const texto = linha.texto.replace(/\s+/g, ' ').trim()
      const normalizado = normalizar(texto)

      const banner = bannerNoTopo(pagina, indice, texto)
      if (banner) {
        const mes = MESES[normalizar(banner.mes)]
        if (mes !== undefined) banners.add(`${banner.ano}-${dois(mes)}`)
      }

      // Marcadores de seção: SEMPRE a linha inteira (nunca "contém"), para texto livre não virar marcador.
      let evento: EventoSecao | null = null
      if (normalizado === 'movimentacao') evento = 'movimentacao'
      else if (normalizado === 'poupanca') evento = 'poupanca'
      else if (normalizado === 'limite da conta') evento = 'limite'
      else if (normalizado === 'resumo') evento = 'resumo'
      else if (normalizado === 'saldos por periodo') evento = 'saldos'

      if (evento === 'poupanca') {
        secaoPoupanca = true
        poupancaDetectada = true
      }
      if (evento === 'movimentacao' && ultimaConta && !ultimaConta.ancorada) ultimaConta.ancorada = true

      const conta = PADRAO_LINHA_CONTA.exec(texto)
      if (conta) {
        ultimaConta = { valor: texto, agencia: conta[1]!, numero: conta[2]!, poupanca: secaoPoupanca, ancorada: false }
        contas.push(ultimaConta)
        evento = 'conta'
      } else if (evento !== null) {
        // Depois de "Movimentação" (já ancorada acima) ou de qualquer outro marcador, a conta pendente deixa de valer.
        ultimaConta = null
      }

      // Tabela "Saldos por Período": começa no cabeçalho; termina no primeiro marcador de fim de seção.
      if (evento === 'saldos') {
        if (tabelaIniciada) motivos.add('tabela-saldos-inconsistente')
        tabelaIniciada = true
        continue
      }
      if (tabelaIniciada && !tabelaEncerrada) {
        if (evento === 'limite' || evento === 'poupanca' || evento === 'resumo') tabelaEncerrada = true
        else {
          const dia = PADRAO_LINHA_SALDO_DIA.exec(texto)
          if (dia) diasTabela.push(Number(dia[1]))
        }
      }
    }
  }

  if (banners.size === 0) motivos.add('banner-ausente')
  else if (banners.size > 1) motivos.add('banner-ambiguo')

  const correntes = contas.filter((c) => !c.poupanca && c.ancorada)
  const valoresCorrente = new Set(correntes.map((c) => c.valor))
  if (valoresCorrente.size === 0) motivos.add('conta-corrente-ausente')
  else if (valoresCorrente.size > 1) motivos.add('conta-corrente-ambigua')
  if (correntes.some((c) => contas.some((p) => p.poupanca && p.valor === c.valor))) motivos.add('conta-corrente-igual-a-poupanca')

  const [anoTexto, mesTexto] = banners.size === 1 ? [...banners][0]!.split('-') : [undefined, undefined]
  const ano = anoTexto === undefined ? null : Number(anoTexto)
  const mes = mesTexto === undefined ? null : Number(mesTexto)

  if (ano !== null && mes !== null) {
    const prefixo = `${ano}-${dois(mes)}-`
    if (lancamentos.some((l) => !l.data.startsWith(prefixo))) motivos.add('lancamento-fora-do-mes-do-banner')

    const maximo = diasNoMes(ano, mes)
    const crescente = diasTabela.every((d, i) => d >= 1 && d <= maximo && (i === 0 || d > diasTabela[i - 1]!))
    if (!crescente) motivos.add('tabela-saldos-inconsistente')
  }

  if (motivos.size > 0 || ano === null || mes === null) {
    return { estado: 'bloqueado', documentoFisicoId, motivos: [...motivos] }
  }

  const unica = correntes[0]!
  const ultimoDia = diasTabela[diasTabela.length - 1]
  const indicio: IndicioFimDoMesSantander =
    ultimoDia === undefined
      ? 'sem-tabela'
      : ultimoDia >= ultimoDiaDeSemana(ano, mes)
        ? 'tabela-alcanca-ultimo-dia-de-semana'
        : 'tabela-termina-antes-do-ultimo-dia-de-semana'
  const ordenadas = lancamentos.map((l) => l.data).sort()
  const movimentosPorDia = agruparPorDia(lancamentos)

  return {
    estado: 'ok',
    escopo: {
      documentoFisicoId,
      contaCorrente: { agencia: unica.agencia, numero: unica.numero },
      poupancaDetectada,
      competencia: { ano, mes },
      lancamentos: { quantidade: ordenadas.length, primeiraData: ordenadas[0] ?? null, ultimaData: ordenadas[ordenadas.length - 1] ?? null },
      movimentosPorDia,
      cobertura: {
        certeza: 'inferida',
        mesInteiroDeclarado: false,
        inicioMes: `${ano}-${dois(mes)}-01`,
        fimMes: `${ano}-${dois(mes)}-${dois(diasNoMes(ano, mes))}`,
        diasTabelaSaldos: diasTabela.map((d) => `${ano}-${dois(mes)}-${dois(d)}`),
        indicioFimDoMes: indicio
      }
    }
  }
}

/** Versão do contrato de extração do escopo — gravada com o escopo para auditar reprocessamento futuro. */
export const VERSAO_CONTRATO_ESCOPO_SANTANDER = 2

/** Escopo pronto para persistir: SEM agência/conta em claro (só o identificador técnico opaco). */
export interface ResumoDiaSantander {
  data: string
  quantidade: number
  liquidoCentavos: number
  /** HMAC (chave da instalação) do multiconjunto de itens do dia — nunca o texto dos itens. */
  digest: string
}

export interface EscopoSantanderPersistivel {
  contaId: string
  competencia: { ano: number; mes: number }
  lancamentos: EscopoExtratoSantander['lancamentos']
  resumoDias: ResumoDiaSantander[]
  cobertura: CoberturaSantander
}

function normalizarParteIdentidade(valor: string): string {
  return valor.normalize('NFC').replace(/\s+/g, ' ').trim().toUpperCase()
}

/**
 * Identificador técnico opaco da conta corrente Santander: HMAC da chave da instalação sobre
 * instituição + agência + conta (namespace próprio — nunca colide com o de outra instituição).
 * Nome de arquivo, titular e texto de apresentação nunca participam. Sem a chave não há como
 * reverter o valor. Nunca logar a entrada nem o resultado junto da entrada.
 */
export function derivarContaIdSantander(chave: Uint8Array, agencia: string, numero: string): string {
  const material = ['santander-conta-corrente', agencia, numero].map(normalizarParteIdentidade).join('|')
  return createHmac('sha256', Buffer.from(chave)).update(material).digest('hex')
}

/** Ponto único onde agência/conta em claro são consumidas: devolve o escopo sem elas. */
export function paraEscopoPersistivel(escopo: EscopoExtratoSantander, chave: Uint8Array): EscopoSantanderPersistivel {
  return {
    contaId: derivarContaIdSantander(chave, escopo.contaCorrente.agencia, escopo.contaCorrente.numero),
    competencia: escopo.competencia,
    lancamentos: escopo.lancamentos,
    resumoDias: resumoDiasPersistivel(escopo.movimentosPorDia, chave),
    cobertura: escopo.cobertura
  }
}

/** Resumo por dia com o conteúdo só como HMAC (chave da instalação) — nunca texto do documento. */
export function resumoDiasPersistivel(movimentos: readonly MovimentosDoDiaSantander[], chave: Uint8Array): ResumoDiaSantander[] {
  return movimentos.map((d) => ({
    data: d.data,
    quantidade: d.quantidade,
    liquidoCentavos: d.liquidoCentavos,
    digest: createHmac('sha256', Buffer.from(chave)).update(['santander-dia', d.data, ...[...d.chavesItens].sort()].join('\n')).digest('hex')
  }))
}

/** `lancamentosExtraidos` opcional: quem já extraiu os lançamentos evita reparsear o PDF. */
export async function extrairEscopoSantander(bytes: Uint8Array, lancamentosExtraidos?: readonly LancamentoDoEscopo[]): Promise<ResultadoEscopoSantander> {
  const documentoFisicoId = identificarDocumentoFisico(bytes).id
  const bloqueio = (motivo: MotivoBloqueioEscopoSantander): ResultadoEscopoSantander => ({
    estado: 'bloqueado',
    documentoFisicoId,
    motivos: [motivo]
  })

  let lancamentos: readonly LancamentoDoEscopo[]
  if (lancamentosExtraidos) lancamentos = lancamentosExtraidos
  else {
    try {
      const { registros } = await extrairRegistrosSantander(bytes)
      lancamentos = registros.map((r) => ({ data: r.dataLancamento, descricao: r.descricaoLancamento, complemento: r.complemento, valorNormalizado: r.valorNormalizado }))
    } catch (error) {
      if (error instanceof FormatoNaoReconhecidoErrorSantander || error instanceof CampoInesperadoErrorSantander) {
        return bloqueio('lancamentos-ilegiveis')
      }
      throw error
    }
  }

  let doc
  try {
    doc = await carregarPdfjs().getDocument({ data: bytes.slice() }).promise
  } catch {
    return bloqueio('documento-ilegivel')
  }

  try {
    const paginas: PaginaEscopo[] = []
    for (let numero = 1; numero <= doc.numPages; numero++) {
      const page = await doc.getPage(numero)
      const content = await page.getTextContent()
      const linhas = reconstruirLinhasPagina(itensDaPagina(content)).map((l) => ({ y: l.y, texto: l.textoCompleto }))
      paginas.push({ altura: page.getViewport({ scale: 1 }).height, linhas })
    }
    return analisarEscopoSantander(documentoFisicoId, paginas, lancamentos)
  } finally {
    await doc.cleanup()
  }
}
