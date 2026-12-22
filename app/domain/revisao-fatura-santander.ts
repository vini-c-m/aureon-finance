import type { LeituraImagemSantanderLinha, ParcelaInfoSantanderFatura, SubtotalDoCartaoSantander } from './registro-extraido.js'
import type { NaturezaLancamentoSantanderFatura } from '../ingestion/santander-fatura/estrutura.js'
import { classificarNaturezaSantander, somarLancamentosSantander } from '../ingestion/santander-fatura/extrair.js'
import { valorPropostoSantander } from './lancamento-proposto-fatura-santander.js'

/**
 * Revisão humana de fatura Santander retida — regras puras, sem banco.
 *
 * O registro extraído é imutável; a decisão humana é uma CAMADA por cima dele. A "linha final" é o registro com a decisão aplicada. Só a linha final
 * alimenta a conferência com o resumo impresso e, depois da incorporação explícita, os itens propostos. Nada aqui promove sozinho: a soma fechar
 * nunca incorpora uma linha — toda linha que exige decisão precisa tê-la, e só então a conferência é consultada.
 */

export interface LinhaBaseSantander {
  registroId: number
  ordem: number
  pagina: number
  coluna: 'esquerda' | 'direita'
  natureza: NaturezaLancamentoSantanderFatura
  secaoOriginal: 'compras' | 'creditos' | 'parcelamentos' | 'despesas'
  titularObservado: string | null
  cartaoObservado: string | null
  produtoObservado: string | null
  /** Sugestão por ordem de leitura; `undefined` quando o documento foi processado sem ela (não elegível a revisão). */
  cartaoPorOrdemDeLeitura?: string | null
  titularPorOrdemDeLeitura?: string | null
  dataOriginal: string
  descricaoOriginal: string
  parcela: ParcelaInfoSantanderFatura | null
  valorReais: number
  valorDolares: number | null
  internacional: boolean
  leituraImagem?: LeituraImagemSantanderLinha
  /** Conferência do VALOR TOTAL do cartão em que a linha foi lida (ausente em documento processado antes desta evidência). */
  subtotalDoCartao?: SubtotalDoCartaoSantander
}

/** `null` em cada campo = manter o valor da linha extraída. */
export interface CamposDecisaoSantander {
  dataOriginal: string | null
  descricao: string | null
  valorReais: number | null
  cartao: string | null
}

export interface DecisaoSantander {
  tipo: 'confirmada' | 'rejeitada'
  campos: CamposDecisaoSantander | null
  versao: number
}

export interface ResumoDeclaradoSantander {
  despesasBrasil: number
  despesasExterior: number
  pagamentos: number
  creditos: number
}

export interface LinhaFinalSantander {
  registroId: number
  natureza: NaturezaLancamentoSantanderFatura
  secaoOriginal: LinhaBaseSantander['secaoOriginal']
  titularObservado: string | null
  cartaoObservado: string | null
  produtoObservado: string | null
  dataOriginal: string
  descricao: string
  parcela: ParcelaInfoSantanderFatura | null
  valorReais: number
  valorDolares: number | null
  internacional: boolean
}

const RE_DATA = /^(\d{2})\/(\d{2})$/

export function dataCurtaValida(data: string): boolean {
  const m = RE_DATA.exec(data)
  return m !== null && Number(m[1]) >= 1 && Number(m[1]) <= 31 && Number(m[2]) >= 1 && Number(m[2]) <= 12
}

export function valorMonetarioValido(valor: number): boolean {
  return Number.isFinite(valor) && Math.round(valor * 100) !== 0 && Math.abs(valor * 100 - Math.round(valor * 100)) < 1e-6 && Math.abs(valor) < 10_000_000
}

