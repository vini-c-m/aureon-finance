import { LIMITE_COL_DATA, LIMITE_COL_DESCRICAO, LIMITE_COL_SALDO, LIMITE_COL_VALOR, LIMITE_FIM_COL_SALDO } from './estrutura.js'

/**
 * Reconstrução de texto para o PDF Santander: o gerador fragmenta cada
 * palavra em vários itens de texto (kerning/substituição de fonte).
 * Medido contra o exemplar real: gap entre fim de um item e início do
 * próximo é ~0 (mesma palavra) ou ~2pt (fronteira de palavra real) — nunca
 * ambíguo. Reconstrução por posição/gap, nunca por contagem de caracteres.
 */

export interface ItemPdfSantander {
  x: number
  width: number
  y: number
  texto: string
}

export interface LinhaSantander {
  y: number
  data: string
  descricao: string
  valor: string
  /** Saldo do dia impresso na coluna de saldo (só presente na última linha de cada dia) — `''` quando ausente. */
  saldo: string
  /** Linha inteira reconstruída ignorando colunas — só para detectar marcadores de seção (nunca para extrair dado de transação). */
  textoCompleto: string
}

const LIMITE_GAP_MESMA_PALAVRA = 1

/**
 * Tolerância vertical (pt) para considerar itens da MESMA linha visual. Medido no exemplar real: o passo entre linhas é ~9,2pt, e itens de uma
 * mesma linha podem divergir em ~0,001pt (ex.: descrição em y=430,5004 e valor em y=430,4996). Arredondar y (`Math.round`) separava estes itens
 * em "linhas" diferentes quando a fração cai na fronteira de 0,5 — a linha perdia o valor e o lançamento era descartado em silêncio
 * (auditoria forense Pacote 3, F01). Agrupa por proximidade, nunca por arredondamento.
 */
const TOLERANCIA_Y_MESMA_LINHA = 1.5

function reconstruirColuna(itens: readonly ItemPdfSantander[]): string {
  if (itens.length === 0) return ''
  const ordenados = [...itens].sort((a, b) => a.x - b.x)
  let texto = ordenados[0]!.texto
  let fimAnterior = ordenados[0]!.x + ordenados[0]!.width
  for (let i = 1; i < ordenados.length; i++) {
    const item = ordenados[i]!
    const gap = item.x - fimAnterior
    texto += gap < LIMITE_GAP_MESMA_PALAVRA ? item.texto : ` ${item.texto}`
    fimAnterior = item.x + item.width
  }
  return texto.trim()
}

/** Agrupa itens de uma página em linhas (por proximidade de y) e reconstrói data/descrição/valor/saldo por coluna. */
export function reconstruirLinhasPagina(itens: readonly ItemPdfSantander[]): LinhaSantander[] {
  const ordenados = [...itens].sort((a, b) => b.y - a.y) // topo -> base
  const grupos: { yReferencia: number; itens: ItemPdfSantander[] }[] = []
  for (const item of ordenados) {
    const grupo = grupos[grupos.length - 1]
    if (grupo && grupo.yReferencia - item.y <= TOLERANCIA_Y_MESMA_LINHA) grupo.itens.push(item)
    else grupos.push({ yReferencia: item.y, itens: [item] })
  }

  return grupos.map(({ yReferencia, itens: itensLinha }) => {
    const colData = itensLinha.filter((i) => i.x < LIMITE_COL_DATA)
    const colDescricao = itensLinha.filter((i) => i.x >= LIMITE_COL_DATA && i.x < LIMITE_COL_DESCRICAO)
    const colValor = itensLinha.filter((i) => i.x >= LIMITE_COL_VALOR && i.x < LIMITE_COL_SALDO)
    const colSaldo = itensLinha.filter((i) => i.x >= LIMITE_COL_SALDO && i.x < LIMITE_FIM_COL_SALDO)
    return {
      y: Math.round(yReferencia),
      data: reconstruirColuna(colData),
      descricao: reconstruirColuna(colDescricao),
      valor: reconstruirColuna(colValor),
      saldo: reconstruirColuna(colSaldo),
      textoCompleto: reconstruirColuna(itensLinha)
    }
  })
}
