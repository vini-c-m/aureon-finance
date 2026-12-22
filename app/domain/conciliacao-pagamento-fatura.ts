/**
 * Conciliação entre PAGAMENTO de cartão (transação de extrato tipada como `PagamentoFatura`) e a FATURA importada que ele paga.
 *
 * Por que existe: o contrato canônico exclui `PagamentoFatura` do fluxo para não contar duas vezes a mesma saída de caixa
 * (o pagamento e as compras da fatura). Isso só é verdade se a fatura correspondente ESTIVER na base. Sem ela, as compras do
 * pagamento não aparecem em lugar nenhum (saída subnotificada); e um pagamento que não foi tipado como `PagamentoFatura` conta duas
 * vezes quando a fatura existe. Esta camada torna essas duas situações visíveis e deixa a decisão — qual fatura um pagamento paga —
 * com o usuário (qual conta paga qual cartão é decisão do usuário).
 *
 * O que NUNCA faz: gravar vínculo sozinha, criar lançamento, alterar ou apagar evidência, inferir qual cartão uma conta paga a partir
 * do nome. Uma coincidência de valor é só uma CANDIDATA (confiança `media` ou `baixa`, nunca `alta`).: a candidata única
 * `media` vale como vínculo DERIVADO (nada gravado, a escolha humana prevalece) e `provarPagamentosPorFaturaImportada` tipa o
 * pagamento quando o próprio texto comprova que é pagamento de cartão.
 */

import { emissorNomeadoNoLancamento } from './evidencia-pagamento-fatura.js'

export type EmissorFatura = 'c6' | 'itau' | 'santander'

export interface PagamentoParaConciliar {
  /** `entidade_definitiva.id` da transação de extrato. */
  id: number
  /** ISO yyyy-mm-dd */
  data: string
  /** Valor absoluto do pagamento (centavos). */
  centavos: number
  /** `item_proposto.tipo` de origem (ex.: `lancamento-c6`, `lancamento-santander`). */
  origemTipo: string
  /** Texto observado normalizado, só para identificar o emissor. Nunca vai para o renderer. */
  textoNormalizado?: string
}

export interface FaturaParaConciliar {
  documentoId: string
  emissor: EmissorFatura
  lancamentos: number
  /** Soma dos lançamentos positivos (compras e saques lidos). */
  comprasCentavos: number
  /** Soma de todos os lançamentos lidos (créditos negativos abatem). */
  liquidoCentavos: number
  /** ISO, só quando o próprio documento declara. */
  vencimento: string | null
}

export type ConfiancaCandidataPagamento = 'media' | 'baixa'

export interface CandidataPagamentoFatura {
  pagamentoId: number
  faturaDocumentoId: string
  confianca: ConfiancaCandidataPagamento
  criterios: {
    valorConfere: 'compras' | 'liquido' | 'ambos'
    /** `null` quando a fatura não declara vencimento. */
    dataProximaDoVencimento: boolean | null
    /** `true`/`false` quando o rótulo do extrato dá evidência do emissor; `null` quando não dá. */
    emissorCompativel: boolean | null
    alternativasDoPagamento: number
    alternativasDaFatura: number
  }
}

const JANELA_DIAS_VENCIMENTO = 7

/** Emissor sugerido pelo ROTULO institucional do extrato (nunca pelo nome do titular): só onde a evidência real foi auditada. */
export function emissorSugeridoPelaOrigem(origemTipo: string): EmissorFatura | null {
  if (origemTipo === 'lancamento-c6') return 'c6'
  if (origemTipo === 'lancamento-santander') return 'santander'
  return null
}

function diasEntre(a: string, b: string): number | null {
  const pa = Date.parse(`${a}T00:00:00Z`)
  const pb = Date.parse(`${b}T00:00:00Z`)
  if (Number.isNaN(pa) || Number.isNaN(pb)) return null
  return Math.round((pa - pb) / 86_400_000)
}

function qualValorConfere(p: PagamentoParaConciliar, f: FaturaParaConciliar): 'compras' | 'liquido' | 'ambos' | null {
  const compras = f.comprasCentavos > 0 && f.comprasCentavos === p.centavos
  const liquido = f.liquidoCentavos > 0 && f.liquidoCentavos === p.centavos
  if (compras && liquido) return 'ambos'
  if (compras) return 'compras'
  if (liquido) return 'liquido'
  return null
}