/** Linha cuja leitura NÃO está provada pelas três fontes (camada + duas leituras de imagem): corrigida, incerta ou só-imagem. */
export function exigeDecisaoDeValor(linha: LinhaBaseSantander): boolean {
  const situacao = linha.leituraImagem?.situacao
  if (situacao === undefined) return linha.subtotalDoCartao !== undefined && linha.subtotalDoCartao !== 'conferido' && linha.natureza !== 'pagamento' && linha.natureza !== 'credito-nao-classificado'
  return situacao === 'corrigida' || situacao === 'incerta' || situacao === 'somente-imagem'
}

/** O cartão atribuído na extração (estado por coluna) difere do cartão em ordem de leitura. */
export function exigeDecisaoDeCartao(linha: LinhaBaseSantander): boolean {
  return linha.cartaoPorOrdemDeLeitura !== undefined && linha.cartaoPorOrdemDeLeitura !== linha.cartaoObservado
}

/**
 * Incorporação INDIVIDUAL por confiança (D1/T3 + política geral): num documento cujo total não fecha com o resumo impresso, entra por si só a linha cujo VALOR é
 * comprovado individualmente — (a) a leitura por imagem a CONFIRMOU (camada e as duas leituras coincidem), ou (b) sem leitura por imagem, o "VALOR TOTAL" impresso do
 * cartão em que ela foi lida fechou com a soma das linhas. Valor corrigido/incerto/só-imagem (informação individual conflitante) e linha sem nenhuma prova de valor
 * esperam decisão humana. O CARTÃO nunca bloqueia: a dúvida de cartão vira aviso informativo (`cartaoNaoConferido`) e vale a ordem de leitura.
 */
export function linhaComLeituraProvada(linha: Pick<LinhaBaseSantander, 'leituraImagem' | 'subtotalDoCartao'>): boolean {
  const situacao = linha.leituraImagem?.situacao
  if (situacao !== undefined) return situacao === 'confirmada'
  return linha.subtotalDoCartao === 'conferido'
}

/** Diferença INFORMATIVA entre o total de despesas impresso e a soma lida, em centavos (positiva = o lido ficou abaixo). `null` sem resumo lido. */
export function diferencaDespesasFatura(
  resumo: ResumoDeclaradoSantander | null,
  linhas: readonly Pick<LinhaFinalSantander, 'valorReais' | 'natureza'>[]
): number | null {
  if (resumo === null) return null
  return Math.round((resumo.despesasBrasil + resumo.despesasExterior) * 100) - somarLancamentosSantander(linhas).despesas
}

export function aguardaDecisao(linha: LinhaBaseSantander, decisao: DecisaoSantander | null): boolean {
  if (decisao) return false
  return exigeDecisaoDeValor(linha) || exigeDecisaoDeCartao(linha)
}

/** Cartões que o documento mostra (cabeçalhos): as únicas opções válidas numa decisão. */
export function cartoesDoDocumento(linhas: readonly LinhaBaseSantander[]): string[] {
  const cartoes = new Set<string>()
  for (const l of linhas) {
    if (l.cartaoObservado) cartoes.add(l.cartaoObservado)
    if (l.cartaoPorOrdemDeLeitura) cartoes.add(l.cartaoPorOrdemDeLeitura)
  }
  return [...cartoes].sort()
}

function titularDoCartao(linhas: readonly LinhaBaseSantander[], cartao: string): string | null {
  for (const l of linhas) {
    if (l.cartaoPorOrdemDeLeitura === cartao && l.titularPorOrdemDeLeitura) return l.titularPorOrdemDeLeitura
  }
  for (const l of linhas) {
    if (l.cartaoObservado === cartao && l.titularObservado) return l.titularObservado
  }
  return null
}

export type ErroDecisaoSantander = 'data-invalida' | 'valor-invalido' | 'descricao-invalida' | 'cartao-invalido' | 'campos-ausentes' | 'campos-inesperados'

