import { createHmac } from 'node:crypto'
import type ExcelJS from 'exceljs'
import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type { RegistroExtraidoContaCorrenteC6, ResultadoExtracaoContaCorrenteC6 } from '../../domain/registro-extraido.js'
import { normalizarDataBr } from '../shared/data-br.js'
import { carregarWorkbook } from '../shared/workbook.js'
import { detectarFormatoC6Extrato } from './detectar.js'
import { CampoInesperadoErrorC6, FormatoNaoReconhecidoErrorC6, SHEET_TRANSACTION, normalizarTexto } from './estrutura.js'

function normalizarData(valorBruto: string): string {
  const iso = normalizarDataBr(valorBruto)
  if (iso === null) {
    throw new CampoInesperadoErrorC6('data em formato inesperado')
  }
  return iso
}

function valorNumerico(valor: unknown): number {
  if (typeof valor === 'number') return valor
  throw new CampoInesperadoErrorC6('valor monetário em formato inesperado (esperado número nativo)')
}

/**
 * Extrai RegistroExtraido do C6 Extrato a partir dos bytes JÁ DECIFRADOS.
 * `bytesProtegidosOriginais` é usado só para calcular o DocumentoFisico —
 * a identidade do documento é a do arquivo como recebido (protegido), não
 * do conteúdo decifrado transitório. Exige detecção positiva antes de
 * interpretar qualquer linha.
 */
export async function extrairRegistrosC6Extrato(
  bytesProtegidosOriginais: Uint8Array,
  bytesDecifrados: Uint8Array
): Promise<ResultadoExtracaoContaCorrenteC6> {
  const deteccao = await detectarFormatoC6Extrato(bytesDecifrados)
  if (!deteccao.reconhecido) {
    throw new FormatoNaoReconhecidoErrorC6(deteccao.motivo)
  }

  const workbook = await carregarWorkbook(bytesDecifrados)
  const worksheet = workbook.getWorksheet(SHEET_TRANSACTION)
  if (!worksheet) {
    throw new FormatoNaoReconhecidoErrorC6(`aba "${SHEET_TRANSACTION}" ausente`)
  }

  const documentoFisicoId = identificarDocumentoFisico(bytesProtegidosOriginais).id
  const registros: RegistroExtraidoContaCorrenteC6[] = []

  for (let linha = deteccao.linhaCabecalho + 1; linha <= worksheet.rowCount; linha++) {
    const row = worksheet.getRow(linha)
    const dataLancBruta = normalizarTexto(row.getCell(1).value)
    const dataContBruta = normalizarTexto(row.getCell(2).value)
    const titulo = normalizarTexto(row.getCell(3).value)
    const descricao = normalizarTexto(row.getCell(4).value)

    // Linha estruturalmente vazia (não observada no exemplar real, mas não deve virar registro fantasma).
    if (dataLancBruta === '' && titulo === '') continue

    const entrada = valorNumerico(row.getCell(5).value)
    const saida = valorNumerico(row.getCell(6).value)

    let direcao: 'Entrada' | 'Saida'
    let valorNormalizado: number
    if (entrada !== 0 && saida === 0) {
      direcao = 'Entrada'
      valorNormalizado = entrada
    } else if (saida !== 0 && entrada === 0) {
      direcao = 'Saida'
      valorNormalizado = -saida
    } else {
      // Nem observado no exemplar real (0 ocorrências): as duas colunas
      // são mutuamente exclusivas em todas as 137 linhas conhecidas. Não
      // adivinhar direção por descrição — rejeitar explicitamente.
      throw new CampoInesperadoErrorC6(
        'linha com Entrada/Saída fora do padrão observado (ambas preenchidas ou ambas zero)'
      )
    }

    registros.push({
      documentoFisicoId,
      provenancia: { aba: SHEET_TRANSACTION, linha },
      dataLancamento: normalizarData(dataLancBruta),
      dataContabil: normalizarData(dataContBruta),
      titulo,
      descricao: descricao === '' ? null : descricao,
      entrada,
      saida,
      valorNormalizado,
      direcao
    })
  }

  return { documentoFisicoId, registros, contaCorrente: contaDoCabecalho(worksheet, deteccao.linhaCabecalho) }
}

/**
 * Identificador técnico opaco da conta C6 (mesmo desenho do Santander/BTG): HMAC da chave da instalação sobre instituição + agência + conta, num namespace
 * próprio. Não implica titularidade; sem a chave não se reverte. Nunca logar a entrada nem o resultado junto da entrada.
 */
export function derivarContaIdC6(chave: Uint8Array, conta: { agencia: string; numero: string }): string {
  return createHmac('sha256', Buffer.from(chave)).update(['c6-conta-corrente', conta.agencia, conta.numero].join('|')).digest('hex')
}

/** "Agência: 1 / Conta: 123456789" (linha 3 do exemplar real). Tolera variação de espaços/acento, nunca outro conteúdo. */
const PADRAO_AGENCIA_CONTA = /^ag[eê]ncia\s*:\s*(\d{1,5})\s*\/\s*conta\s*:\s*(\d[\d.\-]{0,19})$/i
/** Revalidação (06/12/2026): o mesmo par também chega em células/linhas separadas ("Agência: 1" numa linha, "Conta: 123456-7" na seguinte). */
const PADRAO_SO_AGENCIA = /^ag[eê]ncia\s*:\s*(\d{1,5})$/i
const PADRAO_SO_CONTA = /^conta\s*:\s*(\d[\d.\-]{0,19})$/i

const semZerosAEsquerda = (valor: string) => valor.replace(/^0+(?=\d)/, '')

/**
 * AUR-GEN-01: identidade da conta declarada no bloco de metadados acima do cabeçalho — "Agência: N / Conta: N" na mesma célula ou "Agência: N" e "Conta: N"
 * em células/linhas separadas. Só uma agência e uma conta, inequívocas; zero ou mais de uma distinta (inclusive se as duas apresentações divergirem) → `null`
 * (a equivalência então segue sem distinguir contas, como antes). Nunca usa nome de arquivo nem titular.
 */
function contaDoCabecalho(worksheet: ExcelJS.Worksheet, linhaCabecalho: number): { agencia: string; numero: string } | null {
  const agencias = new Set<string>()
  const numeros = new Set<string>()
  for (let linha = 1; linha < linhaCabecalho; linha++) {
    const row = worksheet.getRow(linha)
    for (let coluna = 1; coluna <= 7; coluna++) {
      const texto = normalizarTexto(row.getCell(coluna).value).replace(/\s+/g, ' ')
      const par = PADRAO_AGENCIA_CONTA.exec(texto)
      const agencia = par?.[1] ?? PADRAO_SO_AGENCIA.exec(texto)?.[1]
      const numero = par?.[2] ?? PADRAO_SO_CONTA.exec(texto)?.[1]
      if (agencia !== undefined) agencias.add(semZerosAEsquerda(agencia))
      if (numero !== undefined) numeros.add(semZerosAEsquerda(numero.replace(/\D/g, '')))
    }
  }
  return agencias.size === 1 && numeros.size === 1 ? { agencia: [...agencias][0]!, numero: [...numeros][0]! } : null
}
