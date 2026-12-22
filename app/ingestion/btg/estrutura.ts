import type ExcelJS from 'exceljs'
import { valorCelula } from '../shared/workbook.js'

/**
 * Assinatura estrutural do formato BTG, recaracterizada na F1-C contra os
 * dois exemplares reais disponíveis. A aba "Renda Variavel" NÃO é uma
 * tabela única — é um relatório com blocos nomeados repetidos por classe
 * de ativo (Ações, Ações|Aluguel, Opções, Garantias, BDR, ETF, Fundos
 * Listados), cada um com esquema de colunas próprio. Escopo aprovado nesta
 * fatia: só o bloco "Posição > Ações" (capacidade `posicao`) e só a aba
 * "Valores em Trânsito > Renda Variavel" (capacidade `receita`). Os demais
 * blocos existem estruturalmente no documento mas não são reconhecidos
 * nem extraídos aqui — não generalizar schema entre eles sem nova análise.
 */

export const SHEET_RENDA_VARIAVEL = 'Renda Variavel'
export const SHEET_VALORES_EM_TRANSITO = 'Valores em Trânsito'
export const SHEET_RENDA_FIXA = 'Renda Fixa'
export const SHEET_FUNDOS = 'Fundos'

/** Título de conteúdo da aba (célula B2) — evidência estrutural, não o nome do arquivo. */
export const TITULO_SHEET_RENDA_VARIAVEL = 'Renda Variável'
export const TITULO_SHEET_RENDA_FIXA = 'Renda Fixa'
export const TITULO_SHEET_FUNDOS = 'Fundos'

export const BANNER_POSICAO_ACOES = 'Posição > Ações'
export const CABECALHO_POSICAO_ACOES = [
  'Código',
  'Ação',
  'Qtde.',
  'Preço Fechamento R$',
  'Preço Médio R$',
  'Saldo Bruto R$'
] as const

export const SHEET_SUMARIO = 'Sumario'

const CAB_ATIVO_PM = ['Código', 'Ativo', 'Qtde.', 'Preço Fechamento R$', 'Preço Médio R$', 'Saldo Bruto R$'] as const
/** Blocos de posição da aba "Renda Variavel" com o mesmo esquema de Ações (Fundos Listados com a coluna extra "Tipo"), evidência real em 5 documentos BTG (fev–abr). */
export const BLOCOS_POSICAO_RENDA_VARIAVEL_ADICIONAIS: ReadonlyArray<{ banner: string; classe: string; cabecalho: readonly string[] }> = [
  { banner: 'Posição > BDR', classe: 'BDR', cabecalho: CAB_ATIVO_PM },
  { banner: 'Posição > ETF', classe: 'ETF', cabecalho: CAB_ATIVO_PM },
  { banner: 'Posição > Fundos Listados', classe: 'Fundos Listados', cabecalho: ['Código', 'Ativo', 'Tipo', 'Qtde.', 'Preço Fechamento R$', 'Preço Médio R$', 'Saldo Bruto R$'] }
]

/**
 * Bloco "Movimentação > Ações" da aba "Renda Variavel": razão de operações e proventos do próprio extrato (evidência real nos 5 documentos BTG
 * fev–abr/2026, mesmo cabeçalho). Usado SÓ como prova documental do JCP sem qualificação da Conta Corrente — nunca extraído como fato.
 * O texto exato "Movimentação > Ações" não casa com "Movimentação > Ações | Aluguel" (comparação por igualdade).
 */
export const BANNER_MOVIMENTACAO_ACOES = 'Movimentação > Ações'
export const CABECALHO_MOVIMENTACAO_ACOES = [
  'Data',
  'Transação',
  'Código',
  'Qtde.',
  'Preço R$',
  'Valor Bruto R$',
  'Corretagem e Emolumentos R$',
  'Valor Líquido R$'
] as const
/** Transação do JCP nesse bloco — a mesma para à vista e aluguel: prova a natureza, nunca o mecanismo. */
export const TRANSACAO_JCP_MOVIMENTACAO_ACOES = 'JUROS S/CAPITAL'

