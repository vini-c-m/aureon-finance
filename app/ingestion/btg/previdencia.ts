import type ExcelJS from 'exceljs'
import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type { RegistroExtraidoPosicaoBtgPrevidencia, ResultadoExtracaoPosicaoBtgPrevidencia } from '../../domain/registro-extraido.js'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import { CampoInesperadoBtgError, CapacidadeNaoEncontradaError, normalizarDataBtg, normalizarTexto } from './estrutura.js'

/** Abas de previdência do BTG, na ordem em que aparecem. Cada uma só existe quando a conta tem plano; a ausência é declarada pelo Sumário, nunca presumida. */
export const SHEETS_PREVIDENCIA = ['Previdência Externa', 'Previdência Individual'] as const

const PREFIXO_PLANO = 'Plano > '
const PREFIXO_POSICAO = 'Posição > '
const COLUNAS_OBRIGATORIAS = ['Fundo', 'Data Referência', 'Quantidade de Cotas', 'Cotação Atual R$', 'Saldo Bruto R$'] as const

/** `true` quando a aba existe com o título de conteúdo esperado e traz ao menos um bloco "Posição > {cert}/{produto}". */
export function temPosicaoPrevidencia(workbook: ExcelJS.Workbook): boolean {
  return SHEETS_PREVIDENCIA.some((nome) => {
    const ws = workbook.getWorksheet(nome)
    if (!ws || normalizarTexto(valorCelula(ws.getRow(2).getCell(2).value)) !== nome) return false
    for (let linha = 1; linha <= ws.rowCount; linha++) {
      if (normalizarTexto(valorCelula(ws.getRow(linha).getCell(2).value)).startsWith(PREFIXO_POSICAO)) return true
    }
    return false
  })
}

/** Banners que encerram o bloco de posição de um plano (nunca são fundos). */
function ehBannerDeSecao(nome: string): boolean {
  return nome.startsWith(PREFIXO_PLANO) || nome.startsWith(PREFIXO_POSICAO) || /^rentabilidade\b/i.test(nome) || /^posi[cç][oõ]es abertas\b/i.test(nome)
}

function numero(valor: unknown): number {
  if (typeof valor === 'number') return valor
  throw new CampoInesperadoBtgError('valor numérico em formato inesperado no bloco de posição de Previdência')
}

/** "3825849/PGBL" → { certificado, produto }. O produto é o que vem depois da ÚLTIMA barra; sem barra o banner não é reconhecido. */
function dividirPlano(texto: string): { certificado: string; produto: string } {
  const i = texto.lastIndexOf('/')
  if (i <= 0 || i === texto.length - 1) throw new CampoInesperadoBtgError('banner de plano de Previdência fora do padrão "{certificado}/{produto}"')
  return { certificado: texto.slice(0, i).trim(), produto: texto.slice(i + 1).trim() }
}

function extrairAba(ws: ExcelJS.Worksheet, nomeAba: string, documentoFisicoId: string, saida: RegistroExtraidoPosicaoBtgPrevidencia[]): void {
  let plano: { certificado: string; produto: string } | null = null
  for (let linha = 1; linha <= ws.rowCount; linha++) {
    const banner = normalizarTexto(valorCelula(ws.getRow(linha).getCell(2).value))
    if (banner.startsWith(PREFIXO_PLANO)) {
      plano = dividirPlano(banner.slice(PREFIXO_PLANO.length))
      continue
    }
    if (!banner.startsWith(PREFIXO_POSICAO)) continue

    const doBanner = dividirPlano(banner.slice(PREFIXO_POSICAO.length))
    if (plano === null || plano.certificado !== doBanner.certificado || plano.produto !== doBanner.produto) {
      throw new CampoInesperadoBtgError('bloco de posição de Previdência sem o banner de plano correspondente')
    }

    const cabecalho = ws.getRow(linha + 1)
    const coluna = new Map<string, number>()
    for (let c = 2; c <= 12; c++) {
      const t = normalizarTexto(valorCelula(cabecalho.getCell(c).value))
      if (t !== '') coluna.set(t, c)
    }
    for (const obrigatoria of COLUNAS_OBRIGATORIAS) {
      if (!coluna.has(obrigatoria)) throw new CampoInesperadoBtgError('cabeçalho do bloco de posição de Previdência fora do padrão')
    }
    const colCnpj = coluna.get('CNPJ')

    for (let l = linha + 2; l <= ws.rowCount; l++) {
      const row = ws.getRow(l)
      const nome = normalizarTexto(valorCelula(row.getCell(2).value))
      if (nome === '' || nome.toLowerCase().startsWith('total')) break
      //  (pós-homologação 2027): o bloco também termina num banner de seção conhecido ("Rentabilidade", "Plano >", "Posição >", "Posições abertas…") quando o
      // documento não deixa linha vazia nem "Total" antes dele. Uma linha com ALGUM dado (data ou número) continua exigindo todos: dado parcial segue sendo erro estrutural.
      if (ehBannerDeSecao(nome)) break
      const cnpj = colCnpj === undefined ? null : normalizarTexto(valorCelula(row.getCell(colCnpj).value)) || null
      saida.push({
        documentoFisicoId,
        provenancia: { aba: nomeAba, linha: l },
        origemAba: nomeAba,
        certificado: plano.certificado,
        produto: plano.produto,
        nomeAtivo: nome,
        cnpj,
        dataReferencia: normalizarDataBtg(valorCelula(row.getCell(coluna.get('Data Referência')!).value)),
        quantidadeCotas: numero(valorCelula(row.getCell(coluna.get('Quantidade de Cotas')!).value)),
        cotacaoAtual: numero(valorCelula(row.getCell(coluna.get('Cotação Atual R$')!).value)),
        saldoBruto: numero(valorCelula(row.getCell(coluna.get('Saldo Bruto R$')!).value))
      })
    }
  }
}

/**
 * Extrai a capacidade `posicao-previdencia`: blocos "Posição > {certificado}/{produto}" das abas "Previdência Externa" e "Previdência Individual".
 * Lê só a posição por fundo de cada plano; "Rentabilidade", "Posições abertas por alíquota" (IR) e o cadastro do plano (Cod. Susep, vigência) NÃO são
 * extraídos. Colunas localizadas pelo RÓTULO do cabeçalho (a aba Externa não tem CNPJ; a Individual tem). Qualquer divergência estrutural lança
 * `CampoInesperadoBtgError` — nunca parcial silencioso.
 */
export async function extrairPosicaoPrevidenciaBtg(bytes: Uint8Array): Promise<ResultadoExtracaoPosicaoBtgPrevidencia> {
  const workbook = await carregarWorkbook(bytes)
  if (!temPosicaoPrevidencia(workbook)) throw new CapacidadeNaoEncontradaError('nenhum bloco "Posição > {plano}" nas abas de Previdência')
  const documentoFisicoId = identificarDocumentoFisico(bytes).id
  const registros: RegistroExtraidoPosicaoBtgPrevidencia[] = []
  for (const nome of SHEETS_PREVIDENCIA) {
    const ws = workbook.getWorksheet(nome)
    if (ws && normalizarTexto(valorCelula(ws.getRow(2).getCell(2).value)) === nome) extrairAba(ws, nome, documentoFisicoId, registros)
  }
  return { documentoFisicoId, registros }
}
