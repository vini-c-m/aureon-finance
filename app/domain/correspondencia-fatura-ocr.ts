import { createHash } from 'node:crypto'

/**
 * Correspondência entre uma fatura Itaú lida por OCR assistido e outra fatura Itaú (PDF textual ou outra leitura OCR) do MESMO
 * vencimento declarado — correção P0 de dupla contabilização (seção 12).
 *
 * Regras (puras, sem I/O, independentes de ordem, nome de arquivo ou hash dos bytes):
 * - Linha FORTE: mesma data dd/mm, mesmo valor em centavos, parcela compatível (igual, ou ausente de um dos lados — a leitura OCR
 *   costuma carregar o "k/n" na descrição) e descrição COMPATÍVEL: uma contém a outra, tolerando ruído de OCR (até 20% do texto
 *   menor em edições). Evidência real: a descrição lida por OCR é SEMPRE mais longa que a do PDF (carrega texto extra), então a
 *   comparação é por contenção aproximada, nunca por igualdade.
 * - Linha FRACA: data, valor e parcela batem, mas a descrição não é compatível. Nunca prova nada; só impede a classificação "distinta".
 * - `equivalente` só com PROVA conjunta: TODA linha confirmada do OCR é forte e casa com uma linha DISTINTA do outro documento
 *   (a mesma linha do outro lado nunca casa duas vezes) E a identidade é corroborada — total impresso do OCR igual ao total do outro
 *   documento, OU ao menos `LINHAS_MINIMAS_SEM_TOTAL` linhas fortes. Nesse caso o OCR não traz fato algum que o outro já não tenha.
 *   O total impresso NÃO é exigido: no documento real ele diverge do total textual (causa não confirmada).
 * - `ambigua` quando há correspondência parcial (forte ou fraca) ou total igual sem linhas, mas a prova completa não existe:
 *   nunca vira equivalência automática — exige decisão humana.
 * - `distinta` quando nada corrobora: documentos independentes, ambos contam.
 * Valor, data e total iguais SOZINHOS nunca provam equivalência.
 */

export interface LinhaComparavel {
  /** dd/mm (a fatura Itaú não traz o ano do lançamento). */
  data: string
  centavos: number
  /** `k/n` ou `null`. */
  parcela: string | null
  descricao: string
}

export type RelacaoFaturaOcr = 'equivalente' | 'ambigua' | 'distinta'

export type MotivoRelacaoFaturaOcr =
  | 'prova-completa'
  | 'prova-por-linhas'
  | 'corroboracao-insuficiente'
  | 'linhas-sem-correspondencia'
  | 'correspondencia-parcial'
  | 'sem-correspondencia'

export interface ComparacaoFaturaOcr {
  relacao: RelacaoFaturaOcr
  motivo: MotivoRelacaoFaturaOcr
  /** Linhas confirmadas do OCR. */
  linhasOcr: number
  /** Dessas, quantas casam FORTE com uma linha distinta do outro documento. */
  linhasCasadas: number
  /** Linhas que só batem em data, valor e parcela (descrição incompatível). */
  linhasFracas: number
  totalIgual: boolean
}

/** Fração do texto menor tolerada em edições (ruído de OCR) ao procurar uma descrição dentro da outra. */
export const TOLERANCIA_DESCRICAO = 0.2
/** Descrição normalizada menor que isto exige contenção exata (pouco texto para tolerar edição). */
export const TAMANHO_MINIMO_DESCRICAO_APROXIMADA = 5
/** Sem total impresso conferido, a identidade só é corroborada com pelo menos este número de linhas fortes. */
export const LINHAS_MINIMAS_SEM_TOTAL = 5

export function normalizarDescricao(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
}

/** Menor distância de edição de `padrao` dentro de QUALQUER trecho de `texto` (Sellers): 0 = contido exatamente. */
function distanciaDeContencao(padrao: string, texto: string): number {
  let anterior = new Array<number>(texto.length + 1).fill(0)
  for (let i = 1; i <= padrao.length; i++) {
    const atual = [i]
    for (let j = 1; j <= texto.length; j++) {
      atual[j] = Math.min(anterior[j]! + 1, atual[j - 1]! + 1, anterior[j - 1]! + (padrao[i - 1] === texto[j - 1] ? 0 : 1))
    }
    anterior = atual
  }
  return Math.min(...anterior)
}

