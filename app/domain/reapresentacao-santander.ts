import { createHash } from 'node:crypto'
import { chaveDoFato } from './equivalencia-fatos.js'

/**
 * Proteção contra duplicação quando uma fatura Santander JÁ incorporada por revisão humana é reapresentada (bytes diferentes, ou extração melhor que
 * agora concilia sozinha). O cartão decidido pelo usuário pode diferir do cartão por coluna que a extração atribui; como `cartaoObservado` faz parte
 * da identidade financeira (`chaveDoFato`), a comparação financeira pura não reconheceria os mesmos fatos e criaria uma segunda cópia.
 *
 * Esta regra NÃO relaxa a identidade financeira. Ela só concede equivalência quando DUAS provas independentes coincidem:
 *  (1) os lançamentos, comparados como multiconjunto COMPLETO sem cartão nem titular (nunca um lançamento isolado, nunca só valor/data/cartão);
 *  (2) a impressão documental da fatura — vencimento com ano, cobertura, os quatro totais do resumo impresso, produto e titular —, que vem do
 *      cabeçalho e do resumo e não depende de como cada linha foi lida.
 * Qualquer outra combinação que sugira reapresentação é RETIDA para análise (nenhum fato novo), nunca resolvida por palpite.
 *
 * Não é deduplicação por conteúdo: lançamentos legitimamente idênticos dentro do mesmo documento continuam distintos (multiconjunto), faturas
 * diferentes com lançamentos parecidos seguem o fluxo normal, e nada já incorporado é alterado.
 */
export interface DocumentoSantanderParaImpressao {
  vencimentoOriginal: string | null
  cobertura: { inicioOriginal: string; fimOriginal: string } | null
  resumoDeclarado: { despesasBrasil: number; despesasExterior: number; pagamentos: number; creditos: number } | null
  produtoObservado: string | null
  titularObservado: string | null
}

/**
 * As linhas da fatura trazem `dd/mm` SEM ano: duas faturas de anos diferentes podem ter exatamente os mesmos lançamentos (uma anuidade, p.ex.). O vencimento impresso, com ano, é
 * a evidência que as separa. Só quando os DOIS são legíveis e distam onze meses ou mais — aí o mesmo `dd/mm` é outra data. Em distância menor, linhas
 * idênticas não podem ser de faturas diferentes: segue a proteção de sempre contra reapresentação. Nome de arquivo nunca participa.
 */
export const MIN_MESES_FATURAS_DE_ANOS_DIFERENTES = 11

function mesAbsoluto(vencimento: string | null | undefined): number | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(vencimento ?? '')
  if (!m) return null
  const mes = Number(m[2])
  return mes >= 1 && mes <= 12 ? Number(m[3]) * 12 + mes : null
}

/** Vencimentos impressos provam faturas de anos diferentes. Vencimento ausente ou ilegível → `false` (nunca separa por palpite). */
export function saoFaturasDeAnosDiferentes(a: string | null | undefined, b: string | null | undefined): boolean {
  const ma = mesAbsoluto(a)
  const mb = mesAbsoluto(b)
  return ma !== null && mb !== null && Math.abs(ma - mb) >= MIN_MESES_FATURAS_DE_ANOS_DIFERENTES
}

/** Os dois vencimentos são legíveis e de meses diferentes: a reapresentação não é óbvia e precisa ser dita à pessoa. */
export function saoDeOutroMes(a: string | null | undefined, b: string | null | undefined): boolean {
  const ma = mesAbsoluto(a)
  const mb = mesAbsoluto(b)
  return ma !== null && mb !== null && ma !== mb
}

/** `null` quando o documento não tem evidência suficiente para uma impressão (sem vencimento ou sem resumo impresso lido). */
export function impressaoDocumentalSantander(d: DocumentoSantanderParaImpressao): string | null {
  if (!d.vencimentoOriginal || !d.resumoDeclarado) return null
  const cent = (v: number) => Math.round(v * 100)
  const base = {
    vencimento: d.vencimentoOriginal,
    cobertura: d.cobertura ? [d.cobertura.inicioOriginal, d.cobertura.fimOriginal] : null,
    resumo: [cent(d.resumoDeclarado.despesasBrasil), cent(d.resumoDeclarado.despesasExterior), cent(d.resumoDeclarado.pagamentos), cent(d.resumoDeclarado.creditos)],
    produto: d.produtoObservado,
    titular: d.titularObservado
  }
  return createHash('sha256').update(JSON.stringify(base)).digest('hex').slice(0, 32)
}

/** Chave do fato SEM cartão nem titular (atribuições que a revisão humana pode ter alterado). Todo o resto do fato continua na chave. */
export function chaveDoFatoSemCartao(payload: unknown): string {
  const objeto = (payload !== null && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
  return chaveDoFato({ ...objeto, cartaoObservado: null, titularObservado: null })
}

export interface FatosDeDocumentoSantander {
  impressao: string | null
  chavesSemCartao: readonly string[]
  /** Vencimento impresso, quando lido. */
  vencimento?: string | null
}

export type MotivoRetencaoReapresentacao = 'mesmos-lancamentos-sem-prova-documental' | 'mesma-fatura-conteudo-diferente'

export type VeredictoReapresentacao =
  | { tipo: 'sem-relacao' }
  | { tipo: 'equivalente'; conhecido: number }
  | { tipo: 'reter'; motivo: MotivoRetencaoReapresentacao; conhecido: number }

function multiconjuntosIguais(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || a.length !== b.length) return false
  const contagem = new Map<string, number>()
  for (const k of a) contagem.set(k, (contagem.get(k) ?? 0) + 1)
  for (const k of b) {
    const n = contagem.get(k)
    if (!n) return false
    if (n === 1) contagem.delete(k)
    else contagem.set(k, n - 1)
  }
  return contagem.size === 0
}

