// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- build Node/legacy do pdfjs-dist, sem globais de DOM.
import type * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import { pdfjs as carregarPdfjs } from '../shared/bibliotecas.js'
import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type { RegistroExtraidoContaCorrenteSantander, ResultadoExtracaoContaCorrenteSantander } from '../../domain/registro-extraido.js'
import { reconstruirLinhasPagina, type ItemPdfSantander, type LinhaSantander } from './reconstruir-linhas.js'
import { conferirSaldosDiarios, paraCentavosInteiros, type PontoSaldoImpresso } from '../../domain/conferencia-saldos-santander.js'
import { CampoInesperadoErrorSantander, FormatoNaoReconhecidoErrorSantander, PADRAO_DATA_DDMM, PADRAO_TEM_LETRA, PADRAO_VALOR } from './estrutura.js'

const MARCADOR_INICIO_TABELA = 'Movimentação'
/** Marcadores que fecham definitivamente a seção de Movimentação (evidência do exemplar real: nunca reaparece depois, nunca confundido com lançamento). */
const MARCADORES_FIM_TABELA = ['LIMITE DA CONTA', 'Poupança', 'Resumo']

export function itensDaPagina(content: { items: unknown[] }): ItemPdfSantander[] {
  const itens: ItemPdfSantander[] = []
  for (const item of content.items) {
    if (!item || typeof item !== 'object' || !('str' in item) || !('transform' in item) || !('width' in item)) continue
    const texto = (item as { str: unknown }).str
    if (typeof texto !== 'string' || texto.trim() === '') continue
    const transform = (item as { transform: number[] }).transform
    const width = (item as { width: unknown }).width
    itens.push({ x: transform[4] ?? 0, y: transform[5] ?? 0, width: typeof width === 'number' ? width : 0, texto })
  }
  return itens
}