/**
 * Candidatas = coincidência EXATA de valor (centavos) entre um pagamento e o total lido de uma fatura. Determinístico e sem efeito.
 * `media` exige par único dos dois lados E uma segunda evidência (emissor compatível pelo rótulo, ou data perto do vencimento
 * declarado); o resto é `baixa`. Emissor INCOMPATÍVEL com o rótulo do extrato nunca passa de `baixa`.
 */
export function calcularCandidatasPagamentoFatura(pagamentos: readonly PagamentoParaConciliar[], faturas: readonly FaturaParaConciliar[]): CandidataPagamentoFatura[] {
  const pares: Array<{ p: PagamentoParaConciliar; f: FaturaParaConciliar; valorConfere: 'compras' | 'liquido' | 'ambos' }> = []
  for (const p of pagamentos) {
    for (const f of faturas) {
      const valorConfere = qualValorConfere(p, f)
      if (valorConfere !== null) pares.push({ p, f, valorConfere })
    }
  }
  const porPagamento = new Map<number, number>()
  const porFatura = new Map<string, number>()
  for (const { p, f } of pares) {
    porPagamento.set(p.id, (porPagamento.get(p.id) ?? 0) + 1)
    porFatura.set(f.documentoId, (porFatura.get(f.documentoId) ?? 0) + 1)
  }
  return pares
    .map(({ p, f, valorConfere }) => {
      const sugerido = emissorDoPagamento(p)
      const emissorCompativel = sugerido === null ? null : sugerido === f.emissor
      const dias = f.vencimento === null ? null : diasEntre(p.data, f.vencimento)
      const dataProximaDoVencimento = dias === null ? null : Math.abs(dias) <= JANELA_DIAS_VENCIMENTO
      const alternativasDoPagamento = porPagamento.get(p.id) as number
      const alternativasDaFatura = porFatura.get(f.documentoId) as number
      const unico = alternativasDoPagamento === 1 && alternativasDaFatura === 1
      const segundaEvidencia = emissorCompativel === true || dataProximaDoVencimento === true
      const confianca: ConfiancaCandidataPagamento = unico && segundaEvidencia && emissorCompativel !== false ? 'media' : 'baixa'
      return {
        pagamentoId: p.id,
        faturaDocumentoId: f.documentoId,
        confianca,
        criterios: { valorConfere, dataProximaDoVencimento, emissorCompativel, alternativasDoPagamento, alternativasDaFatura }
      }
    })
    .sort((a, b) => (a.pagamentoId - b.pagamentoId) || (a.faturaDocumentoId < b.faturaDocumentoId ? -1 : a.faturaDocumentoId > b.faturaDocumentoId ? 1 : 0))
}

/** D4/T4: a fatura pode cobrir o pagamento quando o vencimento fica entre 31 dias depois e 10 dias antes da data do pagamento. */
export const JANELA_COBERTURA_DIAS_ANTES_DO_VENCIMENTO = 31
export const JANELA_COBERTURA_DIAS_DEPOIS_DO_VENCIMENTO = 10

/** `a-conferir`: há fatura aberta do mesmo emissor com outro valor (pode ser pagamento parcial). Não soma como sem detalhe, para nunca contar duas vezes. */
export type CoberturaPagamentoFatura = 'detalhado' | 'sem-detalhamento' | 'a-conferir'

export interface ResultadoCoberturaPagamento {
  cobertura: CoberturaPagamentoFatura
  /** Parte do pagamento sem compras correspondentes: o pagamento inteiro, ou só a diferença quando a fatura vinculada foi lida parcialmente. */
  semDetalheCentavos: number
}

export interface EntradaCoberturaPagamento {
  pagamento: PagamentoParaConciliar
  situacao: SituacaoPagamentoFatura
  candidatas: readonly CandidataPagamentoFatura[]
  /** Fatura escolhida pela pessoa, quando há vínculo. */
  faturaVinculadaId: string | null
}

/**
 * Emissor do cartão pago: quem RECEBE o pagamento, pelo nome no texto do extrato. O banco do extrato só vale quando o texto não nomeia outro emissor
 * um boleto ao Itaú pago pelo Santander é pagamento de cartão Itaú.
 */
export function emissorDoPagamento(p: PagamentoParaConciliar): EmissorFatura | null {
  const texto = p.textoNormalizado
  if (texto) {
    const nomeado = emissorNomeadoNoLancamento(texto)
    if (nomeado !== null) return nomeado
    if (texto.includes('pagamento cartao credito bce')) return 'santander'
  }
  return emissorSugeridoPelaOrigem(p.origemTipo)
}

