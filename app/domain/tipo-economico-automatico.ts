import type { TipoEconomico } from './classificacao.js'

/**
 * Tipo Econômico automático (pós-cobertura + PIX entre
 * contas próprias + "PagamentoFatura/Estorno específicos
 * da origem"): padrões com evidência estrutural forte e comprovada nos
 * exemplares reais atuais (documentos reais de referência (fora do repositório)) — nunca inferência textual
 * livre, nunca por sinal/direção de valor sozinho, e agora nunca aplicados
 * fora da ORIGEM onde a evidência foi de fato auditada.
 *
 * PIX genérico (enviado/recebido) continua DELIBERADAMENTE excluído:
 * rótulo genérico não comprova a finalidade sozinho. `TransferenciaInterna`
 * NÃO nasce deste módulo: não existe cadastro de identidade. Ela vem da PROVA
 * DOCUMENTAL de transferência entre contas do mesmo titular (nome do titular
 * da Capa BTG + perna única do mesmo valor no outro extrato —
 * `prova-transferencia-propria.ts`), consultada pelo motor de classificação.
 *
 * Auditoria origem-por-origem (corpus real, mar/2026 +
 * ): cada padrão só é aplicado na(s) origem(ns) onde o rótulo
 * institucional foi literalmente observado — nunca por semelhança textual
 * cross-origem, mesmo que a mesma palavra pudesse teoricamente aparecer em
 * outro extrato com um significado diferente (ou nenhum):
 * - `lancamento-c6` (C6 Extrato): "PGTO FAT CARTAO C6" — rótulo institucional fixo do emissor, nunca nome de comerciante.
 *   "DEBITO DE CARTAO" NÃO é pagamento de fatura (auditoria forense Pacote 3, F06): no extrato real o Título "DEBITO DE CARTAO" acompanha
 *   a Descrição de um ESTABELECIMENTO (compra no débito, ex.: assinatura de streaming, comércio com cidade). Tratá-lo como PagamentoFatura
 *   tirava compras reais das Saídas e as mostrava como "pagamento de fatura". Fica indeterminado: só o usuário (ou regra de categoria) decide.
 * - `lancamento-c6`/`lancamento-fatura-c6` (C6 Extrato e C6 Fatura):
 *   "ESTORNO" — evidenciado como item de reversão dentro da própria fatura
 *   C6 (golden real, `classificacao-automatica-real.test.ts`) e como rótulo
 *   de extrato.
 * - `lancamento-santander`: "PAGAMENTO CARTAO CREDITO" — rótulo
 *   institucional fixo observado LITERALMENTE no extrato Santander real
 *   (mar/2026: "PAGAMENTO CARTAO CREDITO BCE"). Só a NATUREZA (pagamento de
 *   cartão, excluído do fluxo de despesas) é automatizada aqui — nunca um
 *   vínculo com uma fatura importada específica: nenhum pareamento por
 *   valor, data ou descrição é feito em lugar nenhum. O sufixo variável
 *   ("BCE") não entra no padrão — só o prefixo institucional fixo.
 * - Nenhuma outra origem (`lancamento-banco-a`, `lancamento-fatura-itau`)
 *   tem evidência própria hoje: continuam SEMPRE indeterminadas para estes
 *   dois Tipos Econômicos, mesmo que o texto observado contenha as mesmas
 *   palavras — ausência de evidência específica da origem nunca é tratada
 *   como prova.
 * `PagamentoFatura` nunca deve ser futuramente somado como despesa nova —
 * é a mesma saída de caixa já representada pelos lançamentos individuais
 * da fatura, quando ela existir (conciliação plena fica para incremento
 * futuro; sem ela, `PagamentoFatura` de uma origem sem fatura importada
 * simplesmente não tem nada para conciliar — nunca é inventado um vínculo).
 */

