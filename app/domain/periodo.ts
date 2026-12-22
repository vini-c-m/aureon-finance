/**
 * Período mensal (V1 UX premium — fundação). Derivado SEMPRE de uma data
 * ISO já resolvida por evidência do próprio documento (nunca do nome do
 * arquivo, nunca de `confirmado_em`/data de importação). Ausência de
 * evidência suficiente é `null` — nunca aproximado.
 *
 * Cada chamador decide, por formato, QUAL data alimenta esta função
 * (Banco A: data da movimentação; C6 Extrato: dataPrincipal; C6 Fatura:
 * dataCompra; Santander: data do lançamento). Itaú Fatura (data sem ano),
 * BTG Posição (sem nenhuma data) e BTG Receita (dataLiquidacao é uma
 * liquidação agendada/futura da aba "Valores em Trânsito", nunca um evento
 * observado no mês) nunca chamam esta função — ficam `null` na origem, por
 * falta de evidência COMPATÍVEL com período mensal, não por limitação desta
 * função.
 */
export interface Periodo {
  ano: number
  mes: number
}

const PADRAO_DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/

export function determinarPeriodo(dataIso: string): Periodo | null {
  const match = PADRAO_DATA_ISO.exec(dataIso)
  if (!match) return null
  const [, ano, mes] = match
  return { ano: Number(ano), mes: Number(mes) }
}

/**
 * O mês de uma fatura de cartão é o do VENCIMENTO impresso no documento (dd/mm/aaaa). Data inexistente no calendário
 * texto fora do formato ou ausência devolvem `null` — nunca aproximado (a competência declarada pelo usuário sempre prevalece sobre este valor).
 */
export function periodoPorVencimentoDocumento(vencimento: string | null | undefined): Periodo | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(vencimento ?? '')
  if (!m) return null
  const dia = Number(m[1])
  const mes = Number(m[2])
  const ano = Number(m[3])
  const data = new Date(Date.UTC(ano, mes - 1, dia))
  if (data.getUTCFullYear() !== ano || data.getUTCMonth() !== mes - 1 || data.getUTCDate() !== dia) return null
  return { ano, mes }
}

/** Mês anterior (Fase 2 — Financeiro mensal), trocando de ano corretamente em janeiro → dezembro do ano anterior. */
export function mesAnterior(periodo: Periodo): Periodo {
  return periodo.mes === 1 ? { ano: periodo.ano - 1, mes: 12 } : { ano: periodo.ano, mes: periodo.mes - 1 }
}

/** Mês seguinte (Fase 2 — seletor mensal), trocando de ano corretamente em dezembro → janeiro do ano seguinte. */
export function mesSeguinte(periodo: Periodo): Periodo {
  return periodo.mes === 12 ? { ano: periodo.ano + 1, mes: 1 } : { ano: periodo.ano, mes: periodo.mes + 1 }
}

export function periodosIguais(a: Periodo, b: Periodo): boolean {
  return a.ano === b.ano && a.mes === b.mes
}

