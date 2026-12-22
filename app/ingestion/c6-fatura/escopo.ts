import type { RegistroExtraidoFaturaC6 } from '../../domain/registro-extraido.js'
import type { EscopoFaturaExtraido } from '../../domain/escopo-fatura.js'

/**
 * Escopo da fatura C6 (planilha). Evidência auditada
 *
 * - período declarado: AUSENTE por inteiro. A única pista é o nome da aba ("<dia> de <mês>", SEM ano). Vira `periodoParcial` (informativo).
 *   Decisão aprovada (H7, ajustada pela D4): a aba é o vencimento e o ano sai das datas das compras e do número da parcela (`vencimentoDerivadoC6`, só se for único e consistente)
 *   sem ano único o documento fica `indeterminado` com `periodo-sem-ano`. Em qualquer caso o documento continua `indeterminado` (identidade parcial);
 * - data da compra original: explícita por linha (com ano) — não é competência da cobrança;
 * - data da parcela cobrada: AUSENTE;
 * - identificador de cartão: "Final do Cartão" (4 dígitos) por linha — evidência PARCIAL: não identifica uma fatura
 *   nem uma conta (não há número de conta). `cartoesBrutos` guarda os finais só em memória; a identidade do documento
 *   permanece nula.
 *
 * Por isso NENHUMA fatura C6 é avaliada quanto à vigência: sem período comprovado, dois documentos nunca são "da mesma
 * fatura" e nenhuma compra é deduplicada por descrição, data, valor ou k/n. Nome de arquivo nunca é usado.
 */
const MESES: Record<string, string> = {
  janeiro: '01', fevereiro: '02', marco: '03', 'março': '03', abril: '04', maio: '05', junho: '06',
  julho: '07', agosto: '08', setembro: '09', outubro: '10', novembro: '11', dezembro: '12'
}

const RE_ABA = /^\s*(\d{1,2})\s+de\s+([A-Za-zçÇãÃ]+)\s*$/

/** `MM-DD` quando o nome da aba declara dia e mês (sem ano); `null` caso contrário. */
export function periodoParcialDaAbaC6(nomeAba: string): string | null {
  const m = RE_ABA.exec(nomeAba)
  if (!m) return null
  const mes = MESES[m[2]!.toLowerCase()]
  const dia = Number(m[1])
  if (mes === undefined || !Number.isInteger(dia) || dia < 1 || dia > 31) return null
  return `${mes}-${String(dia).padStart(2, '0')}`
}

/** Maior distância aceita entre a última compra da fatura e o vencimento (ciclo de fechamento + prazo de pagamento). */
const JANELA_MAX_DIAS_COMPRA_ATE_VENCIMENTO = 45
const DIA_MS = 86_400_000

const emDias = (iso: string) => {
  const [a, m, d] = iso.split('-').map(Number)
  return Date.UTC(a!, m! - 1, d!) / DIA_MS
}

export interface ParcelaDebitoC6 {
  dataCompra: string
  parcelaAtual: number
}

/** Folga, em meses, entre compra + (parcela - 1) e o vencimento. Absorve fechamento e prazo de pagamento, e é bem menor que os 12 meses de um ano errado. */
const FOLGA_PARCELA_MESES = { min: -1, max: 3 }
const indiceMes = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1
const parcelaCompativel = (p: ParcelaDebitoC6, vencimento: string): boolean => {
  const folga = indiceMes(vencimento) - (indiceMes(p.dataCompra) + p.parcelaAtual - 1)
  return folga >= FOLGA_PARCELA_MESES.min && folga <= FOLGA_PARCELA_MESES.max
}
const dataNaJanela = (data: string, vencimento: string): boolean => {
  const folga = emDias(vencimento) - emDias(data)
  return folga >= 0 && folga <= JANELA_MAX_DIAS_COMPRA_ATE_VENCIMENTO
}

/**
 * Decisão de produto aprovada: o dia/mês do nome da aba é o VENCIMENTO da fatura, e o ano sai da consistência com as compras. O ano é aceito somente se
 * exatamente UM ano candidato deixa o vencimento depois da última compra, a no máximo 45 dias dela, e compatível com cada parcela de débito.
 * Com compra recente, a data decide: uma parcela cuja própria data está na janela do vencimento traz a data da cobrança e não contradiz o ano.
 * Fatura só com parcelas antigas (`soParcelasAntigas`) não tem compra recente: a janela de 45 dias não se aplica e a parcela decide o ano.
 * Créditos nunca entram na validação. Nenhum candidato ou mais de um: `null` (competência permanece indeterminada). Nunca olha valor, descrição nem nome de arquivo.
 */
