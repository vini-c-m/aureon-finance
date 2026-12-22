/**
 * Decisões APROVADAS por uma pessoa. São regras explícitas do usuário — não inferência. Ficam na configuração local privada e no pacote cifrado; o código só conhece
 * o MECANISMO. Cada regra do pacote carrega a sua natureza em "alertas" (a tabela do pacote não tem colunas para isso e a mudança de esquema não compensa):
 *
 *  - decisao_aprovada       : regra de COMERCIANTE/TEXTO aprovada (casa por trecho/palavra como as demais, mas prevalece sobre histórico, classe e apresentação);
 *  - contraparte_aprovada   : regra de CONTRAPARTE de PIX/TED aprovada (casa por nome exato; ver nomeCasaContraparteAprovada);
 *  - natureza:<Tipo>        : além da categoria, a regra declara a natureza econômica (PagamentoFatura: boleto de fatura de cartão não é despesa nem receita nova; AporteInvestimento: a saída bancária é aporte, não despesa de consumo, e vale para o DESTINO — ver destinosDeAporte;
 *                             TransferenciaInterna: a movimentação é transferência entre contas do próprio usuário — decisão EXPLÍCITA da pessoa, sem categoria, que exige direção E valor exatos e nunca se estende a outro valor ou sentido)
 *  - valor:<centavos>       : a regra só vale para esse valor exato (recebimento recorrente de valor fixo);
 *  - apresentacao_pix_ted   : categoria de APRESENTAÇÃO para PIX/TED sem finalidade conhecida (último recurso). NÃO prova receita, despesa, investimento nem transferência própria;
 *  - apresentacao_boleto    : idem para pagamento de boleto sem decisão específica (não prova a finalidade do boleto).
 */
export const ALERTA_DECISAO_APROVADA = 'decisao_aprovada'
export const ALERTA_APRESENTACAO_PIX_TED = 'apresentacao_pix_ted'
export const ALERTA_APRESENTACAO_BOLETO = 'apresentacao_boleto'
export const PREFIXO_ALERTA_NATUREZA = 'natureza:'
export const PREFIXO_ALERTA_VALOR = 'valor:'

/** Naturezas que uma decisão aprovada pode declarar. Só as que NÃO são despesa/receita de consumo (excluem do fluxo de Entradas/Saídas). */
export const NATUREZAS_APROVAVEIS = ['PagamentoFatura', 'AporteInvestimento', 'TransferenciaInterna'] as const
export type NaturezaAprovavel = (typeof NATUREZAS_APROVAVEIS)[number]

/**
 * Destino reservado de uma decisão aprovada que declara SÓ a natureza (TransferenciaInterna): não é categoria do Plano de Contas, nunca é gravado na classificação (transferência própria não
 * leva categoria) e existe apenas porque a regra do pacote tem um par de destino.
 */
export const ALVO_NATUREZA_SEM_DESTINO = { categoria: 'Natureza declarada', subcategoria: 'Transferência entre contas próprias' } as const

export const alertaNatureza = (n: NaturezaAprovavel) => `${PREFIXO_ALERTA_NATUREZA}${n}`
export const alertaValor = (centavos: number) => `${PREFIXO_ALERTA_VALOR}${Math.abs(Math.trunc(centavos))}`
/** Escopo por emissor (origem da linha): `origem:lancamento-fatura-c6`. Uma regra com um ou mais alertas de origem só vale nessas origens. */
export const PREFIXO_ALERTA_ORIGEM = 'origem:'
export const alertaOrigem = (origemTipo: string) => `${PREFIXO_ALERTA_ORIGEM}${origemTipo}`

export interface PropriedadesDeAlertas {
  natureza: NaturezaAprovavel | null
  valorExatoCentavos: number | null
  /** `null` = vale em qualquer origem. */
  origens: string[] | null
}

/** Lê as propriedades declaradas nos alertas de uma regra do pacote. Alerta desconhecido ou malformado é ignorado (nunca presume). */
export function lerPropriedadesDeAlertas(alertas: readonly string[]): PropriedadesDeAlertas {
  let natureza: NaturezaAprovavel | null = null
  let valor: number | null = null
  const origens: string[] = []
  for (const a of alertas) {
    if (a.startsWith(PREFIXO_ALERTA_ORIGEM)) {
      const o = a.slice(PREFIXO_ALERTA_ORIGEM.length).trim()
      if (o !== '') origens.push(o)
    } else if (a.startsWith(PREFIXO_ALERTA_NATUREZA)) {
      const n = a.slice(PREFIXO_ALERTA_NATUREZA.length)
      if ((NATUREZAS_APROVAVEIS as readonly string[]).includes(n)) natureza = n as NaturezaAprovavel
    } else if (a.startsWith(PREFIXO_ALERTA_VALOR)) {
      const v = Number(a.slice(PREFIXO_ALERTA_VALOR.length))
      if (Number.isInteger(v) && v >= 0) valor = v
    }
  }
  return { natureza, valorExatoCentavos: valor, origens: origens.length > 0 ? origens : null }
}

/** O texto observado é de um pagamento de boleto (rótulo bancário no início). */
export function ehTextoBoleto(textoNormalizado: string): boolean {
  return /^pagamento\s+de\s+boleto(\s|$)/.test(textoNormalizado.trim())
}

/**
 * O texto observado é de um PIX/TED (rótulo no início). Exclui o crédito de conta-salário ("TED CONTA SALARIO ..."), que tem tratamento próprio, e rótulos que apenas
 * começam parecido. `textoNormalizado` já em minúsculas.
 */
export function ehTextoPixTed(textoNormalizado: string): boolean {
  const t = textoNormalizado.trim()
  if (/^ted\s+conta\s+salario/.test(t.normalize('NFD').replace(/[̀-ͯ]/g, ''))) return false
  return /^(pix|ted)(\s|$|-)/.test(t)
}