/** Sub-banner dentro da aba "Valores em Trânsito" — mesmo texto do nome de outra aba, mas é um rótulo de conteúdo distinto, comparado só dentro desta aba. */
export const BANNER_VALORES_TRANSITO_RENDA_VARIAVEL = 'Renda Variavel'
export const CABECALHO_VALORES_TRANSITO = ['Data Liquidação', 'Descrição', 'Valor R$'] as const

/**
 * Aba "Renda Fixa" (Fase 3): blocos "Posição > {Classe}" (ex.: "Posição >
 * Debênture", "Posição > LCA") — o cabeçalho de 11 colunas é IDÊNTICO para
 * toda classe observada nos seis exemplares reais (Fev/Mar/Abr,
 * titulares A e B); só o texto do banner muda, e é ele que prova a classe.
 */
export const CABECALHO_POSICAO_RENDA_FIXA = [
  'Emissor',
  'Ativo',
  'Emissão',
  'Vencimento',
  'Liquidez',
  'Dias de carência para liquidez',
  'Data inicial de liquidez',
  'Taxa Média Ponderada',
  'Quantidade',
  'Preço R$',
  'Saldo Bruto R$'
] as const

const PREFIXO_BANNER_POSICAO_RENDA_FIXA = 'Posição > '

/**
 * Localiza TODOS os blocos "Posição > {Classe}" da aba Renda Fixa —
 * nunca um único banner fixo, porque a classe (texto após "Posição > ")
 * é evidência documental variável (Debênture, LCA, e qualquer outra que um
 * exemplar futuro comprovar), nunca inferida do nome/código do ativo.
 * Confere o cabeçalho de 11 colunas em cada candidato antes de aceitar —
 * nunca confia só no prefixo do banner.
 */
export interface BlocoRendaFixa {
  classeAtivo: string
  linhaCabecalho: number
  linhaInicioDados: number
}

export function localizarBlocosPosicaoRendaFixa(worksheet: ExcelJS.Worksheet, maxLinhasBuscaAposBanner: number): BlocoRendaFixa[] {
  const blocos: BlocoRendaFixa[] = []
  for (let linha = 1; linha <= worksheet.rowCount; linha++) {
    const bannerTexto = normalizarTexto(valorCelula(worksheet.getRow(linha).getCell(2).value))
    if (!bannerTexto.startsWith(PREFIXO_BANNER_POSICAO_RENDA_FIXA)) continue
    const classeAtivo = bannerTexto.slice(PREFIXO_BANNER_POSICAO_RENDA_FIXA.length).trim()
    if (classeAtivo === '') continue

    const limite = Math.min(linha + maxLinhasBuscaAposBanner, worksheet.rowCount)
    for (let candidato = linha + 1; candidato <= limite; candidato++) {
      const row = worksheet.getRow(candidato)
      const confere = CABECALHO_POSICAO_RENDA_FIXA.every(
        (esperado, indice) => normalizarTexto(valorCelula(row.getCell(2 + indice).value)) === esperado
      )
      if (confere) {
        blocos.push({ classeAtivo, linhaCabecalho: candidato, linhaInicioDados: candidato + 1 })
        break
      }
    }
  }
  return blocos
}

/**
 * Aba "Fundos" (Fase 3): bloco "Posição > Portfólio de fundos". A coluna 3
 * do cabeçalho ("Saldo Líquido R$ DD/MM/AA") embute a data de fechamento do
 * MÊS ANTERIOR — muda todo mês, então nunca é comparada por igualdade
 * exata; só o prefixo "Saldo Líquido R$ " é exigido. As demais 8 colunas
 * são estáveis (confirmado nos seis exemplares reais).
 */
export const BANNER_POSICAO_FUNDOS = 'Posição > Portfólio de fundos'
const PREFIXO_COLUNA_SALDO_ANTERIOR_FUNDOS = 'Saldo Líquido R$'
export const CABECALHO_POSICAO_FUNDOS_FIXO = [
  'Data Referência',
  // coluna 3 — só prefixo, verificada à parte
  'Quantidade de Cotas',
  'Cotação Atual R$',
  'Saldo Bruto R$',
  'Provisão de IR R$',
  'Provisão de IOF R$',
  'Saldo Líquido R$',
  'Variação Nominal R$'
] as const