export function vencimentoDerivadoC6(periodoParcial: string | null, datasCompra: readonly string[], parcelasDebito: readonly ParcelaDebitoC6[] = [], soParcelasAntigas = false): string | null {
  if (periodoParcial === null || datasCompra.length === 0 || datasCompra.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d))) return null
  const ultima = datasCompra.reduce((a, b) => (b > a ? b : a))
  const primeiroAno = Number(datasCompra.reduce((a, b) => (b < a ? b : a)).slice(0, 4))
  const maiorParcela = parcelasDebito.reduce((m, p) => Math.max(m, p.parcelaAtual), 1)
  const ultimoAno = Number(ultima.slice(0, 4)) + Math.ceil((maiorParcela - 1) / 12)
  const validos: string[] = []
  for (let ano = primeiroAno; ano <= ultimoAno + 1; ano++) {
    const candidato = `${ano}-${periodoParcial}`
    const [, m, d] = candidato.split('-').map(Number)
    const real = new Date(Date.UTC(ano, m! - 1, d!))
    if (real.getUTCMonth() !== m! - 1 || real.getUTCDate() !== d!) continue // 29/02 em ano não bissexto etc.
    const folga = emDias(candidato) - emDias(ultima)
    const dentroDaJanela = folga >= 0 && (soParcelasAntigas || folga <= JANELA_MAX_DIAS_COMPRA_ATE_VENCIMENTO)
    if (dentroDaJanela && parcelasDebito.every((p) => parcelaCompativel(p, candidato) || (!soParcelasAntigas && dataNaJanela(p.dataCompra, candidato)))) validos.push(candidato)
  }
  return validos.length === 1 ? validos[0]! : null
}

export function extrairEscopoFaturaC6(registros: readonly RegistroExtraidoFaturaC6[], nomeAba: string): EscopoFaturaExtraido {
  const base = {
    instituicao: 'c6' as const,
    periodoTipo: null,
    periodoReferencia: null,
    emissaoDeclarada: null,
    itensMaterial: null,
    portadoresBrutos: [] as string[],
    secoesNaoExtraidas: [] as ('internacional' | 'produtosServicos')[]
  }
  const itensQuantidade = registros.length
  const itensTotalCentavos = registros.reduce((soma, r) => soma + Math.round(r.valorReais * 100), 0)
  const periodoParcial = periodoParcialDaAbaC6(nomeAba)
  if (registros.length === 0) {
    return { ...base, estado: 'bloqueado', motivo: 'sem-lancamentos', identidadeEvidencia: 'ausente', periodoEvidencia: 'ausente', periodoParcial, itensQuantidade, itensTotalCentavos, cartoesBrutos: [] }
  }
  const finais = [...new Set(registros.map((r) => r.finalCartao))]
  if (finais.some((f) => !/^\d{4}$/.test(f))) {
    return { ...base, estado: 'bloqueado', motivo: 'cartao-ilegivel', identidadeEvidencia: 'ausente', periodoEvidencia: periodoParcial === null ? 'ausente' : 'parcial', periodoParcial, itensQuantidade, itensTotalCentavos, cartoesBrutos: [] }
  }
  const debitos = registros.filter((r) => r.valorReais >= 0)
  const parcelasDebito = debitos.flatMap((r) => (r.parcela.tipo === 'parcelada' ? [{ dataCompra: r.dataCompra, parcelaAtual: r.parcela.parcelaAtual }] : []))
  const soParcelasAntigas = debitos.length > 0 && parcelasDebito.length === debitos.length && parcelasDebito.every((p) => p.parcelaAtual > 1)
  const vencimento = vencimentoDerivadoC6(periodoParcial, (soParcelasAntigas ? debitos : registros).map((r) => r.dataCompra), parcelasDebito, soParcelasAntigas)
  return {
    ...base,
    // Com o vencimento derivado a competência é conhecida, mas a identidade do cartão segue parcial: o documento nunca é agrupado nem deduplicado.
    estado: 'indeterminado',
    motivo: periodoParcial === null ? 'periodo-ausente' : vencimento === null ? 'periodo-sem-ano' : 'identidade-insuficiente',
    identidadeEvidencia: 'parcial',
    periodoEvidencia: periodoParcial === null ? 'ausente' : 'parcial',
    periodoTipo: vencimento === null ? null : ('vencimento' as const),
    periodoReferencia: vencimento,
    periodoParcial,
    itensQuantidade,
    itensTotalCentavos,
    cartoesBrutos: finais.sort()
  }
}