/**
 * Exportado para reuso por `meio-observado.ts` (apresentação, não classificação financeira): o MEIO "cartão" vale tanto para pagamento de fatura
 * quanto para compra no débito ("debito de cartao"); ali o ícone não afeta nenhum total. NÃO é a lista de padrões de `PagamentoFatura`.
 */
export const PADROES_MEIO_CARTAO = ['debito de cartao', 'pgto fat cartao', 'pagamento cartao credito'] as const

export const PADROES_PAGAMENTO_FATURA_POR_ORIGEM: Readonly<Record<string, readonly string[]>> = {
  'lancamento-c6': ['pgto fat cartao'],
  'lancamento-santander': ['pagamento cartao credito']
}

/**
 * AUR-GEN-02 (auditoria independente de generalização): o rótulo do pagamento da fatura no extrato C6 pode mudar de grafia ("PGTO FAT CARTAO C6" →
 * "PAGAMENTO DE FATURA", "PAGTO FATURA", "PAG FAT"...). Só o RÓTULO ("pagamento/pgto/pagto/pag" + "de"? + "fatura/fat") NÃO basta: "fatura" também é a conta de
 * telefone, energia etc. A natureza só é reconhecida quando o favorecido do lançamento é o cartão/emissor C6 (Título e Descrição — a Descrição entra no
 * texto, em `extrairTextoClassificacao`, sempre que o Título é esse rótulo alternativo) e é uma saída. Sem isso, continua indeterminado (o pareamento documental e a decisão da pessoa seguem valendo).
 */
const ROTULO_PAGAMENTO_FATURA = /^(pgto|pagto|pagamento|pag)\.?\s+(de\s+)?(fat|fatura)\b/