/** Valida os campos de uma decisão `confirmada` contra a linha e os cartões do documento. Devolve o código do erro ou `null`. */
export function validarCamposDecisao(campos: CamposDecisaoSantander | null, cartoes: readonly string[]): ErroDecisaoSantander | null {
  if (campos === null) return 'campos-ausentes'
  if (campos.dataOriginal !== null && !dataCurtaValida(campos.dataOriginal)) return 'data-invalida'
  if (campos.valorReais !== null && !valorMonetarioValido(campos.valorReais)) return 'valor-invalido'
  if (campos.descricao !== null && (campos.descricao.trim().length < 2 || campos.descricao.length > 240)) return 'descricao-invalida'
  if (campos.cartao !== null && !cartoes.includes(campos.cartao)) return 'cartao-invalido'
  return null
}

/**
 * A linha com a decisão aplicada. `null` quando rejeitada (a linha não existe na fatura). Sem decisão, vale a linha extraída — mas o chamador só
 * incorpora quando nenhuma linha aguarda decisão.
 */
export function linhaFinal(linha: LinhaBaseSantander, decisao: DecisaoSantander | null, todas: readonly LinhaBaseSantander[]): LinhaFinalSantander | null {
  if (decisao?.tipo === 'rejeitada') return null
  const campos = decisao?.campos ?? null
  const valorReais = campos?.valorReais ?? linha.valorReais
  const descricao = campos?.descricao ?? linha.descricaoOriginal
  const dataOriginal = campos?.dataOriginal ?? linha.dataOriginal
  // Cartão: a decisão manda; sem decisão vale o cartão extraído (quando há divergência, a linha ainda aguarda decisão e nunca chega à incorporação).
  const cartaoFinal = campos?.cartao ?? linha.cartaoObservado
  const titularFinal = cartaoFinal === linha.cartaoObservado
    ? linha.titularObservado
    : cartaoFinal === linha.cartaoPorOrdemDeLeitura
      ? (linha.titularPorOrdemDeLeitura ?? linha.titularObservado)
      : (cartaoFinal ? (titularDoCartao(todas, cartaoFinal) ?? linha.titularObservado) : linha.titularObservado)
  const recalcula = campos !== null && (campos.valorReais !== null || campos.descricao !== null)
  return {
    registroId: linha.registroId,
    natureza: recalcula ? classificarNaturezaSantander(descricao, linha.secaoOriginal, valorReais) : linha.natureza,
    secaoOriginal: linha.secaoOriginal,
    titularObservado: titularFinal,
    cartaoObservado: cartaoFinal,
    produtoObservado: linha.produtoObservado,
    dataOriginal,
    descricao,
    parcela: linha.parcela,
    valorReais,
    valorDolares: linha.valorDolares,
    internacional: linha.internacional
  }
}

/** A linha final está completa o bastante para virar fato (data e valor válidos). */
export function linhaFinalCompleta(l: LinhaFinalSantander): boolean {
  return dataCurtaValida(l.dataOriginal) && valorMonetarioValido(l.valorReais) && l.descricao.trim().length >= 2
}

export interface ConferenciaCategoria {
  declaradoCentavos: number
  lidoCentavos: number
}

export interface ConferenciaSantander {
  despesas: ConferenciaCategoria
  pagamentos: ConferenciaCategoria
  creditos: ConferenciaCategoria
  exata: boolean
}

/** Recalcula a conferência a partir das linhas FINAIS (decisões aplicadas) contra o resumo impresso. */
export function conferirComResumo(finais: readonly LinhaFinalSantander[], resumo: ResumoDeclaradoSantander): ConferenciaSantander {
  const somas = somarLancamentosSantander(finais)
  const despesas = { declaradoCentavos: Math.round((resumo.despesasBrasil + resumo.despesasExterior) * 100), lidoCentavos: somas.despesas }
  const pagamentos = { declaradoCentavos: Math.round(resumo.pagamentos * 100), lidoCentavos: somas.pagamentos }
  const creditos = { declaradoCentavos: Math.round(resumo.creditos * 100), lidoCentavos: somas.creditos }
  const iguais = (c: ConferenciaCategoria) => c.declaradoCentavos === c.lidoCentavos
  return { despesas, pagamentos, creditos, exata: iguais(despesas) && iguais(pagamentos) && iguais(creditos) }
}