/**
 * Compara um documento NOVO com os já incorporados por revisão humana. Equivalência só com as duas provas; reapresentação suspeita sem prova
 * completa é retida; sem relação alguma, o fluxo normal segue. Determinístico: equivalência vence retenção, e o primeiro conhecido decide.
 */
export function avaliarReapresentacaoSantander(novo: FatosDeDocumentoSantander, conhecidos: readonly FatosDeDocumentoSantander[]): VeredictoReapresentacao {
  if (novo.chavesSemCartao.length === 0) return { tipo: 'sem-relacao' } // sem lançamentos novos não há o que duplicar
  let retencao: VeredictoReapresentacao = { tipo: 'sem-relacao' }
  conhecidos.forEach((conhecido, indice) => {
    if (saoFaturasDeAnosDiferentes(novo.vencimento, conhecido.vencimento)) return // Outra fatura, de outro ano
    const mesmosLancamentos = multiconjuntosIguais(novo.chavesSemCartao, conhecido.chavesSemCartao)
    const impressao = novo.impressao === null || conhecido.impressao === null ? 'incomparavel' : novo.impressao === conhecido.impressao ? 'igual' : 'diferente'
    if (mesmosLancamentos && impressao === 'igual') {
      if (retencao.tipo !== 'equivalente') retencao = { tipo: 'equivalente', conhecido: indice }
      return
    }
    if (retencao.tipo === 'equivalente' || retencao.tipo === 'reter') return
    if (mesmosLancamentos) retencao = { tipo: 'reter', motivo: 'mesmos-lancamentos-sem-prova-documental', conhecido: indice }
    else if (impressao === 'igual') retencao = { tipo: 'reter', motivo: 'mesma-fatura-conteudo-diferente', conhecido: indice }
  })
  return retencao
}

/** Pareia cada fato novo ao fato conhecido de mesma chave sem cartão, um para um (multiconjunto). Índice novo → posição no conhecido. */
export function parearSemCartao(novas: readonly string[], conhecidas: readonly string[]): Map<number, number> {
  const reserva = new Map<string, number[]>()
  conhecidas.forEach((k, i) => reserva.set(k, [...(reserva.get(k) ?? []), i]))
  const pares = new Map<number, number>()
  novas.forEach((k, i) => {
    const alvo = reserva.get(k)?.shift()
    if (alvo !== undefined) pares.set(i, alvo)
  })
  return pares
}

/**
 * Impressão da FATURA (não do arquivo): vencimento com ano, os quatro totais do resumo impresso e o produto. É o que identifica "a mesma fatura" em duas
 * versões do documento (uma reexportação, ou uma versão mais legível), independente de como cada linha foi lida. `null` sem vencimento ou sem resumo lido.
 * Cobertura e titular ficam de fora de propósito: dependem do layout da página (a tabela "Histórico de Faturas" já enganou a leitura da cobertura).
 */
export function impressaoDaFaturaSantander(d: DocumentoSantanderParaImpressao): string | null {
  if (!d.vencimentoOriginal || !d.resumoDeclarado) return null
  const cent = (v: number) => Math.round(v * 100)
  const r = d.resumoDeclarado
  return createHash('sha256')
    .update(JSON.stringify({ vencimento: d.vencimentoOriginal, resumo: [cent(r.despesasBrasil), cent(r.despesasExterior), cent(r.pagamentos), cent(r.creditos)], produto: d.produtoObservado }))
    .digest('hex')
    .slice(0, 32)
}

export interface LancamentoParaPareamento {
  dataOriginal: string
  valorReais: number
  natureza: string
  parcela: { parcelaAtual: number; totalParcelas: number } | null
}

const parcelaCompativel = (a: LancamentoParaPareamento['parcela'], b: LancamentoParaPareamento['parcela']) =>
  a === null || b === null || (a.parcelaAtual === b.parcelaAtual && a.totalParcelas === b.totalParcelas)

/**
 * MESMA fatura impressa (impressão igual) em duas versões do documento: pareia, UM PARA UM (multiconjunto), cada lançamento novo ao conhecido de mesma data,
 * mesmo valor em centavos, mesma natureza e parcela compatível (igual, ou ausente num dos lados — a versão degradada pode ter perdido a coluna de parcela). A descrição
 * não entra: a versão antiga a lê degradada. Quem não pareia é lançamento novo de verdade. Índice novo → posição no conhecido.
 */
export function parearMesmaFatura(novos: readonly LancamentoParaPareamento[], conhecidos: readonly LancamentoParaPareamento[]): Map<number, number> {
  const usados = new Set<number>()
  const pares = new Map<number, number>()
  const cent = (l: LancamentoParaPareamento) => Math.round(Math.abs(l.valorReais) * 100)
  novos.forEach((n, i) => {
    const alvo = conhecidos.findIndex((c, j) => !usados.has(j) && c.dataOriginal === n.dataOriginal && cent(c) === cent(n) && c.natureza === n.natureza && parcelaCompativel(c.parcela, n.parcela))
    if (alvo >= 0) {
      usados.add(alvo)
      pares.set(i, alvo)
    }
  })
  return pares
}