export function localizarBlocoPosicaoFundos(worksheet: ExcelJS.Worksheet, maxLinhasBuscaAposBanner: number): LocalizacaoBloco | null {
  for (let linha = 1; linha <= worksheet.rowCount; linha++) {
    const bannerTexto = normalizarTexto(valorCelula(worksheet.getRow(linha).getCell(2).value))
    if (bannerTexto !== BANNER_POSICAO_FUNDOS) continue

    const limite = Math.min(linha + maxLinhasBuscaAposBanner, worksheet.rowCount)
    for (let candidato = linha + 1; candidato <= limite; candidato++) {
      const row = worksheet.getRow(candidato)
      const colunaDataReferencia = normalizarTexto(valorCelula(row.getCell(2).value))
      const colunaSaldoAnterior = normalizarTexto(valorCelula(row.getCell(3).value))
      if (colunaDataReferencia !== 'Data Referência' || !colunaSaldoAnterior.startsWith(PREFIXO_COLUNA_SALDO_ANTERIOR_FUNDOS)) continue

      const restoConfere = CABECALHO_POSICAO_FUNDOS_FIXO.slice(1).every(
        (esperado, indice) => normalizarTexto(valorCelula(row.getCell(4 + indice).value)) === esperado
      )
      if (restoConfere) {
        return { linhaCabecalho: candidato, linhaInicioDados: candidato + 1 }
      }
    }
  }
  return null
}

/**
 * Aba "Conta Corrente" (de rendas de investimentos): razão do dinheiro efetivamente creditado
 * bloco "Movimentações" com Data | Descrição | Movimentação R$ | Saldo.
 * Título de conteúdo em B2, banner em B, cabeçalho de 4 colunas a partir de B.
 */
export const SHEET_CONTA_CORRENTE = 'Conta Corrente'
export const TITULO_SHEET_CONTA_CORRENTE = 'Conta Corrente'
export const BANNER_MOVIMENTACOES_CONTA_CORRENTE = 'Movimentações'
export const CABECALHO_MOVIMENTACOES_CONTA_CORRENTE = [
  'Data',
  'Descrição',
  'Movimentação R$',
  'Saldo conta investimentos R$'
] as const

/** Conjunto fechado de prefixos observados nos dois exemplares reais — não é regex genérico para "parece provento". */
export const PREFIXOS_PROVENTO: ReadonlyArray<{ prefixo: string; tipo: 'Dividendo' | 'JurosSobreCapital' }> = [
  { prefixo: 'DIVIDENDOS', tipo: 'Dividendo' },
  { prefixo: 'JUROS S/ CAPITAL', tipo: 'JurosSobreCapital' }
]

export function normalizarTexto(valor: unknown): string {
  return String(valor ?? '').trim()
}

/**
 * `true` quando o documento declara ausência — compartilhado por todos os
 * parsers BTG que têm esse padrão. Dois formatos reais distintos observados
 * para a MESMA ausência: texto `"-"` (ex.: Preço Médio de Ações, Provisão
 * de IOF de Fundos) OU célula genuinamente vazia/`null` (ex.: "Saldo
 * Líquido R$" do mês anterior de um fundo recém-aberto — comprovado no
 * exemplar real de titular B Fev/2026, segundo fundo do documento: célula sem
 * NENHUM valor, nem mesmo "-"). Célula vazia nunca é 0 nem um valor
 * inventado — é a mesma ausência que "-" já representa em outras colunas.
 */
export function ehAusenciaDeclarada(valor: unknown): boolean {
  if (valor === null || valor === undefined) return true
  return typeof valor === 'string' && valor.trim() === '-'
}

