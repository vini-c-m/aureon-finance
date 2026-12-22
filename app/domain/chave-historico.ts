import { createHash } from 'node:crypto'

/**
 * Chave CANÔNICA do histórico de compras. A planilha do usuário grava a mesma compra de formas diferentes ao longo do tempo
 * ("3 15/10 LOJA 01/06 30,00" até jan; "LOJA 04/06" em fev). Sem canonizar, o mesmo comerciante vira várias chaves: o conflito entre elas fica escondido e o
 * apoio é subcontado. Aqui sai só o ruído de LINHA (índice do cartão, data da compra, valor final, parcela); o nome do comerciante fica como está.
 *
 * Puro: sem disco, sem banco. A data e o valor nunca saem daqui — só uma impressão opaca (âncora) da COMPRA.
 */

export interface DescricaoCanonica {
  /** Nome do comerciante/histórico, sem índice de cartão, data de compra, valor final nem parcela (minúsculas e espaços colapsados). */
  chave: string
  /** Parcela da linha ("04/06" → atual 4, total 6), quando houver. */
  parcela: { atual: number; total: number } | null
  /** Data de compra que abre a descrição ("15/10"), quando houver. Só para a âncora. */
  dataCompra: string | null
}

const VALOR_FINAL = /\s+-?\d{1,3}(?:\.\d{3})*,\d{2}$/
const PARCELA_FINAL = /(?:\s|\s-)(\d{1,2})\/(\d{1,2})$/
/**
 * Linha da fatura Itaú que a planilha gravou INTEIRA na célula de descrição, como texto separado por vírgula: "dd/mm,COMERCIANTE,valor,Titular (1234)". A parte útil é só o comerciante
 * (a data é a da compra; valor e titular nunca viram chave).
 */
const LINHA_COMPOSTA = /^(\d{1,2}\/\d{1,2}),([^,]+),-?\d+(?:\.\d+)?,[^,]*\(\d{4}\)$/
const INDICE_CARTAO = /^\d\s+(?=\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\s)/
const DATA_INICIAL = /^(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s+/

export function canonizarDescricaoHistorico(descricao: string): DescricaoCanonica {
  let t = descricao.trim().toLowerCase().replace(/\s+/g, ' ')
  const composta = LINHA_COMPOSTA.exec(t)
  const dataDaLinhaComposta = composta ? composta[1]! : null
  if (composta) t = composta[2]!.trim()
  t = t.replace(VALOR_FINAL, '')
  let parcela: DescricaoCanonica['parcela'] = null
  const p = PARCELA_FINAL.exec(t)
  if (p) {
    const atual = Number(p[1])
    const total = Number(p[2])
    // "27/09" no fim de um texto sem outra data não é parcela: parcela exige 1 <= atual <= total <= 99.
    if (atual >= 1 && atual <= total && total >= 2) {
      parcela = { atual, total }
      t = t.slice(0, p.index)
    }
  }
  t = t.replace(INDICE_CARTAO, '')
  let dataCompra: string | null = null
  const d = DATA_INICIAL.exec(t)
  if (d) {
    dataCompra = d[1]!
    t = t.slice(d[0].length)
  } else if (dataDaLinhaComposta !== null) dataCompra = dataDaLinhaComposta
  return { chave: t.trim(), parcela, dataCompra }
}

const impressao = (texto: string) => createHash('sha256').update(texto).digest('hex').slice(0, 12)

/**
 * Âncora da COMPRA (não da parcela). Parcelado: comerciante + total de parcelas + mês em que a 1ª parcela caiu (mês da linha menos parcelaAtual-1), que é o mesmo
 * para todas as parcelas, tenham elas data de compra ou não. À vista com data de compra: comerciante + data. Sem nada disso: a data da linha.
 * `mesDaLinha` = ano*12 + mês (0-11) da data da linha do histórico; `dataLinha` = AAAA-MM-DD.
 */
export function ancoraDaCompra(c: DescricaoCanonica, mesDaLinha: number | null, dataLinha: string | null): string | null {
  if (c.parcela !== null && mesDaLinha !== null) return impressao(`p|${c.chave}|${c.parcela.total}|${mesDaLinha - (c.parcela.atual - 1)}`)
  if (c.dataCompra !== null) return impressao(`c|${c.chave}|${c.dataCompra}`)
  return dataLinha !== null ? impressao(`l|${dataLinha}`) : null
}

/** Qualificador de PLANO de parcelamento acrescentado ao final da chave de uma regra de compra parcelada ("connect lm @6x"). */
export const SUFIXO_PLANO = /\s@(\d{1,2})x$/
export const qualificadorDePlano = (total: number) => ` @${total}x`