function faturaNaJanela(p: PagamentoParaConciliar, f: FaturaParaConciliar, mesDaFatura: (f: FaturaParaConciliar) => { ano: number; mes: number } | null): boolean {
  if (f.vencimento !== null) {
    const dias = diasEntre(f.vencimento, p.data) // vencimento − pagamento
    return dias !== null && dias >= -JANELA_COBERTURA_DIAS_DEPOIS_DO_VENCIMENTO && dias <= JANELA_COBERTURA_DIAS_ANTES_DO_VENCIMENTO
  }
  const mes = mesDaFatura(f)
  if (mes === null) return true // período desconhecido: não dá para descartar a fatura, então nunca se soma o pagamento como sem detalhe
  const distancia = mes.ano * 12 + mes.mes - (Number(p.data.slice(0, 4)) * 12 + Number(p.data.slice(5, 7)))
  return distancia === 0 || distancia === 1
}

/**
 * "Cartão sem detalhe" (D4, corrigido). Decide TODOS os pagamentos juntos, porque cada fatura só cobre um pagamento automaticamente
 * 1. vínculo da pessoa: detalhado; se o pago excede o lido na fatura, só a diferença fica sem detalhe. "Fatura não importada" ou vínculo indisponível: sem detalhe;
 * 2. valor exato com fatura do MESMO emissor, na janela, um para um: detalhado;
 * 3. o que sobrar, com fatura ainda livre do mesmo emissor na janela: a conferir (pode ser pagamento parcial; não soma);
 * 4. o restante: sem detalhe. A falta da fatura não é erro: o pagamento identificado é a evidência do gasto.
 * Determinístico e independente da ordem de importação. Nada aqui cria vínculo nem altera evidência.
 */
export function coberturaDosPagamentos(
  entradas: readonly EntradaCoberturaPagamento[],
  faturas: readonly FaturaParaConciliar[],
  mesDaFatura: (f: FaturaParaConciliar) => { ano: number; mes: number } | null
): Map<number, ResultadoCoberturaPagamento> {
  const resultado = new Map<number, ResultadoCoberturaPagamento>()
  const porId = new Map(faturas.map((f) => [f.documentoId, f]))
  const usadas = new Set<string>()
  const ordenadas = [...entradas].sort((a, b) => a.pagamento.data.localeCompare(b.pagamento.data) || a.pagamento.id - b.pagamento.id)

  const vinculadosPorFatura = new Map<string, PagamentoParaConciliar[]>()
  for (const e of ordenadas) {
    if (e.situacao === 'conciliado' && e.faturaVinculadaId !== null) {
      usadas.add(e.faturaVinculadaId)
      vinculadosPorFatura.set(e.faturaVinculadaId, [...(vinculadosPorFatura.get(e.faturaVinculadaId) ?? []), e.pagamento])
      resultado.set(e.pagamento.id, { cobertura: 'detalhado', semDetalheCentavos: 0 })
    } else if (e.situacao === 'fatura-nao-importada' || e.situacao === 'fatura-vinculada-indisponivel') {
      resultado.set(e.pagamento.id, { cobertura: 'sem-detalhamento', semDetalheCentavos: e.pagamento.centavos })
    }
  }
  for (const [faturaId, pagos] of vinculadosPorFatura) {
    const f = porId.get(faturaId)
    if (!f) continue
    const excesso = pagos.reduce((s, p) => s + p.centavos, 0) - Math.max(f.comprasCentavos, f.liquidoCentavos)
    if (excesso > 0) resultado.set(pagos[pagos.length - 1]!.id, { cobertura: 'detalhado', semDetalheCentavos: excesso })
  }

  const distanciaAoVencimento = (p: PagamentoParaConciliar, f: FaturaParaConciliar | undefined) => {
    const d = f?.vencimento ? diasEntre(p.data, f.vencimento) : null
    return d === null ? Number.MAX_SAFE_INTEGER : Math.abs(d)
  }
  for (const e of ordenadas) {
    if (resultado.has(e.pagamento.id)) continue
    const livres = e.candidatas
      .filter((c) => c.criterios.emissorCompativel !== false && !usadas.has(c.faturaDocumentoId))
      .filter((c) => { const f = porId.get(c.faturaDocumentoId); return f !== undefined && faturaNaJanela(e.pagamento, f, mesDaFatura) })
      .sort((a, b) => distanciaAoVencimento(e.pagamento, porId.get(a.faturaDocumentoId)) - distanciaAoVencimento(e.pagamento, porId.get(b.faturaDocumentoId)) || a.faturaDocumentoId.localeCompare(b.faturaDocumentoId))
    if (livres[0]) {
      usadas.add(livres[0].faturaDocumentoId)
      resultado.set(e.pagamento.id, { cobertura: 'detalhado', semDetalheCentavos: 0 })
    }
  }
  for (const e of ordenadas) {
    if (resultado.has(e.pagamento.id)) continue
    const emissor = emissorDoPagamento(e.pagamento)
    const aberta = faturas.some((f) => !usadas.has(f.documentoId) && (emissor === null || f.emissor === emissor) && faturaNaJanela(e.pagamento, f, mesDaFatura))
    resultado.set(e.pagamento.id, aberta ? { cobertura: 'a-conferir', semDetalheCentavos: 0 } : { cobertura: 'sem-detalhamento', semDetalheCentavos: e.pagamento.centavos })
  }
  return resultado
}

