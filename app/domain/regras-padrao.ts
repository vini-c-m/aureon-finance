import { normalizarPalavraChave } from './taxonomia.js'

/**
 * Regras PADRÃO do Aureon — classificação automática básica de uma instalação nova, sem nenhuma referência do usuário.
 *
 * Só entra aqui um rótulo INSTITUCIONAL fixo, observado literalmente num extrato real da origem indicada, cujo significado financeiro
 * não depende de quem é o usuário (imposto/tributo retido ou pago). Nunca um comerciante, nunca uma palavra ambígua, nunca um nome de
 * pessoa. O que for conhecimento PARTICULAR do usuário (condomínio específico, consórcio, mapeamento do emissor C6, categorias do
 * Plano de Contas dele) continua vindo de referência local importada — nunca daqui.
 *
 * Camada de ÚLTIMO recurso: só atua quando NENHUMA regra importada (TabRegras/histórico/complemento) nem mapeamento do emissor casou com o
 * lançamento — uma regra específica do usuário, mesmo em conflito, sempre prevalece sobre esta. Nunca sobrescreve decisão manual nem
 * regra aprendida. Fica rastreada por `regra_padrao_chave`/`regra_padrao_versao` na classificação (proveniência própria, nunca confundida
 * com regra importada).
 *
 * Origem por origem (disciplina de `tipo-economico-automatico.ts`): cada rótulo só vale na origem onde foi observado, e só para SAÍDA
 * (débito) — um crédito com texto parecido ("IOF devolvido") nunca é categorizado aqui.
 */
export const REGRAS_PADRAO_VERSAO = 1

export interface RegraPadrao {
  /** Identificador estável (rastreabilidade); nunca reutilizar para outro significado. */
  chave: string
  /** Prefixo normalizado (trim + minúsculas + espaços colapsados) que o texto observado precisa ter. */
  prefixo: string
  categoria: string
  subcategoria: string
  /** Origens (`item_proposto.tipo`) onde o rótulo foi observado literalmente. */
  origens: readonly string[]
  /** Evidência auditada (para revisão de produto); nunca valor, nome ou conta de usuário. */
  evidencia: string
  /** Fatura de cartão usa a convenção oposta à do extrato: a despesa é POSITIVA. Ausente = débito negativo (extrato). */
  despesaPositiva?: boolean
}

const IMPOSTOS = { categoria: 'Impostos e Tarifas', subcategoria: 'Impostos e Taxas' } as const

export const REGRAS_PADRAO: readonly RegraPadrao[] = [
  { chave: 'santander-iof-adicional', prefixo: 'iof adicional', ...IMPOSTOS, origens: ['lancamento-santander'], evidencia: 'Extrato Santander: "IOF ADICIONAL - AUTOMATICO" (débito).' },
  { chave: 'santander-iof-operacoes-financeiras', prefixo: 'iof imposto operacoes financeiras', ...IMPOSTOS, origens: ['lancamento-santander'], evidencia: 'Extrato Santander: "IOF IMPOSTO OPERACOES FINANCEIRAS" (débito).' },
  { chave: 'santander-pagamento-tributos', prefixo: 'pagamento tributos', ...IMPOSTOS, origens: ['lancamento-santander'], evidencia: 'Extrato Santander: "PAGAMENTO TRIBUTOS INTERNET" (débito).' },
  { chave: 'santander-pagamento-darf', prefixo: 'pagamento darf', ...IMPOSTOS, origens: ['lancamento-santander'], evidencia: 'Extrato Santander: "PAGAMENTO DARF EM ..." (débito); DARF é o documento de arrecadação de tributos federais.' },
  { chave: 'itau-fatura-repasse-iof', prefixo: 'repasse de iof', ...IMPOSTOS, origens: ['lancamento-fatura-itau'], despesaPositiva: true, evidencia: 'Fatura Itaú: "Repasse de IOF (transação internacional)" (encargo da fatura, lançado como despesa).' }
]

export interface RegraPadraoCorrespondente {
  chave: string
  versao: number
  categoria: string
  subcategoria: string
}

/**
 * Regra padrão aplicável ao lançamento, ou `null`. Só débito (`centavos < 0`), só na origem comprovada e só quando o TEXTO COMEÇA pelo rótulo
 * institucional (nunca "contém": um nome de comerciante com a palavra no meio não casa).
 */
export function encontrarRegraPadrao(textoObservado: string, origemTipo: string, centavos: number): RegraPadraoCorrespondente | null {
  if (centavos === 0) return null
  const texto = normalizarPalavraChave(textoObservado)
  const regra = REGRAS_PADRAO.find((r) => r.origens.includes(origemTipo) && texto.startsWith(r.prefixo) && (r.despesaPositiva === true ? centavos > 0 : centavos < 0))
  return regra ? { chave: regra.chave, versao: REGRAS_PADRAO_VERSAO, categoria: regra.categoria, subcategoria: regra.subcategoria } : null
}
