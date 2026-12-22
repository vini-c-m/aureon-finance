/**
 * Intermediários de pagamento e marketplaces. O texto identifica a PLATAFORMA, não a finalidade da compra: o mesmo "MERCADOLIVRE*" pode ser
 * presente, material de obra ou roupa. Por isso uma única decisão — do histórico ou do aprendizado — nunca basta para classificar sozinha.
 *
 * Lista pública e fechada (vocabulário genérico do varejo brasileiro); nunca contém nome de pessoa nem de usuário. Casa só no INÍCIO do texto.
 * Evidência (auditoria out/2026, rótulos do próprio usuário): uma decisão anterior acerta 64,8% em intermediários/obra contra 87,5% nos demais comerciantes.
 */
const PREFIXOS_INTERMEDIARIO = /^(mercado\*|mercadolivre|mercado livre|mercadopago|mp\*|shopee|amazon(?!\s?prime)|amazonmktplc|mlp\*|pag\*|pagseguro|zp\*|ec \*|pdv\*|paypal|picpay|sumup|aliexpress|shein|magalu|americanas|dm \*|zig\*|paygo\*)/

/** O histórico do usuário põe índice de cartão e data de compra antes do nome ("3 15/10 loja"): ignorados na detecção. */
const PREFIXO_DE_LINHA = /^(?:\d\s+)?(?:\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\s+)?/

export function ehIntermediario(texto: string): boolean {
  const t = texto.trim().toLowerCase().replace(/\s+/g, ' ')
  return PREFIXOS_INTERMEDIARIO.test(t.replace(PREFIXO_DE_LINHA, ''))
}