export type DecisaoConciliacao = 'vinculada' | 'fatura-nao-importada'

export type SituacaoPagamentoFatura =
  /** Vínculo confirmado pelo usuário a uma fatura que continua disponível. */
  | 'conciliado'
  /** Vínculo confirmado, mas a fatura não está mais vigente/disponível: precisa de nova revisão. */
  | 'fatura-vinculada-indisponivel'
  /** O usuário declarou que a fatura deste pagamento não foi importada: as compras dele não aparecem nas Despesas. */
  | 'fatura-nao-importada'
  /** Exatamente uma candidata de confiança média: vínculo DERIVADO a cada leitura (nada gravado); a escolha da pessoa sempre prevalece. */
  | 'conciliado-automatico'
  /** Mais de uma candidata, ou só candidata de confiança baixa. */
  | 'ambiguo'
  /** Nenhuma fatura importada tem o valor deste pagamento. */
  | 'sem-fatura'

export interface VinculoAtivo {
  decisao: DecisaoConciliacao
  faturaDocumentoId: string | null
}

export function situacaoDoPagamento(
  vinculo: VinculoAtivo | null,
  candidatas: readonly CandidataPagamentoFatura[],
  faturasDisponiveis: ReadonlySet<string>,
  /** Faturas que a pessoa já vinculou a um pagamento: nunca são vinculadas de novo sozinhas. */
  faturasJaVinculadas: ReadonlySet<string> = new Set()
): SituacaoPagamentoFatura {
  if (vinculo !== null) {
    if (vinculo.decisao === 'fatura-nao-importada') return 'fatura-nao-importada'
    return vinculo.faturaDocumentoId !== null && faturasDisponiveis.has(vinculo.faturaDocumentoId) ? 'conciliado' : 'fatura-vinculada-indisponivel'
  }
  if (candidatas.length === 0) return 'sem-fatura'
  const unica = candidatas.length === 1 ? candidatas[0]! : null
  // Data que contradiz o vencimento declarado desfaz o automático, mesmo com o emissor compatível.
  return unica && unica.confianca === 'media' && unica.criterios.dataProximaDoVencimento !== false && !faturasJaVinculadas.has(unica.faturaDocumentoId) ? 'conciliado-automatico' : 'ambiguo'
}

export interface LancamentoSaidaNaoTipado {
  id: number
  data: string
  centavos: number
  origemTipo: string
}

export interface SuspeitaPagamentoNaoTipado {
  lancamentoId: number
  faturaDocumentoId: string
  confianca: ConfiancaCandidataPagamento
  dataProximaDoVencimento: boolean | null
}

/**
 * Saída de extrato SEM Tipo Econômico cujo valor é exatamente o total lido de uma fatura importada: pode ser o pagamento dela, caso em
 * que hoje conta como Saída E as compras da fatura também contam (dupla contagem). É só um alerta: quem decide é o usuário, pela
 * correção de classificação já existente. Nunca é aplicado automaticamente.
 */