function normalizarRotulo(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

/**
 * Título do extrato C6 com rótulo ALTERNATIVO de pagamento de fatura (não o institucional "PGTO FAT CARTAO", cujo texto fica inalterado): a Descrição é o
 * favorecido (ex.: "C6 BANK" ou "TELEFONIA ...") e é ela que diz se a fatura paga é a do cartão — mesmo quando o Título já menciona o cartão.
 */
export function rotuloAlternativoPagamentoFaturaC6(titulo: string): boolean {
  const t = normalizarRotulo(titulo)
  return ROTULO_PAGAMENTO_FATURA.test(t) && !PADROES_PAGAMENTO_FATURA_POR_ORIGEM['lancamento-c6']!.some((padrao) => t.includes(padrao))
}

/**
 * Correção complementar autorizada (06/12/2026), mesmo desenho do C6: no extrato Santander o débito automático da fatura pode vir como "DEBITO AUT. FATURA"
 * (complemento "CARTAO SANTANDER"). O rótulo sozinho não basta ("fatura" também é conta de consumo): o favorecido tem de ser o CARTÃO SANTANDER (as duas
 * palavras — mais estrito que o C6, para que um rótulo de outro emissor, como "PGTO FAT CARTAO C6", nunca valha no Santander) e ser uma saída. O rótulo histórico
 * ("pagamento cartao credito") segue pelo padrão institucional acima. O texto do Santander já é descrição + complemento.
 */
const ROTULO_PAGAMENTO_FATURA_SANTANDER = /^(?:(?:debito|deb)\.?\s*aut(?:o|omatico)?|pagamento|pgto|pagto|pag)\.?\s+(?:de\s+)?(?:fat|fatura)\b/

/**
 * Revalidação independente (06/12/2026): NOMEAR o cartão não basta. "PAGAMENTO DE FATURA" + "TELEFONIA PAGA COM CARTAO DE DEBITO", "SEGURO PROTECAO CARTAO C6",
 * "DEBITO AUT. FATURA" + "SEGURO DO CARTAO SANTANDER" são despesas que só MENCIONAM o cartão. O que distingue o pagamento da fatura é a NATUREZA da operação: o
 * favorecido (o que vem depois do rótulo — Descrição no C6, complemento no Santander) É a fatura do cartão do emissor e nada mais. Por isso, depois do rótulo,
 * todo o texto tem de ser só a identificação do cartão/emissor (vocabulário fechado, positivo — nunca uma lista de exceções), com o mínimo exigido presente.
 * Qualquer outra palavra (o serviço, o seguro, a operadora, o comércio) mostra que o favorecido é outro: fica indeterminado e segue como saída até a pessoa
 * decidir ou o pareamento documental com a fatura provar a natureza.
 */
interface RegraPagamentoFaturaPorRotulo {
  rotulo: RegExp
  /** Únicas palavras admitidas depois do rótulo: a identificação do cartão/emissor. */
  identificacaoDoEmissor: ReadonlySet<string>
  /** Cada grupo precisa de ao menos uma palavra presente (C6: cartão ou emissor; Santander: cartão E emissor). */
  exige: ReadonlyArray<readonly string[]>
}

/** Origens em que a grafia alternativa do pagamento de fatura é reconhecida: rótulo + favorecido que é só o cartão/emissor. */
const PAGAMENTO_FATURA_POR_ROTULO: Readonly<Record<string, RegraPagamentoFaturaPorRotulo>> = {
  'lancamento-c6': {
    rotulo: ROTULO_PAGAMENTO_FATURA,
    identificacaoDoEmissor: new Set(['c6', 'bank', 'banco', 'sa', 'cartao', 'credito', 'de', 'do', 'da']),
    exige: [['cartao', 'c6']]
  },
  'lancamento-santander': {
    rotulo: ROTULO_PAGAMENTO_FATURA_SANTANDER,
    identificacaoDoEmissor: new Set(['santander', 'banco', 'sa', 'cartao', 'credito', 'de', 'do', 'da']),
    exige: [['cartao'], ['santander']]
  }
}

function ehPagamentoFaturaPorRotulo(texto: string, origemTipo: string): boolean {
  const regra = PAGAMENTO_FATURA_POR_ROTULO[origemTipo]
  if (regra === undefined) return false
  const t = normalizarRotulo(texto)
  const rotulo = regra.rotulo.exec(t)
  if (rotulo === null) return false
  // "S.A." → "sa"; demais sinais separam palavras
  const favorecido = t.slice(rotulo[0].length).replace(/\./g, '').split(/[^a-z0-9]+/).filter((p) => p !== '')
  return (
    favorecido.length > 0 &&
    favorecido.every((p) => regra.identificacaoDoEmissor.has(p)) &&
    regra.exige.every((grupo) => grupo.some((p) => favorecido.includes(p)))
  )
}

/**
 * Tesouro Direto no extrato Santander (auditoria forense Pacote 3, F03): "CREDITO TESOURO DIRETO" é o crédito bruto vindo do Tesouro Direto — MOVIMENTAÇÃO
 * PATRIMONIAL (desmobilização de investimento), nunca receita integral: mistura principal resgatado e rendimento, e o extrato não separa um do outro. Por isso
 * o Aureon NÃO decide quanto é rendimento: tipa o crédito como `ResgateInvestimento` (fora de Entradas/Saídas/Resultado, em "Outras movimentações").
 *
 * "DEBITO IR TESOURO DIRETO" (o IR retido nesse crédito) NÃO é resgate: é um imposto pago, uma saída. A categoria vem da regra explícita do usuário
 * (TabRegras "debito ir tesouro direto" → Despesas Financeiras/Impostos). Sem dupla contagem: o crédito bruto fica fora das Entradas e o IR entra uma vez nas Saídas.
 */
export const PADROES_RESGATE_TESOURO_POR_ORIGEM: Readonly<Record<string, readonly string[]>> = {
  'lancamento-santander': ['credito tesouro direto']
}

/**
 * Aplicação automática do BB: o rótulo institucional "BB Rende Fácil" do extrato BB real é o movimento de varredura do saldo para o fundo de aplicação automática
 * do próprio banco — a SAÍDA é a aplicação e a ENTRADA é o resgate para a conta. Não é gasto nem receita: é movimentação patrimonial ("Outras movimentações"), como o
 * Tesouro Direto. O rendimento do fundo não aparece como linha própria desse rótulo. O sentido vem do contrato canônico (nunca do texto); sem sentido, indeterminado.
 */
export const PADROES_APLICACAO_AUTOMATICA_POR_ORIGEM: Readonly<Record<string, readonly string[]>> = {
  'lancamento-banco-a': ['bb rende fácil', 'bb rende facil']
}

const PADRAO_ESTORNO = 'estorno'
const ORIGENS_COM_ESTORNO_COMPROVADO: readonly string[] = ['lancamento-c6', 'lancamento-fatura-c6']

export type ResultadoTipoEconomicoAutomatico = { tipo: 'determinado'; tipoEconomico: TipoEconomico } | { tipo: 'indeterminado' }

export function determinarTipoEconomicoAutomatico(
  textoObservado: string,
  /** Origem do lançamento (`item_proposto.tipo`) — os padrões de PagamentoFatura/Estorno só se aplicam à(s) origem(ns) onde a evidência real foi auditada; `undefined` preserva o comportamento anterior a est (nenhum dos dois padrões, só PIX próprio) para chamadores que ainda não migraram. */
  origemTipo?: string,
  /** Sentido canônico do lançamento (`determinarFluxoFinanceiro` sem tipo); só a aplicação automática depende dele. */
  sentido?: 'entrada' | 'saida' | null
): ResultadoTipoEconomicoAutomatico {
  // A transferência entre contas do mesmo titular NÃO é decidida aqui: não há cadastro de identidade. Ela só existe por PROVA DOCUMENTAL (nome do titular
  // da Capa BTG + perna única do mesmo valor), calculada na importação — ver `prova-transferencia-propria.ts` e `reconhecer-transferencias-proprias.ts`.
  const texto = textoObservado.trim().toLowerCase()

  if (origemTipo !== undefined && ORIGENS_COM_ESTORNO_COMPROVADO.includes(origemTipo) && texto.includes(PADRAO_ESTORNO)) {
    return { tipo: 'determinado', tipoEconomico: 'Estorno' }
  }
  const padroesAplicacao = origemTipo !== undefined ? (PADROES_APLICACAO_AUTOMATICA_POR_ORIGEM[origemTipo] ?? []) : []
  if (padroesAplicacao.some((padrao) => texto.startsWith(padrao)) && (sentido === 'entrada' || sentido === 'saida')) {
    return { tipo: 'determinado', tipoEconomico: sentido === 'saida' ? 'AporteInvestimento' : 'ResgateInvestimento' }
  }
  const padroesTesouro = origemTipo !== undefined ? (PADROES_RESGATE_TESOURO_POR_ORIGEM[origemTipo] ?? []) : []
  if (padroesTesouro.some((padrao) => texto.startsWith(padrao))) {
    return { tipo: 'determinado', tipoEconomico: 'ResgateInvestimento' }
  }
  const padroesDaOrigem = origemTipo !== undefined ? (PADROES_PAGAMENTO_FATURA_POR_ORIGEM[origemTipo] ?? []) : []
  if (padroesDaOrigem.some((padrao) => texto.includes(padrao))) {
    return { tipo: 'determinado', tipoEconomico: 'PagamentoFatura' }
  }
  // AUR-GEN-02 (C6) e complemento Santander: grafia alternativa do rótulo, só com cartão/emissor nomeado e nunca num crédito
  if (origemTipo !== undefined && sentido !== 'entrada' && ehPagamentoFaturaPorRotulo(textoObservado, origemTipo)) {
    return { tipo: 'determinado', tipoEconomico: 'PagamentoFatura' }
  }
  return { tipo: 'indeterminado' }
}