/** O crédito também vira proposta (valor negativo, como no Itaú e no C6); só o pagamento fica fora. */
export type NaturezaPropostaSantander = 'compra' | 'saque' | 'encargo' | 'tarifa' | 'credito-nao-classificado'
/** Lista única (proposta e entidade definitiva validam por ela): uma natureza nova nunca entra num lado sem o outro. */
export const NATUREZAS_PROPOSTA_SANTANDER: readonly NaturezaPropostaSantander[] = ['compra', 'saque', 'encargo', 'tarifa', 'credito-nao-classificado']

export function ehNaturezaProposta(natureza: NaturezaLancamentoSantanderFatura): natureza is NaturezaPropostaSantander {
  return natureza !== 'pagamento'
}

export interface EstadoRevisaoSantander {
  pendentes: number
  conferencia: ConferenciaSantander
  /** Pendência zero E todas as linhas finais completas. A conferência com o resumo impresso é só informativa: nunca bloqueia. */
  podeIncorporar: boolean
  /** `'reconciliacao-nao-comprovada'` permanece no tipo por compatibilidade do contrato, mas deixou de ser produzido. */
  motivoNaoPode: 'linhas-aguardam-decisao' | 'linha-incompleta' | 'reconciliacao-nao-comprovada' | null
}

export function avaliarRevisao(
  linhas: readonly LinhaBaseSantander[],
  decisoes: ReadonlyMap<number, DecisaoSantander>,
  resumo: ResumoDeclaradoSantander
): EstadoRevisaoSantander {
  const pendentes = linhas.filter((l) => aguardaDecisao(l, decisoes.get(l.registroId) ?? null)).length
  const finais = linhas.map((l) => linhaFinal(l, decisoes.get(l.registroId) ?? null, linhas)).filter((l): l is LinhaFinalSantander => l !== null)
  const conferencia = conferirComResumo(finais, resumo)
  let motivoNaoPode: EstadoRevisaoSantander['motivoNaoPode'] = null
  if (pendentes > 0) motivoNaoPode = 'linhas-aguardam-decisao'
  else if (!finais.every(linhaFinalCompleta)) motivoNaoPode = 'linha-incompleta'
  return { pendentes, conferencia, podeIncorporar: motivoNaoPode === null, motivoNaoPode }
}

/** Payload do item proposto de uma linha final (mesmo contrato de `lancamento-fatura-santander`). */
export function payloadPropostaDaLinhaFinal(l: LinhaFinalSantander & { natureza: NaturezaPropostaSantander }) {
  return {
    natureza: l.natureza,
    titularObservado: l.titularObservado,
    cartaoObservado: l.cartaoObservado,
    produtoObservado: l.produtoObservado,
    dataOriginal: l.dataOriginal,
    descricao: l.descricao,
    parcela: l.parcela,
    valorReais: valorPropostoSantander(l.natureza, l.valorReais),
    valorDolares: l.valorDolares,
    internacional: l.internacional
  }
}

export interface AlteracaoDeFechamento {
  registroId: number
  /** Valor lido pela imagem (com o sinal da linha extraída) que, junto com as demais alterações, fecha a conferência. */
  valorReais: number
}

export type PropostaDeFechamento =
  | { tipo: 'ja-fecha' }
  | { tipo: 'unica'; alteracoes: AlteracaoDeFechamento[] }
  | { tipo: 'ambigua'; combinacoes: number }
  | { tipo: 'nenhuma' }
  | { tipo: 'indisponivel' }

const MAX_LINHAS_VARIAVEIS = 60

function valorDaLeitura(valor: string | null | undefined): number | null {
  if (!valor) return null
  const n = Number(valor.replace(/\./g, '').replace(',', '.'))
  return valorMonetarioValido(n) ? Math.abs(n) : null
}