export function detectarSuspeitasPagamentoNaoTipado(saidas: readonly LancamentoSaidaNaoTipado[], faturas: readonly FaturaParaConciliar[]): SuspeitaPagamentoNaoTipado[] {
  const candidatas = calcularCandidatasPagamentoFatura(
    saidas.map((s) => ({ id: s.id, data: s.data, centavos: s.centavos, origemTipo: s.origemTipo })),
    faturas
  )
  return candidatas.map((c) => ({ lancamentoId: c.pagamentoId, faturaDocumentoId: c.faturaDocumentoId, confianca: c.confianca, dataProximaDoVencimento: c.criterios.dataProximaDoVencimento }))
}

/** O texto do extrato DIZ que a linha paga fatura/cartão de crédito. "Compra no cartão" e pagamento genérico não entram. */
const TEXTO_DE_PAGAMENTO_DE_FATURA = /\bpag(amento|to)?\b[^|]*\b(fatura|cartao( de)? credito)\b/
/** PIX/TED/transferência ficam fora: nada aqui toca transferências entre titulares ou contas próprias (decisão suspensa). */
const TEXTO_DE_TRANSFERENCIA = /\b(pix|ted|doc|tev|transf\w*)\b/

/**
 * Pagamento de fatura reconhecido pela fatura importada. Valor e data NUNCA bastam: exige TUDO
 * (1) o texto do próprio lançamento é evidência de pagamento de cartão (diz "pagamento de fatura/cartão de crédito", ou nomeia como beneficiário o emissor daquela fatura);
 * (2) não é PIX/TED/transferência; (3) o valor é exatamente o lido em uma ÚNICA fatura, e essa fatura não casa com nenhuma outra saída; (4) a data está a até
 * `JANELA_DIAS_VENCIMENTO` dias do vencimento declarado. `saidas` são TODAS as saídas de extrato (a unicidade conta também as já tipadas); só `elegiveis` podem ser reconhecidas.
 */
export function provarPagamentosPorFaturaImportada(
  saidas: readonly PagamentoParaConciliar[],
  faturas: readonly FaturaParaConciliar[],
  elegiveis: ReadonlySet<number>,
  faturasJaVinculadas: ReadonlySet<string>
): Array<{ pagamentoId: number; faturaDocumentoId: string }> {
  const porId = new Map(saidas.map((s) => [s.id, s]))
  const emissorDaFatura = new Map(faturas.map((f) => [f.documentoId, f.emissor]))
  return calcularCandidatasPagamentoFatura(saidas, faturas)
    .filter((c) => {
      const texto = porId.get(c.pagamentoId)?.textoNormalizado ?? ''
      return (
        elegiveis.has(c.pagamentoId) &&
        !faturasJaVinculadas.has(c.faturaDocumentoId) &&
        c.criterios.alternativasDoPagamento === 1 &&
        c.criterios.alternativasDaFatura === 1 &&
        c.criterios.dataProximaDoVencimento === true &&
        c.criterios.emissorCompativel !== false &&
        !TEXTO_DE_TRANSFERENCIA.test(texto) &&
        (TEXTO_DE_PAGAMENTO_DE_FATURA.test(texto) || emissorNomeadoNoLancamento(texto) === emissorDaFatura.get(c.faturaDocumentoId))
      )
    })
    .map((c) => ({ pagamentoId: c.pagamentoId, faturaDocumentoId: c.faturaDocumentoId }))
}

export type CodigoRecusaConciliacao = 'pagamento-inexistente-ou-nao-tipado' | 'fatura-inexistente' | 'fatura-obrigatoria' | 'fatura-nao-permitida'

/** Valida uma decisão ANTES de persistir. `null` = aceita. A coincidência de valor NÃO é exigida: o humano pode saber que é pagamento parcial. */
export function validarDecisaoConciliacao(entrada: {
  decisao: DecisaoConciliacao
  pagamentoId: number
  faturaDocumentoId: string | null
  pagamentosTipados: ReadonlySet<number>
  faturasDisponiveis: ReadonlySet<string>
}): CodigoRecusaConciliacao | null {
  if (!entrada.pagamentosTipados.has(entrada.pagamentoId)) return 'pagamento-inexistente-ou-nao-tipado'
  if (entrada.decisao === 'vinculada') {
    if (entrada.faturaDocumentoId === null) return 'fatura-obrigatoria'
    return entrada.faturasDisponiveis.has(entrada.faturaDocumentoId) ? null : 'fatura-inexistente'
  }
  return entrada.faturaDocumentoId === null ? null : 'fatura-nao-permitida'
}
