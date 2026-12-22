import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type { ParcelaInfoC6, RegistroExtraidoFaturaC6, ResultadoExtracaoFaturaC6 } from '../../domain/registro-extraido.js'
import { normalizarDataBr } from '../shared/data-br.js'
import { detectarFormatoFaturaC6 } from './detectar.js'
import { CampoInesperadoErrorFaturaC6, FormatoNaoReconhecidoErrorFaturaC6, normalizarTexto } from './estrutura.js'
import { lerPlanilhaFaturaC6 } from './planilha.js'

const REGEX_PARCELA_FRACAO = /^(\d{1,2})\/(\d{1,2})$/

function normalizarData(valorBruto: unknown): string {
  if (valorBruto instanceof Date && !Number.isNaN(valorBruto.getTime())) {
    // SheetJS materializa o serial civil do Excel em UTC. Usar getters
    // locais deslocaria a data para o dia anterior em fusos negativos.
    const ano = valorBruto.getUTCFullYear()
    const mes = String(valorBruto.getUTCMonth() + 1).padStart(2, '0')
    const dia = String(valorBruto.getUTCDate()).padStart(2, '0')
    return `${ano}-${mes}-${dia}`
  }
  const iso = normalizarDataBr(normalizarTexto(valorBruto))
  if (iso === null) {
    throw new CampoInesperadoErrorFaturaC6('data em formato inesperado')
  }
  return iso
}

function valorNumerico(valor: unknown): number {
  if (typeof valor === 'number' && Number.isFinite(valor)) return valor
  throw new CampoInesperadoErrorFaturaC6('valor monetário em formato inesperado (esperado número nativo)')
}

/**
 * Só os dois formatos de parcela efetivamente observados nos exemplares
 * reais: "Única" ou fração "N/M" (1 ou 2 dígitos cada lado).
 * Qualquer outro texto é rejeitado explicitamente — não assume formato
 * não observado.
 */
function normalizarParcela(textoOriginal: string): ParcelaInfoC6 {
  if (textoOriginal === 'Única') {
    return { tipo: 'unica', textoOriginal }
  }
  const match = REGEX_PARCELA_FRACAO.exec(textoOriginal)
  if (match) {
    const [, atual, total] = match
    return { tipo: 'parcelada', parcelaAtual: Number(atual), totalParcelas: Number(total), textoOriginal }
  }
  throw new CampoInesperadoErrorFaturaC6('parcela em formato inesperado')
}

/**
 * Extrai RegistroExtraido da fatura C6 a partir dos bytes JÁ DECIFRADOS.
 * `bytesProtegidosOriginais` só identifica o DocumentoFisico — a
 * identidade do documento é a do arquivo como recebido (protegido), não
 * do conteúdo decifrado transitório (mesmo princípio do C6 Extrato).
 */
export async function extrairFaturaC6(
  bytesProtegidosOriginais: Uint8Array,
  bytesDecifrados: Uint8Array
): Promise<ResultadoExtracaoFaturaC6> {
  const deteccao = await detectarFormatoFaturaC6(bytesDecifrados)
  if (!deteccao.reconhecido) {
    throw new FormatoNaoReconhecidoErrorFaturaC6(deteccao.motivo)
  }

  let planilha: Awaited<ReturnType<typeof lerPlanilhaFaturaC6>>
  try {
    planilha = await lerPlanilhaFaturaC6(bytesDecifrados)
  } catch {
    throw new FormatoNaoReconhecidoErrorFaturaC6('planilha desbloqueada inválida ou ilegível')
  }
  const worksheet = planilha.abas.find((aba) => aba.nome === deteccao.aba)
  if (!worksheet) {
    throw new FormatoNaoReconhecidoErrorFaturaC6(`aba "${deteccao.aba}" ausente`)
  }

  const documentoFisicoId = identificarDocumentoFisico(bytesProtegidosOriginais).id
  const registros: RegistroExtraidoFaturaC6[] = []

  for (let linha = deteccao.linhaCabecalho + 1; linha <= worksheet.quantidadeLinhas; linha++) {
    const dataBruta = worksheet.valorCelula(linha, 1)
    const dataTexto = normalizarTexto(dataBruta)
    const finalCartao = normalizarTexto(worksheet.valorCelula(linha, 3))
    const categoriaBruta = normalizarTexto(worksheet.valorCelula(linha, 4))
    const descricao = normalizarTexto(worksheet.valorCelula(linha, 5))
    const parcelaBruta = normalizarTexto(worksheet.valorCelula(linha, 6))

    // Linha estruturalmente vazia (não observada no exemplar real, mas não deve virar registro fantasma).
    if (dataTexto === '' && descricao === '') continue

    const valorDolares = valorNumerico(worksheet.valorCelula(linha, 7))
    const cotacaoReais = valorNumerico(worksheet.valorCelula(linha, 8))
    const valorReais = valorNumerico(worksheet.valorCelula(linha, 9))

    registros.push({
      documentoFisicoId,
      provenancia: { aba: deteccao.aba, linha },
      dataCompra: normalizarData(dataBruta),
      finalCartao,
      categoriaEmissor: categoriaBruta === '' || categoriaBruta === '-' ? null : categoriaBruta,
      descricao,
      parcela: normalizarParcela(parcelaBruta),
      valorDolares,
      cotacaoReais,
      internacional: valorDolares !== 0,
      valorReais,
      sinalValor: valorReais < 0 ? 'Negativo' : 'Positivo'
    })
  }

  return { documentoFisicoId, registros }
}