/** Banner "mês/ano" num único item de texto (ex.: "Julho/2026"): nome de mês por extenso, barra e ano. */
const PADRAO_BANNER_NUM_ITEM = /^(?:janeiro|fevereiro|mar[cç]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\s*\/\s*(20\d{2})$/i

/**
 * Ano do documento, da página 1 — nunca combinado por reconstrução de texto fragmentado (evita ambiguidade). Fonte: um item de texto isolado "20NN" (banner
 * "mês/" + "ano" do exemplar real); sem ele (revalidação 06/12/2026), o ano de um banner inteiro num só item ("Julho/2026"), desde que todos os itens desse
 * tipo tragam o MESMO ano. A competência continua sendo conferida pelo escopo (banner no topo × datas dos lançamentos).
 */
function extrairAno(itensPagina1: readonly ItemPdfSantander[]): string {
  const item = itensPagina1.find((i) => /^20\d{2}$/.test(i.texto.trim()))
  if (item) return item.texto.trim()
  const anosDoBanner = new Set(itensPagina1.map((i) => PADRAO_BANNER_NUM_ITEM.exec(i.texto.replace(/\s+/g, ' ').trim())?.[1]).filter((a): a is string => a !== undefined))
  if (anosDoBanner.size === 1) return [...anosDoBanner][0]!
  throw new FormatoNaoReconhecidoErrorSantander('ano do documento não encontrado na página 1')
}

function paraValorComSinal(valorTexto: string): number {
  const match = PADRAO_VALOR.exec(valorTexto)
  if (!match) throw new CampoInesperadoErrorSantander(`valor em formato inesperado: "${valorTexto}"`)
  const numero = Number(match[1]!.replace(/\./g, '').replace(',', '.'))
  return match[2] === '-' ? -numero : numero
}

/**
 * Extrai o extrato de conta corrente Santander. Máquina de estados sobre o
 * fluxo contínuo de linhas do documento inteiro (a primeira página do
 * corpo usa cabeçalho de agência/SAC em vez do banner "Extrato Consolidado
 * Inteligente" — banner não é um sinal confiável de "página com dados",
 * só o marcador de texto "Movimentação" liga a extração, e os marcadores
 * de fim ("Limite da Conta"/"Poupança"/"Resumo") desligam definitivamente).
 * Pendência nunca atravessa página (layout real sempre traz tipo+valor e
 * complemento na mesma página).
 */
export async function extrairRegistrosSantander(bytes: Uint8Array): Promise<ResultadoExtracaoContaCorrenteSantander> {
  let doc
  try {
    doc = await carregarPdfjs().getDocument({ data: bytes.slice() }).promise
  } catch {
    throw new FormatoNaoReconhecidoErrorSantander('não foi possível abrir o PDF')
  }

  const documentoFisicoId = identificarDocumentoFisico(bytes).id
  const registros: RegistroExtraidoContaCorrenteSantander[] = []
  const saldosImpressos: PontoSaldoImpresso[] = []

  try {
    const paginaUm = await doc.getPage(1)
    const ano = extrairAno(itensDaPagina(await paginaUm.getTextContent()))

    let dataAtual: string | null = null
    let iniciouTabela = false
    let fimDaTabela = false

    for (let numeroPagina = 1; numeroPagina <= doc.numPages && !fimDaTabela; numeroPagina++) {
      const page = await doc.getPage(numeroPagina)
      const content = await page.getTextContent()
      const linhas = reconstruirLinhasPagina(itensDaPagina(content))

      let pendente: { linha: LinhaSantander; data: string } | null = null

      const finalizarPendente = (complemento: string | null) => {
        if (!pendente) return
        // Saldo do dia impresso na mesma linha do lançamento (só na última linha de cada dia). Formato ilegível = sem ponto de conferência,
        // nunca um saldo inventado: a conferência exige ao menos dois pontos válidos.
        if (PADRAO_VALOR.test(pendente.linha.saldo)) {
          saldosImpressos.push({ indiceRegistro: registros.length, data: pendente.data, saldoCentavos: paraCentavosInteiros(paraValorComSinal(pendente.linha.saldo)) })
        }
        registros.push({
          documentoFisicoId,
          provenancia: { aba: `pagina-${numeroPagina}`, linha: pendente.linha.y },
          dataLancamento: pendente.data,
          descricaoLancamento: pendente.linha.descricao,
          complemento,
          valorNormalizado: paraValorComSinal(pendente.linha.valor)
        })
        pendente = null
      }

      for (const linha of linhas) {
        if (MARCADORES_FIM_TABELA.some((marcador) => linha.textoCompleto.includes(marcador))) {
          fimDaTabela = true
          break
        }
        if (linha.textoCompleto.includes(MARCADOR_INICIO_TABELA)) iniciouTabela = true
        if (!iniciouTabela) continue

        if (PADRAO_DATA_DDMM.test(linha.data)) {
          const [dia, mes] = linha.data.split('/')
          dataAtual = `${ano}-${mes}-${dia}`
        }

        if (PADRAO_VALOR.test(linha.valor) && PADRAO_TEM_LETRA.test(linha.descricao)) {
          finalizarPendente(null) // transação anterior sem complemento (defensivo — não observado no exemplar real)
          if (dataAtual === null) {
            throw new FormatoNaoReconhecidoErrorSantander('transação encontrada antes de qualquer data — layout inesperado')
          }
          pendente = { linha, data: dataAtual }
          continue
        }

        if (linha.descricao !== '' && PADRAO_TEM_LETRA.test(linha.descricao) && pendente) {
          finalizarPendente(linha.descricao)
        }
      }
      finalizarPendente(null) // nunca carrega pendência de uma página para a próxima
    }
  } finally {
    await doc.cleanup()
  }

  const conferenciaSaldos = conferirSaldosDiarios(
    registros.map((r) => paraCentavosInteiros(r.valorNormalizado)),
    saldosImpressos,
    registros.map((r) => r.dataLancamento)
  )
  return { documentoFisicoId, registros, conferenciaSaldos, saldosImpressos }
}
