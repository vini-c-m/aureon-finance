import { PADROES_MEIO_CARTAO } from './tipo-economico-automatico.js'

/**
 * Meio observado (organização financeira): derivação
 * PURA, nunca persistida (mesmo princípio de `obterInstituicao`, F3-C:
 * "derivada, nunca persistida, auditada por formato"). Só os padrões
 * estruturalmente comprovados nos formatos reais atuais
 * (documentos reais de referência (fora do repositório)) — nunca generalização por texto frágil.
 *
 * Auditoria literal: "PIX" sempre aparece como prefixo isolado
 * ("PIX - RECEBIDO"/"PIX - ENVIADO"/"PIX RECEBIDO DE ..."/"PIX ENVIADO
 * PARA ..."/"PIX RECUSADO"/"PIX ESTORNADO"); "TED" aparece como palavra
 * isolada ("RECEBIMENTO DE TED"); "cartão" só nos dois rótulos
 * institucionais fixos já usados para `PagamentoFatura`; "boleto" (correção
 * pós-demo, auditoria Santander real) sempre como "PAGAMENTO DE BOLETO..."
 * — meio de pagamento comprovado mesmo quando a finalidade/beneficiário não
 * é suficiente para Categoria. Nenhuma evidência de "DOC"/"SAQUE"/
 * "DEPÓSITO" foi encontrada nos exemplares reais atuais — DELIBERADAMENTE
 * não implementados agora (generalizariam sem prova). Nunca infere
 * finalidade — só o meio observável.
 */
export type MeioObservado = 'pix' | 'ted' | 'cartao' | 'boleto'

export function determinarMeioObservado(textoObservado: string): MeioObservado | null {
  const texto = textoObservado.trim().toLowerCase()

  if (/^pix\b/.test(texto)) return 'pix'
  if (/\bted\b/.test(texto)) return 'ted'
  if (PADROES_MEIO_CARTAO.some((padrao) => texto.includes(padrao))) return 'cartao'
  if (texto.includes('boleto')) return 'boleto'
  return null
}
