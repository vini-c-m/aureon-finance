/**
 * Prova documental de que uma Saída de extrato é o PAGAMENTO de uma fatura de cartão (auditoria forense Pacote 3, F02).
 *
 * Problema: pagar a fatura Itaú (ou C6) por BOLETO aparece no extrato como "PAGAMENTO DE BOLETO … ITAU UNIBANCO" / "BANCO C6 S.A.", sem o rótulo
 * "pagamento de cartão". Não tipado como `PagamentoFatura`, o pagamento contava como Saída E as compras da própria fatura também (dupla contagem).
 *
 * Por que NÃO tipar só pelo texto: o beneficiário é o banco emissor, não a finalidade — um boleto ao mesmo banco pode ser outro produto. E por que NÃO
 * vincular só por valor/data: coincidência não é prova ("Idempotência"). Aqui o pagamento só é provado quando TRÊS coisas convergem, vindas de
 * dois documentos independentes, e a convergência é ÚNICA:
 *   1. o texto do lançamento nomeia o emissor como beneficiário (ITAU UNIBANCO / BANCO C6 S.A.);
 *   2. o próprio EMISSOR registra, no seu documento, um pagamento recebido com o MESMO valor — (a) o item "Pagamento efetuado em dd/mm/aaaa" do resumo da
 *      fatura Itaú seguinte, ou (b) a linha "Pag Fatura Boleto" da fatura C6 — e, quando o documento traz data, a MESMA data; ou (Itaú) o total impresso
 *      da fatura, com a data do pagamento a no máximo 7 dias do vencimento declarado;
 *   3. exatamente um lançamento casa com exatamente uma evidência. Qualquer ambiguidade → nada é tipado: o usuário decide (conciliação existente).
 * Nada aqui vincula a uma fatura específica nem altera classificação humana; só produz a lista de lançamentos provados.
 */

export type EmissorEvidencia = 'itau' | 'c6'

export interface LancamentoSaidaParaProva {
  id: number
  /** ISO yyyy-mm-dd */
  data: string
  /** Valor absoluto em centavos. */
  centavos: number
  /** Texto observado normalizado (minúsculas, sem acento, espaços colapsados) — título+descrição+complemento. */
  textoNormalizado: string
}

export type CriterioProvaPagamento = 'pagamento-declarado-pela-fatura-seguinte' | 'total-impresso-na-janela-do-vencimento' | 'pagamento-declarado-na-fatura-c6'

export interface EvidenciaPagamentoEmissor {
  /** Identidade estável da evidência (documento + posição), só para unicidade. */
  chave: string
  emissor: EmissorEvidencia
  criterio: CriterioProvaPagamento
  centavos: number
  /** ISO: data EXATA exigida (pagamento declarado) — `null` quando o critério usa janela. */
  dataExata: string | null
  /** ISO do vencimento declarado — usado só no critério de janela. */
  vencimento: string | null
}

export interface PagamentoProvado {
  lancamentoId: number
  emissor: EmissorEvidencia
  criterio: CriterioProvaPagamento
  evidenciaChave: string
}

export const JANELA_DIAS_VENCIMENTO_PROVA = 7

/** Beneficiário do lançamento = emissor? Só o NOME do emissor no texto observado; nunca o titular. */
export function emissorNomeadoNoLancamento(textoNormalizado: string): EmissorEvidencia | null {
  if (textoNormalizado.includes('itau unibanco')) return 'itau'
  if (/(^|\s)banco c6 s\.?a/.test(textoNormalizado)) return 'c6'
  return null
}

function diasEntre(a: string, b: string): number | null {
  const pa = Date.parse(`${a}T00:00:00Z`)
  const pb = Date.parse(`${b}T00:00:00Z`)
  if (Number.isNaN(pa) || Number.isNaN(pb)) return null
  return Math.round((pa - pb) / 86_400_000)
}

function casa(l: LancamentoSaidaParaProva, e: EvidenciaPagamentoEmissor): boolean {
  if (emissorNomeadoNoLancamento(l.textoNormalizado) !== e.emissor) return false
  if (l.centavos !== e.centavos) return false
  if (e.dataExata !== null) return l.data === e.dataExata
  if (e.vencimento === null) return false
  const dias = diasEntre(l.data, e.vencimento)
  return dias !== null && Math.abs(dias) <= JANELA_DIAS_VENCIMENTO_PROVA
}

/**
 * Casamento 1↔1. Um lançamento que casa com mais de uma evidência DISTINTA, ou uma evidência que casa com mais de um lançamento, é ambíguo e nunca é
 * provado (nenhuma das partes). Evidências distintas que descrevem o MESMO pagamento (ex.: o item "pagamento efetuado" da fatura seguinte E o total da
 * própria fatura) não são ambiguidade: se apontam para o mesmo lançamento, valem como corroboração.
 */
export function provarPagamentosDeFatura(lancamentos: readonly LancamentoSaidaParaProva[], evidencias: readonly EvidenciaPagamentoEmissor[]): PagamentoProvado[] {
  const paresPorLancamento = new Map<number, EvidenciaPagamentoEmissor[]>()
  const lancamentosPorEvidencia = new Map<string, number[]>()
  for (const e of evidencias) {
    for (const l of lancamentos) {
      if (!casa(l, e)) continue
      paresPorLancamento.set(l.id, [...(paresPorLancamento.get(l.id) ?? []), e])
      lancamentosPorEvidencia.set(e.chave, [...(lancamentosPorEvidencia.get(e.chave) ?? []), l.id])
    }
  }
  const provados: PagamentoProvado[] = []
  for (const [lancamentoId, es] of paresPorLancamento) {
    // toda evidência que casa com este lançamento deve casar SÓ com ele
    if (es.some((e) => (lancamentosPorEvidencia.get(e.chave) ?? []).length !== 1)) continue
    // mais de uma evidência de EMISSORES diferentes nunca se mistura; do mesmo emissor com valores iguais, a mais forte (declarada) prevalece
    const emissores = new Set(es.map((e) => e.emissor))
    if (emissores.size !== 1) continue
    const preferida = es.find((e) => e.dataExata !== null) ?? es[0]!
    provados.push({ lancamentoId, emissor: preferida.emissor, criterio: preferida.criterio, evidenciaChave: preferida.chave })
  }
  return provados.sort((a, b) => a.lancamentoId - b.lancamentoId)
}
