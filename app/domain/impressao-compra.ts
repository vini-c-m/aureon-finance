import { createHash } from 'node:crypto'
import { canonizarDescricaoHistorico } from './chave-historico.js'

/**
 * Identidade de uma COMPRA de cartão (M3 — "mesma compra"). Uma decisão de titular A sobre uma compra específica (registrada na planilha dele ou aprovada
 * por ele uma a uma) vale para ESSA compra — nunca para o comerciante. Para transportar essa decisão numa instalação limpa sem planilha, o pacote leva só
 * uma IMPRESSÃO opaca (hash) da compra; o app calcula a mesma impressão a partir da linha da fatura e procura. Valor e data nunca saem daqui em claro.
 *
 * Três impressões, da mais estreita à mais larga:
 * - `linha`: banco + comerciante + parcela + valor + data da compra. É a linha exata da fatura (decisão aprovada uma a uma).
 * - `mes`:   banco + comerciante + parcela + valor + mês da planilha (a planilha não grava a data da compra em todas as linhas — só o mês da fatura).
 * - `plano`: banco + comerciante + data da compra + total de parcelas. Identifica a compra PARCELADA inteira: a decisão sobre uma parcela vale para as
 *            seguintes. Duas parcelas da mesma compra com destinos diferentes viram conflito (nunca se escolhe).
 *
 * O comerciante entra COMPACTO (só letras e dígitos, sem acento): "LOJA COM* FULANO" e "loja.com* fulano" são o mesmo texto; nenhum trecho, nenhuma
 * semelhança — igualdade. Puro: sem banco, sem disco.
 */

export type BancoCompra = 'c6' | 'santander' | 'itau'
export type TipoImpressaoCompra = 'linha' | 'mes' | 'plano'

/** Origem da linha (item proposto) → emissor da fatura. Só faturas de cartão: extrato bancário (PIX/TED/boleto) não é compra. */
export const BANCO_POR_ORIGEM: Readonly<Record<string, BancoCompra>> = {
  'lancamento-fatura-c6': 'c6',
  'lancamento-fatura-santander': 'santander',
  'lancamento-fatura-itau': 'itau'
}

export interface Parcela {
  atual: number
  total: number
}

