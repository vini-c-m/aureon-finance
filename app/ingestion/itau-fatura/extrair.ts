import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type {
  ParcelaFuturaExtraida,
  ParcelaInfoItau,
  ProvenienciaItauFatura,
  RegistroExtraidoFaturaItau,
  ResultadoExtracaoFaturaItau,
  SecaoLancamentoFaturaItau
} from '../../domain/registro-extraido.js'
import { detectarFormatoItauFatura } from './detectar.js'
import {
  CampoInesperadoErrorItau,
  FormatoNaoReconhecidoErrorItau,
  RE_DATA_DDMM,
  RE_REPASSE_IOF,
  ehLinhaCabecalhoColuna,
  ehLinhaPortador,
  ehLinhaSubtotal,
  ehTotalDosLancamentosAtuais,
  identificarTituloSecao,
  itensDeLancamento,
  pareceLancamentoNaoInterpretado,
  valorDoSubtotalDeCartao,
  type SecaoFatura
} from './estrutura.js'
import type { ColunaPagina, LinhaTexto, PaginaTexto } from './pdf-texto.js'
import { conferirLancamentosItau, extrairEvidenciaDocumentoItau, lerTotaisLancamentosAtuais } from './evidencia-documento.js'

const RE_PARCELA_TOKEN = /^(\d{1,2})\/(\d{1,2})$/

function normalizarValor(texto: string): number {
  const limpo = texto.replace(/\s/g, '').replace(/\./g, '').replace(',', '.')
  const numero = Number(limpo)
  if (!Number.isFinite(numero)) {
    throw new CampoInesperadoErrorItau('valor monetário em formato inesperado')
  }
  return numero
}

/** Só extrai parcela de um token SEPARADO (item próprio) — nunca fatia texto livre fundido (decisão aprovada F1-F). */
function extrairParcela(itensMeio: readonly string[]): ParcelaInfoItau | null {
  for (const item of itensMeio) {
    const texto = item.trim()
    const match = RE_PARCELA_TOKEN.exec(texto)
    if (match) {
      const [, atual, total] = match
      return { parcelaAtual: Number(atual), totalParcelas: Number(total), textoOriginal: texto }
    }
  }
  return null
}

function ehLinhaContinuacao(linha: LinhaTexto, secao: SecaoFatura): boolean {
  if (ehLinhaPortador(linha.texto)) return false
  if (ehLinhaCabecalhoColuna(linha.texto)) return false
  if (identificarTituloSecao(linha.texto)) return false
  if (ehLinhaSubtotal(linha.texto)) return false
  const primeiro = linha.itens[0]
  if (primeiro && RE_DATA_DDMM.test(primeiro)) return false
  // Um lançamento em forma ainda não vista (lido ou não) nunca é engolido como complemento do anterior
  if (itensDeLancamento(linha.itens) !== null || pareceLancamentoNaoInterpretado(linha.texto, secao)) return false
  return true
}

interface EstadoFluxo {
  portadorAtual: string | null
  secaoAtual: SecaoFatura
  /** Data (dd/mm) da última transação internacional lida — o repasse de IOF impresso logo abaixo pertence a esse bloco. */
  dataUltimaInternacional: string | null
  /** Conferência da leitura: depois do total impresso nada mais é lançamento da fatura atual. */
  lancamentosEncerrados: boolean
  linhasNaoInterpretadas: number
  subtotaisDivergentes: number
  somaDoBlocoCentavos: number
}

const SECAO_DO_LANCAMENTO: Partial<Record<SecaoFatura, SecaoLancamentoFaturaItau>> = {
  correnteNacional: 'compras-saques',
  internacional: 'internacional',
  produtosServicos: 'produtos-servicos'
}