/**
 * Prova de fechamento (SÓ INFORMATIVA — nada é decidido nem incorporado): entre as leituras que a própria fatura oferece para as linhas não confirmadas (camada de texto e as duas
 * leituras de imagem), procura a combinação que faz as despesas lidas igualarem EXATAMENTE o resumo impresso. Só uma combinação única vira proposta; várias, nenhuma ou espaço
 * grande demais não propõem nada. A pessoa continua tendo que confirmar cada linha: a soma fechar nunca incorpora uma linha.
 */
export function propostaDeFechamentoPorImagem(linhas: readonly LinhaBaseSantander[], resumo: ResumoDeclaradoSantander): PropostaDeFechamento {
  const finaisCom = (valores: ReadonlyMap<number, number>) =>
    linhas
      .map((l) => {
        const v = valores.get(l.registroId)
        const d: DecisaoSantander | null = v === undefined ? null : { tipo: 'confirmada', campos: { dataOriginal: null, descricao: null, valorReais: v, cartao: null }, versao: 0 }
        return linhaFinal(l, d, linhas)
      })
      .filter((l): l is LinhaFinalSantander => l !== null)
  const atual = conferirComResumo(finaisCom(new Map()), resumo).despesas
  if (atual.declaradoCentavos === atual.lidoCentavos) return { tipo: 'ja-fecha' }

  const variaveis: Array<{ registroId: number; opcoes: number[] }> = []
  for (const l of linhas) {
    const li = l.leituraImagem
    if (!li || li.situacao === 'confirmada') continue
    const sinal = l.valorReais < 0 ? -1 : 1
    const opcoes = new Set<number>([l.valorReais])
    for (const fonte of [li.camada, li.ocrColuna, li.ocrLinha]) {
      const v = valorDaLeitura(fonte?.valor)
      if (v !== null) opcoes.add(sinal * v)
    }
    if (opcoes.size > 1) variaveis.push({ registroId: l.registroId, opcoes: [...opcoes] })
  }
  // O efeito de cada opção na soma de despesas é aditivo e independente das demais: programação dinâmica sobre as somas alcançáveis (contagem de combinações por soma), sem enumerar o produto.
  const base = conferirComResumo(finaisCom(new Map()), resumo).despesas
  const alvo = base.declaradoCentavos - base.lidoCentavos
  const efeitos = variaveis.map((v) =>
    v.opcoes.map((o) => conferirComResumo(finaisCom(new Map([[v.registroId, o]])), resumo).despesas.lidoCentavos - base.lidoCentavos)
  )
  if (variaveis.length > MAX_LINHAS_VARIAVEIS) return { tipo: 'indisponivel' }
  // camadas[i] = somas alcançáveis usando só as variáveis 0.. (e quantas combinações dão cada soma)
  const camadas: Array<Map<number, number>> = [new Map([[0, 1]])]
  for (const ef of efeitos) {
    const ant = camadas[camadas.length - 1]!
    const prox = new Map<number, number>()
    for (const [soma, n] of ant) for (const e of ef) prox.set(soma + e, Math.min(1e9, (prox.get(soma + e) ?? 0) + n))
    camadas.push(prox)
  }
  const combinacoes = camadas[camadas.length - 1]!.get(alvo) ?? 0
  if (combinacoes === 0) return { tipo: 'nenhuma' }
  if (combinacoes > 1) return { tipo: 'ambigua', combinacoes }
  // combinação única: reconstrução de trás para frente
  const escolhas: number[] = new Array(variaveis.length).fill(0)
  let soma = alvo
  for (let i = variaveis.length - 1; i >= 0; i--) {
    const k = efeitos[i]!.findIndex((e) => (camadas[i]!.get(soma - e) ?? 0) > 0)
    escolhas[i] = k
    soma -= efeitos[i]![k]!
  }
  const original = new Map(linhas.map((l) => [l.registroId, l.valorReais]))
  const alteracoes = variaveis.flatMap((v, i) => (v.opcoes[escolhas[i]!] !== original.get(v.registroId) ? [{ registroId: v.registroId, valorReais: v.opcoes[escolhas[i]!]! }] : []))
  return { tipo: 'unica', alteracoes }
}