export function textoCompacto(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

/** "17/03", "2025-03-17" ou "17/03/2025" → "17/03"; qualquer outra coisa → null (nunca adivinhada). */
export function diaMesDaCompra(data: string | null | undefined): string | null {
  if (typeof data !== 'string') return null
  const t = data.trim()
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t)
  if (m) return `${m[3]}/${m[2]}`
  m = /^(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?$/.exec(t)
  if (!m) return null
  const dia = Number(m[1])
  const mes = Number(m[2])
  if (dia < 1 || dia > 31 || mes < 1 || mes > 12) return null
  return `${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}`
}

const PARCELA_COLADA_C6 = /(\d{1,2})\/(\d{1,2})$/
const A_VISTA_C6 = /(?:única|unica)$/i

/**
 * Comerciante canônico de uma descrição (da planilha ou da linha da fatura): sem índice de cartão, data de compra, valor final nem parcela. A planilha grava a
 * fatura C6 com a parcela COLADA ao nome ("LOJAÚnica", "LOJA1/2"); as demais, com espaço ("LOJA 01/04"), que `canonizarDescricaoHistorico` já entende.
 */
export function comercianteCanonico(banco: BancoCompra, descricao: string): { compacto: string; parcela: Parcela | null; dataCompra: string | null } {
  let t = descricao.trim()
  let parcelaC6: Parcela | null = null
  if (banco === 'c6') {
    if (A_VISTA_C6.test(t)) t = t.replace(A_VISTA_C6, '')
    else {
      const p = PARCELA_COLADA_C6.exec(t)
      if (p && Number(p[1]) >= 1 && Number(p[1]) <= Number(p[2]) && Number(p[2]) >= 2) {
        parcelaC6 = { atual: Number(p[1]), total: Number(p[2]) }
        t = t.slice(0, p.index)
      }
    }
  }
  const c = canonizarDescricaoHistorico(t)
  return { compacto: textoCompacto(c.chave), parcela: parcelaC6 ?? c.parcela, dataCompra: diaMesDaCompra(c.dataCompra) }
}

/**
 * A fatura Itaú entrega a parcela COLADA ao nome em parte das linhas ("NOME-CT IO02/04", "NOME -CT 03/05"): o extrator guarda tudo na descrição e deixa `parcela` vazio. O aprendizado
 * precisa da descrição SEM a parcela (a mesma compra tem a mesma identidade em todas as parcelas). Só aceita parcela coerente (atual ≥ 1, atual ≤ total, total entre 2 e 99) e nunca fatia um
 * número maior ("1234/56" não tem parcela). A data da compra vem em coluna própria da fatura e nunca entra aqui.
 */
export function separarParcelaItau(descricao: string): { descricao: string; parcela: Parcela | null } {
  const m = /^(.*?)\s*(?<!\d)(\d{2})\/(\d{2})\s*$/.exec(descricao)
  if (!m) return { descricao, parcela: null }
  const atual = Number(m[2])
  const total = Number(m[3])
  if (atual < 1 || total < 2 || atual > total) return { descricao, parcela: null }
  return { descricao: m[1]!.trim(), parcela: { atual, total } }
}

const parcelaTexto = (p: Parcela | null) => (p === null ? '-' : `${p.atual}/${p.total}`)
const hash = (partes: readonly (string | number)[]) => createHash('sha256').update(['compra-v1', ...partes].join('|')).digest('hex').slice(0, 32)

export function impressaoLinha(a: { banco: BancoCompra; compacto: string; parcela: Parcela | null; centavos: number; dataCompra: string }): string {
  return hash(['linha', a.banco, a.compacto, parcelaTexto(a.parcela), a.centavos, a.dataCompra])
}

/** `mes` = "AAAA-MM" da fatura em que a linha apareceu (como a planilha a registra). */
export function impressaoMes(a: { banco: BancoCompra; compacto: string; parcela: Parcela | null; centavos: number; mes: string }): string {
  return hash(['mes', a.banco, a.compacto, parcelaTexto(a.parcela), a.centavos, a.mes])
}

export function impressaoPlano(a: { banco: BancoCompra; compacto: string; dataCompra: string; total: number }): string {
  return hash(['plano', a.banco, a.compacto, a.dataCompra, a.total])
}

/** Mês absoluto (ano*12 + mês 0-11) ⇄ "AAAA-MM". */
export const mesAbsoluto = (ano: number, mes1a12: number) => ano * 12 + (mes1a12 - 1)
export const mesTexto = (absoluto: number) => `${Math.floor(absoluto / 12)}-${String((absoluto % 12) + 1).padStart(2, '0')}`

/**
 * Identidade de uma linha de fatura já importada, pronta para as três impressões. `mesesFatura` são os meses em que a planilha PODE ter registrado essa linha
 * (o mês da fatura): Santander = o mês do vencimento (exato); C6 = um ou dois meses depois da compra (fechamento no fim do mês). Itaú não tem regra de mês
 * comprovada — só `linha` e `plano`.
 */
export interface IdentidadeCompra {
  banco: BancoCompra
  compacto: string
  parcela: Parcela | null
  centavos: number
  dataCompra: string | null
  mesesFatura: string[]
}

export function impressoesDaIdentidade(id: IdentidadeCompra): { linha: string | null; plano: string | null; meses: string[] } {
  return {
    linha: id.dataCompra === null ? null : impressaoLinha({ ...id, dataCompra: id.dataCompra }),
    plano: id.parcela === null || id.dataCompra === null ? null : impressaoPlano({ banco: id.banco, compacto: id.compacto, dataCompra: id.dataCompra, total: id.parcela.total }),
    meses: id.mesesFatura.map((mes) => impressaoMes({ ...id, mes }))
  }
}