function processarColuna(
  numeroPagina: number,
  colunaPagina: ColunaPagina,
  documentoFisicoId: string,
  lancamentosCorrentes: RegistroExtraidoFaturaItau[],
  parcelasFuturas: ParcelaFuturaExtraida[],
  estado: EstadoFluxo,
  portadorDaFatura: string | null
): void {
  const linhas = colunaPagina.linhas
  let indiceLinha = 0

  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i]!
    indiceLinha++

    if (ehTotalDosLancamentosAtuais(linha.texto)) estado.lancamentosEncerrados = true
    const subtotal = valorDoSubtotalDeCartao(linha.texto)
    if (subtotal !== null) {
      if (Math.round(normalizarValor(subtotal) * 100) !== estado.somaDoBlocoCentavos) estado.subtotaisDivergentes++
      estado.somaDoBlocoCentavos = 0
    }
    // "Lançamentos no cartão (final …) valor" também traz "(final …)", mas é o SUBTOTAL que encerra o bloco do cartão, nunca um portador.
    if (ehLinhaSubtotal(linha.texto) && ehLinhaPortador(linha.texto)) {
      estado.portadorAtual = null
      continue
    }
    if (ehLinhaPortador(linha.texto)) {
      estado.portadorAtual = linha.texto
      continue
    }
    if (ehLinhaCabecalhoColuna(linha.texto)) {
      continue
    }
    const tituloSecao = identificarTituloSecao(linha.texto)
    if (tituloSecao) {
      estado.secaoAtual = tituloSecao
      continue
    }
    const iof = estado.secaoAtual === 'internacional' ? RE_REPASSE_IOF.exec(linha.texto) : null
    if (iof && estado.dataUltimaInternacional !== null) {
      // O repasse de IOF é encargo real da fatura (compõe o "Total lançamentos inter."); a data é a da transação internacional do mesmo bloco, impressa acima dele.
      lancamentosCorrentes.push({
        documentoFisicoId,
        provenancia: { pagina: numeroPagina, coluna: colunaPagina.coluna, indiceLinha },
        portadorObservado: estado.portadorAtual,
        dataBruta: estado.dataUltimaInternacional,
        estabelecimento: 'Repasse de IOF (transação internacional)',
        linhaComplementar: null,
        valorReais: normalizarValor(iof[1]!),
        parcela: null,
        secao: 'internacional'
      })
      continue
    }
    if (ehLinhaSubtotal(linha.texto)) {
      continue
    }

    const itens = itensDeLancamento(linha.itens)
    if (itens === null) {
      // Linha de continuação órfã (já consumida por uma transação anterior) ou texto informativo fora de qualquer seção conhecida — ignorada. Se tem cara de lançamento, conta
      // como indício de leitura incompleta (nunca vira lançamento).
      if (!estado.lancamentosEncerrados && pareceLancamentoNaoInterpretado(linha.texto, estado.secaoAtual)) estado.linhasNaoInterpretadas++
      continue
    }

    // Antes de qualquer título de seção conhecido ('nenhuma') não há como saber o que a linha é — nunca extraída.
    if (estado.secaoAtual === 'nenhuma') continue

    const dataBruta = itens[0]!
    const valorReais = normalizarValor(itens[itens.length - 1]!)
    const itensMeio = itens.slice(1, -1)
    if (estado.secaoAtual === 'correnteNacional') estado.somaDoBlocoCentavos += Math.round(valorReais * 100)
    const parcela = extrairParcela(itensMeio)
    const estabelecimento = itensMeio
      .filter((item) => !(parcela !== null && item.trim() === parcela.textoOriginal))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()

    const provenancia: ProvenienciaItauFatura = {
      pagina: numeroPagina,
      coluna: colunaPagina.coluna,
      indiceLinha
    }

    let linhaComplementar: string | null = null
    const proxima = linhas[i + 1]
    if (proxima && ehLinhaContinuacao(proxima, estado.secaoAtual)) {
      linhaComplementar = proxima.texto
      i++
      indiceLinha++
    }

    const secaoLancamento = SECAO_DO_LANCAMENTO[estado.secaoAtual]
    if (secaoLancamento !== undefined) {
      if (secaoLancamento === 'internacional') estado.dataUltimaInternacional = dataBruta
      lancamentosCorrentes.push({
        documentoFisicoId,
        provenancia,
        // "Produtos e serviços" não repete o portador: sem um bloco aberto, é cobrança da própria fatura, cujo cartão (e portador) o documento imprime no cabeçalho
        portadorObservado: estado.portadorAtual ?? (secaoLancamento === 'produtos-servicos' ? portadorDaFatura : null),
        dataBruta,
        estabelecimento,
        linhaComplementar,
        valorReais,
        parcela,
        secao: secaoLancamento
      })
    } else {
      parcelasFuturas.push({
        documentoFisicoId,
        provenancia,
        portadorObservado: estado.portadorAtual,
        dataBruta,
        estabelecimento,
        valorReais,
        parcela
      })
    }
  }
}

