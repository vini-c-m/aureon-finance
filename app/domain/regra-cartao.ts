/**
 * Regra de CARTÃO da fatura Santander (decisão explícita do usuário, rastreável e alterável).
 *
 * Separa duas coisas que nunca se misturam:
 *  - IDENTIFICAÇÃO DOCUMENTAL do portador: o que o documento imprime (`titularObservado`/`cartaoObservado` da linha). A regra nunca a altera.
 *  - ATRIBUIÇÃO ECONÔMICA do gasto: de quem é a despesa/aporte para o acompanhamento financeiro. Hoje só existe o titular principal do acompanhamento
 *    ("o usuário"); um cartão cujo portador é outra pessoa pode ter as despesas de consumo atribuídas a ele. Nada disso infere titularidade de posse
 *    (patrimônio, contas) — `titularidade_vinculo` continua sendo a única fonte de titular de ativos.
 *
 * O TRATAMENTO diz como as linhas de COMPRA do cartão entram no acompanhamento:
 *  - `consumo`: despesa de consumo, classificada pela natureza da movimentação como sempre (nenhuma classificação nova é imposta);
 *  - `aporte-cotas-gouveias`: as compras são aporte em Cotas Gouveias (Investimento / Cotas Gouveias, tipo AporteInvestimento), não despesa de consumo.
 *    NÃO cria posição, ativo nem patrimônio: o patrimônio segue vindo só de posições comprovadas por documento.
 *
 * Só a natureza `compra` recebe o tratamento. Pagamento, crédito/estorno, encargo, tarifa e saque preservam a natureza que o documento mostra
 * (não se presume que todo lançamento de um cartão seja uma compra).
 */
export const TRATAMENTOS_CARTAO = ['consumo', 'aporte-cotas-gouveias'] as const
export type TratamentoCartao = (typeof TRATAMENTOS_CARTAO)[number]

/** Hoje só existe um titular econômico: o titular principal do acompanhamento. Enumeração (não texto livre) para nunca guardar nome de pessoa na regra. */
export const ATRIBUICOES_ECONOMICAS = ['titular-principal'] as const
export type AtribuicaoEconomica = (typeof ATRIBUICOES_ECONOMICAS)[number]

export interface RegraCartao {
  /** Quatro últimos dígitos do cartão como a fatura os mostra — a única parte do número que existe no documento. */
  cartao: string
  tratamento: TratamentoCartao
  atribuicaoEconomica: AtribuicaoEconomica
  /** O portador impresso no documento é pessoa diferente do titular principal (informativo; a identificação documental continua no lançamento). */
  portadorDistinto: boolean
  ativa: boolean
  versao: number
}

/**
 * Decisão do usuário sobre UM cartão (quatro últimos dígitos + tratamento econômico). As decisões reais NÃO existem no código distribuído: viajam no pacote
 * protegido da base de conhecimento (`conteudo.despesas.regrasCartao`) e só são registradas depois da verificação criptográfica e da ativação.
 */
export interface DecisaoDeCartao {
  cartao: string
  tratamento: TratamentoCartao
  atribuicaoEconomica: AtribuicaoEconomica
  portadorDistinto: boolean
  observacao: string
}

/** Valida decisões vindas de fora (pacote): descarta tudo que não for exatamente o contrato — nunca completa nem adivinha. */
export function decisoesDeCartaoValidas(entrada: unknown): DecisaoDeCartao[] {
  if (!Array.isArray(entrada)) return []
  const vistos = new Set<string>()
  const saida: DecisaoDeCartao[] = []
  for (const e of entrada as unknown[]) {
    if (e === null || typeof e !== 'object') continue
    const d = e as Record<string, unknown>
    if (typeof d['cartao'] !== 'string' || !/^\d{4}$/.test(d['cartao']) || vistos.has(d['cartao'])) continue
    if (!(TRATAMENTOS_CARTAO as readonly unknown[]).includes(d['tratamento'])) continue
    if (!(ATRIBUICOES_ECONOMICAS as readonly unknown[]).includes(d['atribuicaoEconomica'])) continue
    if (typeof d['portadorDistinto'] !== 'boolean' || typeof d['observacao'] !== 'string') continue
    vistos.add(d['cartao'])
    saida.push({ cartao: d['cartao'], tratamento: d['tratamento'] as TratamentoCartao, atribuicaoEconomica: d['atribuicaoEconomica'] as AtribuicaoEconomica, portadorDistinto: d['portadorDistinto'], observacao: d['observacao'] })
  }
  return saida
}

export const DESTINO_APORTE_COTAS_GOUVEIAS = { categoria: 'Investimento', subcategoria: 'Cotas Gouveias', tipoEconomico: 'AporteInvestimento' } as const

/** Prefixo da proveniência (`regra_padrao_chave`) de uma classificação que veio da regra de cartão; a versão aplicada acompanha. */
export const PREFIXO_PROVENIENCIA_REGRA_CARTAO = 'cartao-santander:'

/** Quatro últimos dígitos do cartão mascarado ("0000 XXXX XXXX 0001" → "0001"); `null` se o texto não termina em quatro dígitos. */
export function chaveDoCartao(cartaoMascarado: string | null | undefined): string | null {
  if (!cartaoMascarado) return null
  const m = /(\d{4})\s*$/.exec(cartaoMascarado.trim())
  return m ? m[1]! : null
}

export function provenienciaDaRegraCartao(cartao: string): string {
  return `${PREFIXO_PROVENIENCIA_REGRA_CARTAO}${cartao}`
}

export interface ClassificacaoPorCartao {
  categoria: string
  subcategoria: string
  tipoEconomico: 'AporteInvestimento'
}

/** O que a regra impõe a uma linha — somente compra de cartão com tratamento de aporte; todo o resto segue a classificação normal. */
export function classificacaoPorRegraDeCartao(regra: Pick<RegraCartao, 'tratamento' | 'ativa'> | undefined, natureza: string): ClassificacaoPorCartao | null {
  if (!regra || !regra.ativa || regra.tratamento !== 'aporte-cotas-gouveias' || natureza !== 'compra') return null
  return { ...DESTINO_APORTE_COTAS_GOUVEIAS }
}

/**
 * Dois cartões têm o MESMO efeito econômico quando ambos têm regra ativa com o mesmo tratamento e a mesma atribuição. Só então a dúvida sobre em qual dos dois
 * a linha foi lançada é imaterial (nenhuma classificação, total ou atribuição muda) e não exige decisão humana. Sem regra de um dos lados, nunca é imaterial.
 */
export function mesmoEfeitoEconomico(a: RegraCartao | undefined, b: RegraCartao | undefined): boolean {
  if (!a || !b || !a.ativa || !b.ativa) return false
  return a.tratamento === b.tratamento && a.atribuicaoEconomica === b.atribuicaoEconomica
}

export function indexarRegras(regras: readonly RegraCartao[]): ReadonlyMap<string, RegraCartao> {
  return new Map(regras.map((r) => [r.cartao, r]))
}