/**
 * Resolve `Periodo` de uma Proposta (estágio 2) por `item_proposto.tipo`
 * (Fase 1 "mês como contexto"
 * §4/§5). `Periodo` é o CONTEXTO DE CONSULTA — cada tipo resolve sua
 * participação usando a evidência temporal apropriada a ele, nunca um
 * `ano_mes` genérico. Mapeamento (com o conceito da Seção 5 do documento
 * canônico que cada campo representa):
 *
 * - `lancamento-banco-a`/`lancamento-santander`/`lancamento-c6` → `data`/
 *   `dataPrincipal` (DATA DA TRANSAÇÃO).
 * - `lancamento-fatura-c6`/`lancamento-fatura-itau` → `data` (DATA DA
 *   TRANSAÇÃO — data da compra de cada lançamento). O parser hoje NÃO
 *   extrai "competência da fatura" (período+vencimento do documento
 *   inteiro) como campo próprio — usar essa data de compra como
 *   competência da fatura seria inventar uma equivalência que a evidência
 *   não prova; por isso o resolvedor usa explicitamente data da transação
 *   aqui, nunca um campo de competência que não existe. Itaú Fatura em
 *   `dd/mm` sem ano cai em `determinarPeriodo` normalmente e retorna
 *   `null` (nenhum tratamento especial necessário).
 * - `posicao-xp` → `dataPosicao` (DATA-BASE PATRIMONIAL — única fonte do
 *   corpus que prova essa data por posição).
 * - `posicao-btg`/`posicao-ativos` → **sempre `null`**. Nenhuma das duas
 *   fontes prova data de posição no conteúdo do documento hoje (BTG:
 *   nenhuma data por posição extraída; Ativos: nenhuma data no payload).
 *   "Período do relatório" (BTG sheet Capa) é evidência real observada no
 *   documento mas NÃO é capturada pelo parser atual — não inventar aqui;
 *   fica registrado como limitação para fase futura.
 * - `posicao-btg-fundos` (Fase 3) → `dataReferencia` (DATA-BASE
 *   PATRIMONIAL — coluna "Data Referência" da aba "Fundos", segunda fonte
 *   real do corpus a provar essa data por posição, depois de XP).
 * - `posicao-btg-renda-fixa` (Fase 3) → **sempre `null`**. `dataEmissao`/
 *   `dataVencimento` são datas do INSTRUMENTO (quando foi emitido/quando
 *   vence), nunca uma data de observação da posição — usá-las aqui seria
 *   inventar uma equivalência que a evidência não prova, mesmo princípio já
 *   aplicado à fatura de cartão (data da transação ≠ competência).
 * - `receita-btg` → **sempre `null`**, mesmo quando `dataLiquidacao`
 *   existe: é liquidação agendada/futura (aba "Valores em Trânsito"),
 *   nunca um evento observado no mês (mesma regra já documentada acima
 *   desde a fundação de `Periodo`).
 * - `operacao-finalizada` (Resultado Realizado)
 *   → `data` (DATA DA PRÓPRIA OPERAÇÃO — evidência temporal real por
 *   linha, diferente de BTG/Ativos; nunca precisa de competência
 *   declarada).
 *
 * Nunca usa `confirmado_em`/data de importação como substituto — ausência
 * de evidência compatível retorna `null`, nunca aproximado.
 */
export function resolverPeriodoEntidade(itemPropostoTipo: string, payload: Record<string, unknown>): Periodo | null {
  switch (itemPropostoTipo) {
    case 'lancamento-banco-a':
    case 'lancamento-santander':
    case 'lancamento-manual':
    case 'lancamento-fatura-c6':
    case 'lancamento-fatura-itau':
      return determinarPeriodo(String(payload['data'] ?? ''))
    case 'lancamento-fatura-santander':
      // A linha só prova dd/mm. Vencimento/cobertura do documento são
      // evidências separadas e ainda não há regra aprovada para escolhê-las.
      return null
    case 'lancamento-c6':
      return determinarPeriodo(String(payload['dataPrincipal'] ?? ''))
    case 'posicao-xp':
      return determinarPeriodo(String(payload['dataPosicao'] ?? ''))
    case 'posicao-btg-fundos':
      return determinarPeriodo(String(payload['dataReferencia'] ?? ''))
    case 'posicao-btg':
    case 'posicao-btg-renda-fixa':
      // Data-base = último dia do mês fechado declarado na Capa do documento (`dataReferencia`); sem ela (documento anterior à F16, ou período não mensal) → null.
      return determinarPeriodo(String(payload['dataReferencia'] ?? ''))
    case 'operacao-finalizada':
      return determinarPeriodo(String(payload['data'] ?? ''))
    case 'posicao-ativos':
    case 'receita-btg':
      return null
    default:
      return null
  }
}