const RE_CARTAO_DA_FATURA = /Cart[aã]o\s+\d{4}\.[Xx*]{4}\.[Xx*]{4}\.(\d{4})/
const RE_FINAL = /\(\s*final\s*(\d{4})\s*\)/i

/** Portador impresso ("NOME (final 1234)") do cartão do CABEÇALHO da fatura. Só quando o documento traz um único cartão no cabeçalho e um único portador com esse final. */
function portadorDoCartaoDaFatura(paginas: readonly PaginaTexto[]): string | null {
  const finais = new Set<string>()
  const portadores = new Map<string, Set<string>>()
  for (const pagina of paginas) {
    for (const coluna of pagina.colunas) {
      for (const { texto } of coluna.linhas) {
        const cartao = RE_CARTAO_DA_FATURA.exec(texto)
        if (cartao) finais.add(cartao[1]!)
        const final = ehLinhaPortador(texto) && !ehLinhaSubtotal(texto) ? RE_FINAL.exec(texto)?.[1] : undefined
        if (final) portadores.set(final, (portadores.get(final) ?? new Set<string>()).add(texto))
      }
    }
  }
  const candidatos = finais.size === 1 ? portadores.get([...finais][0]!) : undefined
  return candidatos?.size === 1 ? [...candidatos][0]! : null
}

/**
 * Extrai lançamentos correntes + parcelas futuras da fatura Itaú a partir
 * do texto JÁ EXTRAÍDO/posicionado (após desbloqueio). Cada coluna de
 * cada página é processada como um fluxo independente, com seu próprio
 * estado de portador/seção — nunca herda contexto de outro fluxo
 * . `bytesProtegidosOriginais` só identifica o DocumentoFisico.
 */
export async function extrairFaturaItau(
  bytesProtegidosOriginais: Uint8Array,
  paginas: PaginaTexto[]
): Promise<ResultadoExtracaoFaturaItau> {
  const deteccao = detectarFormatoItauFatura(paginas)
  if (!deteccao.reconhecido) {
    throw new FormatoNaoReconhecidoErrorItau(deteccao.motivo)
  }

  const documentoFisicoId = identificarDocumentoFisico(bytesProtegidosOriginais).id
  const lancamentosCorrentes: RegistroExtraidoFaturaItau[] = []
  const parcelasFuturas: ParcelaFuturaExtraida[] = []

  // Ordem de leitura REAL da fatura (evidência: fatura Itaú de 03/2026): coluna esquerda → coluna direita → coluna esquerda da página seguinte. A coluna
  // direita CONTINUA o portador e a seção da esquerda (repete só o título da seção, não o portador); por isso o estado é ÚNICO, nunca um por coluna.
  const estado: EstadoFluxo = { portadorAtual: null, secaoAtual: 'nenhuma', dataUltimaInternacional: null, lancamentosEncerrados: false, linhasNaoInterpretadas: 0, subtotaisDivergentes: 0, somaDoBlocoCentavos: 0 }

  const portadorDaFatura = portadorDoCartaoDaFatura(paginas)
  for (const pagina of paginas) {
    for (const colunaPagina of pagina.colunas) {
      processarColuna(pagina.numero, colunaPagina, documentoFisicoId, lancamentosCorrentes, parcelasFuturas, estado, portadorDaFatura)
    }
  }

  const conferencia = conferirLancamentosItau(
    lerTotaisLancamentosAtuais(paginas),
    lancamentosCorrentes.reduce((soma, l) => soma + Math.round(l.valorReais * 100), 0),
    { linhasNaoInterpretadas: estado.linhasNaoInterpretadas, subtotaisDivergentes: estado.subtotaisDivergentes }
  )
  return { documentoFisicoId, lancamentosCorrentes, parcelasFuturas, secoesNaoExtraidas: [], documento: { ...extrairEvidenciaDocumentoItau(paginas), conferencia } }
}
