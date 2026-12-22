import type { RegistroExtraidoFaturaItau } from '../../domain/registro-extraido.js'
import type { EscopoFaturaExtraido, MotivoEscopoFatura } from '../../domain/escopo-fatura.js'
import type { PaginaTexto } from './pdf-texto.js'

/**
 * Escopo da fatura Itaú (PDF). Evidência auditada
 *
 * - período declarado: `Vencimento` e `Emissão` EXPLÍCITOS (dd/mm/aaaa), além de `Postagem` e "Previsão do próximo
 *   fechamento" (informativos). O intervalo do ciclo (início–fim) NÃO é declarado (só o "período (dd/mm a dd/mm)" das
 *   taxas do PRÓXIMO período, sem ano). A referência da fatura é, portanto, o VENCIMENTO declarado — uma referência do
 *   documento, nunca a competência das compras;
 * - data da compra original: `dd/mm` SEM ano (ano ausente; qualquer ano seria inferência);
 * - data da parcela cobrada: AUSENTE;
 * - identificador: "Cartão dddd.XXXX.XXXX.dddd" no cabeçalho (primeiros e últimos quatro dígitos) — explícito. Os finais
 *   dos portadores por linha NÃO identificam o cartão da fatura.
 *
 * Bloqueia (nunca avalia) quando o documento é ambíguo: mais de uma emissão distinta, mais de um vencimento distinto,
 * mais de um cartão distinto, emissão depois do vencimento. Sem vencimento ou sem cartão → indeterminado. Nome de arquivo,
 * "Número do Documento" do boleto e ordem de importação nunca são usados.
 */
const RE_DATA = '(\\d{2})\\/(\\d{2})\\/(\\d{4})'
const RE_EMISSAO = new RegExp(`^\\s*Emiss[aã]o:\\s*${RE_DATA}\\s*$`, 'i')
const RE_VENCIMENTO = new RegExp(`^\\s*Vencimento:?\\s*${RE_DATA}\\s*$`, 'i')
const RE_FINAL_PORTADOR = /\(\s*final\s*(\d{4})\s*\)/i
const RE_CARTAO = /Cart[aã]o\s+(\d{4})\.[Xx*]{4}\.[Xx*]{4}\.(\d{4})/

function isoValida(d: string, m: string, a: string): string | null {
  const ano = Number(a)
  const mes = Number(m)
  const dia = Number(d)
  const data = new Date(Date.UTC(ano, mes - 1, dia))
  if (data.getUTCFullYear() !== ano || data.getUTCMonth() !== mes - 1 || data.getUTCDate() !== dia) return null
  return `${a}-${m}-${d}`
}

function coletarDatas(linhas: readonly string[], re: RegExp): { validas: Set<string>; invalidas: number } {
  const validas = new Set<string>()
  let invalidas = 0
  for (const l of linhas) {
    const m = re.exec(l)
    if (!m) continue
    const iso = isoValida(m[1]!, m[2]!, m[3]!)
    if (iso === null) invalidas++
    else validas.add(iso)
  }
  return { validas, invalidas }
}

export function extrairEscopoFaturaItau(
  paginas: readonly PaginaTexto[],
  correntes: readonly RegistroExtraidoFaturaItau[],
  secoesNaoExtraidas: readonly ('internacional' | 'produtosServicos')[] = []
): EscopoFaturaExtraido {
  const linhas = paginas.flatMap((p) => p.colunas.flatMap((c) => c.linhas.map((l) => l.texto)))
  const itensQuantidade = correntes.length
  const itensTotalCentavos = correntes.reduce((soma, r) => soma + Math.round(r.valorReais * 100), 0)
  const itensMaterial = correntes.map((r) =>
    [r.portadorObservado ?? '', r.dataBruta, r.estabelecimento, r.linhaComplementar ?? '', String(Math.round(r.valorReais * 100)), r.parcela?.textoOriginal ?? ''].join('|')
  )

  const vazio = (estado: 'indeterminado' | 'bloqueado', motivo: MotivoEscopoFatura, extra: Partial<EscopoFaturaExtraido> = {}): EscopoFaturaExtraido => ({
    instituicao: 'itau',
    estado,
    motivo,
    identidadeEvidencia: 'ausente',
    periodoEvidencia: 'ausente',
    periodoTipo: null,
    periodoReferencia: null,
    periodoParcial: null,
    emissaoDeclarada: null,
    itensQuantidade,
    itensTotalCentavos,
    cartoesBrutos: [],
    portadoresBrutos: [],
    itensMaterial: null,
    secoesNaoExtraidas,
    ...extra
  })

  if (correntes.length === 0) return vazio('bloqueado', 'sem-lancamentos')

  const portadoresBrutos = [...new Set(correntes.map((r) => RE_FINAL_PORTADOR.exec(r.portadorObservado ?? '')?.[1]).filter((f): f is string => f !== undefined))].sort()
  const emissoes = coletarDatas(linhas, RE_EMISSAO)
  if (emissoes.validas.size > 1 || emissoes.invalidas > 0) return vazio('bloqueado', 'emissao-ambigua')
  const vencimentos = coletarDatas(linhas, RE_VENCIMENTO)
  if (vencimentos.validas.size > 1 || vencimentos.invalidas > 0) return vazio('bloqueado', 'vencimento-ambiguo')

  const cartoes = new Set<string>()
  for (const l of linhas) {
    const m = RE_CARTAO.exec(l)
    if (m) cartoes.add(`${m[1]}.${m[2]}`)
  }
  if (cartoes.size > 1) return vazio('bloqueado', 'cartao-ambiguo')

  const emissao = [...emissoes.validas][0] ?? null
  const vencimento = [...vencimentos.validas][0] ?? null
  if (emissao !== null && vencimento !== null && emissao > vencimento) return vazio('bloqueado', 'datas-incoerentes')

  if (cartoes.size === 0) return vazio('indeterminado', 'identidade-ausente', { periodoEvidencia: vencimento === null ? 'ausente' : 'explicita', periodoTipo: vencimento === null ? null : 'vencimento', periodoReferencia: vencimento, emissaoDeclarada: emissao })
  if (vencimento === null) return vazio('indeterminado', 'periodo-ausente', { identidadeEvidencia: 'explicita', cartoesBrutos: [...cartoes], portadoresBrutos, emissaoDeclarada: emissao })

  return {
    instituicao: 'itau',
    estado: 'registrado',
    motivo: null,
    identidadeEvidencia: 'explicita',
    periodoEvidencia: 'explicita',
    periodoTipo: 'vencimento',
    periodoReferencia: vencimento,
    periodoParcial: null,
    emissaoDeclarada: emissao,
    itensQuantidade,
    itensTotalCentavos,
    cartoesBrutos: [...cartoes],
    portadoresBrutos,
    itensMaterial,
    secoesNaoExtraidas
  }
}