/** Distância (em edições) entre a descrição menor e a maior; `null` quando não são compatíveis. */
export function distanciaDescricao(a: string, b: string): number | null {
  const na = normalizarDescricao(a)
  const nb = normalizarDescricao(b)
  if (na.length === 0 || nb.length === 0) return null
  const [curto, longo] = na.length <= nb.length ? [na, nb] : [nb, na]
  if (curto.length < TAMANHO_MINIMO_DESCRICAO_APROXIMADA) return longo.includes(curto) ? 0 : null
  const d = distanciaDeContencao(curto, longo)
  return d <= Math.floor(TOLERANCIA_DESCRICAO * curto.length) ? d : null
}

export const descricoesCompativeis = (a: string, b: string): boolean => distanciaDescricao(a, b) !== null

const parcelaCompativel = (a: string | null, b: string | null) => a === null || b === null || a === b
const mesmaEstrutura = (a: LinhaComparavel, b: LinhaComparavel) => a.data === b.data && a.centavos === b.centavos && parcelaCompativel(a.parcela, b.parcela)
const chaveOrdem = (l: LinhaComparavel) => `${l.data}|${l.centavos}|${l.parcela ?? ''}|${normalizarDescricao(l.descricao)}`

/**
 * Casa cada linha do OCR com UMA linha distinta do outro documento: primeiro as FORTES (melhor descrição primeiro), depois, com as
 * que sobraram, as FRACAS. Determinístico: linhas ordenadas por chave. A mesma linha do outro lado nunca casa duas vezes.
 */
function casar(ocr: readonly LinhaComparavel[], par: readonly LinhaComparavel[]): { fortes: number; fracas: number } {
  const ordenar = (ls: readonly LinhaComparavel[]) => [...ls].sort((x, y) => chaveOrdem(x).localeCompare(chaveOrdem(y)))
  const livresPar = ordenar(par)
  const naoCasadas: LinhaComparavel[] = []
  let fortes = 0
  for (const linha of ordenar(ocr)) {
    let melhor = -1
    let melhorDistancia = Number.POSITIVE_INFINITY
    for (let i = 0; i < livresPar.length; i++) {
      const candidata = livresPar[i]!
      if (!mesmaEstrutura(linha, candidata)) continue
      const d = distanciaDescricao(linha.descricao, candidata.descricao)
      if (d !== null && d < melhorDistancia) {
        melhorDistancia = d
        melhor = i
      }
    }
    if (melhor >= 0) {
      livresPar.splice(melhor, 1)
      fortes++
    } else {
      naoCasadas.push(linha)
    }
  }
  let fracas = 0
  for (const linha of naoCasadas) {
    const i = livresPar.findIndex((c) => mesmaEstrutura(linha, c))
    if (i >= 0) {
      livresPar.splice(i, 1)
      fracas++
    }
  }
  return { fortes, fracas }
}

export function compararFaturaOcr(
  ocr: readonly LinhaComparavel[],
  totalImpressoOcrCentavos: number | null,
  par: readonly LinhaComparavel[],
  totalParCentavos: number | null
): ComparacaoFaturaOcr {
  const { fortes, fracas } = casar(ocr, par)
  const totalIgual = totalImpressoOcrCentavos !== null && totalParCentavos !== null && totalImpressoOcrCentavos === totalParCentavos
  const base = { linhasOcr: ocr.length, linhasCasadas: fortes, linhasFracas: fracas, totalIgual }
  if (ocr.length > 0 && fortes === ocr.length) {
    if (totalIgual) return { ...base, relacao: 'equivalente', motivo: 'prova-completa' }
    if (fortes >= LINHAS_MINIMAS_SEM_TOTAL) return { ...base, relacao: 'equivalente', motivo: 'prova-por-linhas' }
    return { ...base, relacao: 'ambigua', motivo: 'corroboracao-insuficiente' }
  }
  if (fortes + fracas > 0) return { ...base, relacao: 'ambigua', motivo: 'correspondencia-parcial' }
  if (totalIgual) return { ...base, relacao: 'ambigua', motivo: 'linhas-sem-correspondencia' }
  return { ...base, relacao: 'distinta', motivo: 'sem-correspondencia' }
}

/**
 * Impressão do ESTADO comparado (conteúdo confirmado do OCR + conteúdo do outro documento + ids): a decisão humana só vale
 * enquanto ela for idêntica. Qualquer linha nova promovida, ou documento novo, a invalida — nunca é reaplicada em silêncio.
 */
export function impressaoDoPar(documentoOcrId: string, documentoParId: string, ocr: readonly LinhaComparavel[], par: readonly LinhaComparavel[]): string {
  const material = (ls: readonly LinhaComparavel[]) => ls.map((l) => `${l.data}|${l.centavos}|${l.parcela ?? ''}|${normalizarDescricao(l.descricao)}`).sort()
  return createHash('sha256').update(JSON.stringify({ o: documentoOcrId, p: documentoParId, lo: material(ocr), lp: material(par) })).digest('hex')
}