/** Data sempre presente (Emissão/Vencimento/Data Referência) — célula de data nativa do Excel, nunca texto livre parseado. */
export function normalizarDataBtg(valor: unknown): string {
  if (!(valor instanceof Date)) {
    throw new CampoInesperadoBtgError('data em formato inesperado (esperada célula de data nativa)')
  }
  const ano = valor.getUTCFullYear()
  const mes = String(valor.getUTCMonth() + 1).padStart(2, '0')
  const dia = String(valor.getUTCDate()).padStart(2, '0')
  return `${ano}-${mes}-${dia}`
}

/** Data opcional (ex.: "Data inicial de liquidez") — `null` quando o documento traz "-", nunca uma data inventada. */
export function normalizarDataBtgOuAusente(valor: unknown): string | null {
  if (ehAusenciaDeclarada(valor)) return null
  return normalizarDataBtg(valor)
}

/** Lançado quando o arquivo não corresponde a uma capacidade BTG específica — nunca contém PII/valor. Compartilhado entre os dois parsers BTG. */
export class CapacidadeNaoEncontradaError extends Error {}

/** Lançado quando a estrutura do bloco confere mas um campo individual diverge do padrão observado — defensivo. */
export class CampoInesperadoBtgError extends Error {}

export interface LocalizacaoBloco {
  linhaCabecalho: number
  linhaInicioDados: number
}

/**
 * Localiza um bloco por banner exato numa coluna, seguido do cabeçalho
 * exato numa das linhas seguintes. Nunca lança — ausência de bloco é
 * ausência de capacidade, não erro. Abstração mínima compartilhada só
 * entre os dois parsers BTG desta fatia (não é framework genérico).
 */
export function localizarBloco(
  worksheet: ExcelJS.Worksheet,
  bannerTexto: string,
  cabecalhoEsperado: readonly string[],
  coluna: number,
  maxLinhasBuscaAposBanner: number
): LocalizacaoBloco | null {
  for (let linha = 1; linha <= worksheet.rowCount; linha++) {
    const valorBanner = normalizarTexto(valorCelula(worksheet.getRow(linha).getCell(coluna).value))
    if (valorBanner !== bannerTexto) continue

    const limite = Math.min(linha + maxLinhasBuscaAposBanner, worksheet.rowCount)
    for (let candidato = linha + 1; candidato <= limite; candidato++) {
      const row = worksheet.getRow(candidato)
      const confere = cabecalhoEsperado.every(
        (esperado, indice) => normalizarTexto(valorCelula(row.getCell(coluna + indice).value)) === esperado
      )
      if (confere) {
        return { linhaCabecalho: candidato, linhaInicioDados: candidato + 1 }
      }
    }
  }
  return null
}

export const SHEET_CAPA = 'Capa'

/**
 * Período da Capa ("Período de dd/mm/aa a dd/mm/aa") — evidência real do PRÓPRIO documento. Só vale como data-base de posição quando é um MÊS CIVIL
 * FECHADO (início no dia 1, fim no último dia do mesmo mês); qualquer outro intervalo devolve `null` e a competência continua exigindo decisão humana
 * (nunca aproximada). Retorna o último dia do período (ISO), a data em que as posições do documento são observadas.
 */
export function extrairDataBaseDaCapaBtg(worksheet: ExcelJS.Worksheet | undefined): string | null {
  if (!worksheet) return null
  for (let linha = 1; linha <= Math.min(worksheet.rowCount, 40); linha++) {
    for (let coluna = 1; coluna <= 5; coluna++) {
      const m = /^Período de (\d{2})\/(\d{2})\/(\d{2}) a (\d{2})\/(\d{2})\/(\d{2})$/.exec(normalizarTexto(valorCelula(worksheet.getRow(linha).getCell(coluna).value)))
      if (!m) continue
      const [, di, mi, ai, df, mf, af] = m
      if (mi !== mf || ai !== af || di !== '01') return null
      const ano = 2000 + Number(af)
      const ultimoDia = new Date(Date.UTC(ano, Number(mf), 0)).getUTCDate()
      if (Number(df) !== ultimoDia) return null
      return `${ano}-${mf}-${df}`
    }
  }
  return null
}
