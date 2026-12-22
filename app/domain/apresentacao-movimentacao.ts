import { determinarMeioObservado, type MeioObservado } from './meio-observado.js'
import type { FluxoFinanceiro } from './fluxo-financeiro.js'

/**
 * Composição de apresentação humana (organização
 * financeira): nunca inventa finalidade, nunca deriva Tipo Econômico ou
 * Categoria — só decide QUAL texto já disponível mostrar. Regra única:
 * quando Tipo Econômico E Categoria estão ausentes, nunca mostra os dois
 * placeholders vazios ("Sem categoria"/"Sem tipo econômico") lado a lado —
 * substitui por direção + meio observado (quando comprovável) ou só
 * direção (quando o meio não é identificável). Quando qualquer um dos
 * dois já existe, a informação mais específica disponível prevalece
 * (comportamento inalterado, decidido no chamador).
 *
 * A direção vem SEMPRE do fluxo financeiro canônico (`determinarFluxoFinanceiro`), NUNCA do sinal cru: fatura de cartão usa a
 * convenção oposta à do extrato (compra é valor positivo) — pelo sinal, uma compra viraria "Entrada não classificada". Quando o contrato
 * não decide o sentido (`ambiguo`, ex.: valor negativo em fatura, que pode ser pagamento, estorno ou ajuste), o texto NÃO declara Entrada
 * nem Saída: diz que a natureza não foi identificada.
 *
 * Nomenclatura aqui é deliberadamente provisória (ainda não aprovada pelo
 * usuário) — mudar o texto exibido nunca exige tocar detecção de meio/
 * direção nem o pipeline, só esta função.
 */
export interface ApresentacaoClassificacaoAusente {
  principal: string
  secundario: string | null
  /**
   * Meio observado (correção pós-demo — agrupamento de "A classificar" por
   * motivo, nunca por suposição financeira nova): mesmo dado já usado para
   * compor `principal`/`secundario`, exposto separado e estruturado para o
   * front-end filtrar sem reimplementar a derivação.
   */
  meio: MeioObservado | null
}

const ROTULO_MEIO: Record<MeioObservado, string> = {
  pix: 'PIX',
  ted: 'TED',
  cartao: 'cartão',
  boleto: 'boleto'
}

const ROTULO_DIRECAO = {
  saida: 'Saída',
  entrada: 'Entrada'
} as const

export function compreenderApresentacaoAusente(fluxo: FluxoFinanceiro, textoObservado: string): ApresentacaoClassificacaoAusente {
  if (fluxo.tipo === 'ambiguo') {
    return fluxo.motivo === 'credito-fatura-sem-contrato'
      ? { principal: 'Crédito na fatura', secundario: 'Natureza não identificada (pagamento, estorno ou ajuste)', meio: null }
      : { principal: 'Movimentação sem sentido definido', secundario: 'Natureza não identificada', meio: null }
  }
  if (fluxo.tipo === 'excluido') {
    // Só ocorre com Tipo Econômico presente (então não há "classificação ausente"); mantido total e sem inventar direção.
    return { principal: 'Fora de Entradas e Saídas', secundario: null, meio: null }
  }
  const direcaoLabel = ROTULO_DIRECAO[fluxo.tipo]
  const meio = determinarMeioObservado(textoObservado)

  if (meio) {
    return { principal: `${direcaoLabel} via ${ROTULO_MEIO[meio]}`, secundario: 'Finalidade não identificada', meio }
  }
  return { principal: `${direcaoLabel} não classificada`, secundario: null, meio: null }
}
