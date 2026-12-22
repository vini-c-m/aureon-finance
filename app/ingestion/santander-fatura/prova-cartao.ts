import type {
  BlocoDeCartaoSantander,
  RegistroExtraidoFaturaSantander,
  SubtotalDoCartaoSantander
} from '../../domain/registro-extraido.js'
import type { ProvenienciaSantanderFatura } from './estrutura.js'
import { chaveDoCartao, mesmoEfeitoEconomico, type RegraCartao } from '../../domain/regra-cartao.js'

/**
 * Prova da atribuição de cartão pela ORDEM DE LEITURA, a partir do "VALOR TOTAL" que o banco imprime ao fim do bloco de cada cartão (parcelamentos +
 * despesas; "Pagamento e Demais Créditos" fica fora). O subtotal é uma conferência INDEPENDENTE da estrutura: se a soma das linhas lidas entre o
 * cabeçalho do cartão e o subtotal, em ordem de leitura, é exatamente o subtotal impresso, nenhuma linha foi perdida nem pertence a outro cartão.
 *
 * - Camada de texto sozinha: a soma tem de ser IGUAL ao subtotal (cada linha tem uma única leitura).
 * - Com a leitura por imagem: linhas incertas/corrigidas oferecem leituras alternativas (camada e as duas leituras de imagem). O bloco só é provado se
 *   existir UMA ÚNICA combinação dessas leituras que some o subtotal, com poucas linhas alternativas e poucas combinações — um espaço grande de
 *   combinações poderia fechar a soma por coincidência, e então não vale como prova.
 * - Subtotal ausente, ilegível (dígito perdido) ou que nenhuma combinação fecha: sem prova. O cartão por coluna continua sendo o extraído e a
 *   ordem de leitura vira só sugestão para a pessoa decidir.
 */

/** Máximo de linhas do bloco com mais de uma leitura candidata para a prova ainda valer. */
export const MAX_LINHAS_COM_ALTERNATIVA = 6
/** Máximo de combinações de leituras exploradas (produto das alternativas). */
export const MAX_COMBINACOES = 4096

export function chaveDeProvenancia(p: Pick<ProvenienciaSantanderFatura, 'pagina' | 'coluna' | 'indiceLinha'>): string {
  return `${p.pagina}:${p.coluna}:${p.indiceLinha}`
}

function centavosDaLeitura(valor: string | null | undefined): number | null {
  if (!valor) return null
  const n = Number(valor.replace(/\./g, '').replace(',', '.'))
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null
}

/** Valores (em módulo, centavos) que a linha pode ter, segundo as fontes que a leram. O primeiro é o valor vigente da linha. */
function opcoesDaLinha(r: RegistroExtraidoFaturaSantander): number[] {
  const opcoes = new Set<number>([Math.round(Math.abs(r.valorReais) * 100)])
  const li = r.leituraImagem
  if (li && li.situacao !== 'confirmada') {
    for (const fonte of [li.camada, li.ocrColuna, li.ocrLinha]) {
      const v = centavosDaLeitura(fonte?.valor)
      if (v !== null) opcoes.add(v)
    }
  }
  return [...opcoes]
}

export function provarBlocoDeCartao(linhas: readonly RegistroExtraidoFaturaSantander[], subtotalCentavos: number | null): SubtotalDoCartaoSantander {
  if (subtotalCentavos === null) return 'ausente'
  const opcoes = linhas.map(opcoesDaLinha)
  const fixo = opcoes.filter((o) => o.length === 1).reduce((soma, o) => soma + o[0]!, 0)
  const variaveis = opcoes.filter((o) => o.length > 1)
  if (variaveis.length === 0) return fixo === subtotalCentavos ? 'conferido' : 'divergente'
  const combinacoes = variaveis.reduce((produto, o) => produto * o.length, 1)
  if (variaveis.length > MAX_LINHAS_COM_ALTERNATIVA || combinacoes > MAX_COMBINACOES) return 'divergente'
  let acertos = 0
  const explorar = (posicao: number, soma: number) => {
    if (acertos > 1) return
    if (posicao === variaveis.length) {
      if (soma === subtotalCentavos) acertos++
      return
    }
    for (const valor of variaveis[posicao]!) explorar(posicao + 1, soma + valor)
  }
  explorar(0, fixo)
  return acertos === 1 ? 'conferido' : 'divergente'
}

/**
 * Aplica a prova aos registros: marca `subtotalDoCartao` e, nas linhas de bloco `conferido`, a ordem de leitura passa a ser a atribuição
 * (`cartaoObservado`/`titularObservado`); o que a regra por coluna atribuiria fica em `cartaoPorColuna`/`titularPorColuna` (auditável). Monotônica:
 * um bloco já `conferido` não é reavaliado, então rodar de novo (p.ex. depois da leitura por imagem) só pode provar mais, nunca desfazer.
 */
export function aplicarProvaDeCartao(registros: readonly RegistroExtraidoFaturaSantander[], blocos: readonly BlocoDeCartaoSantander[]): RegistroExtraidoFaturaSantander[] {
  const indicePorChave = new Map<string, number>()
  registros.forEach((r, i) => {
    if (r.provenancia.regiaoImagem === undefined) indicePorChave.set(chaveDeProvenancia(r.provenancia), i)
  })
  const situacaoPorIndice = new Map<number, SubtotalDoCartaoSantander>()
  for (const bloco of blocos) {
    const indices = bloco.linhas.map((chave) => indicePorChave.get(chave)).filter((i): i is number => i !== undefined)
    if (indices.length === 0) continue
    const jaConferido = indices.every((i) => registros[i]!.subtotalDoCartao === 'conferido')
    const situacao = jaConferido ? 'conferido' : provarBlocoDeCartao(indices.map((i) => registros[i]!), bloco.subtotalCentavos)
    for (const i of indices) situacaoPorIndice.set(i, situacao)
  }
  return registros.map((registro, indice) => {
    const situacao = situacaoPorIndice.get(indice)
    if (situacao === undefined) return registro
    // Prova que chegou depois (leitura por imagem) encerra o aviso que a linha tinha por falta de prova.
    const { cartaoNaoConferido: _aviso, ...semAviso } = registro
    const comSituacao = { ...(situacao === 'conferido' ? semAviso : registro), subtotalDoCartao: situacao }
    if (situacao !== 'conferido' || registro.cartaoPorOrdemDeLeitura === undefined || registro.cartaoPorOrdemDeLeitura === registro.cartaoObservado) return comSituacao
    return {
      ...comSituacao,
      cartaoObservado: registro.cartaoPorOrdemDeLeitura,
      titularObservado: registro.titularPorOrdemDeLeitura ?? registro.titularObservado,
      cartaoPorColuna: registro.cartaoObservado,
      titularPorColuna: registro.titularObservado
    }
  })
}

/**
 * Dúvida IMATERIAL: sem prova de subtotal, mas o cartão por coluna e o por ordem de leitura têm regra ativa com o MESMO efeito econômico (tratamento e atribuição
 * iguais) — nenhuma classificação, total ou atribuição depende de qual dos dois é o certo, então nada a perguntar. Vale a ordem de leitura (a estrutura do
 * documento), o que a coluna diria fica auditável e a linha leva `cartaoImaterialPorRegra`. Dúvida que envolve um cartão de efeito diferente (ou sem regra) continua
 * sendo decisão humana.
 */
export function aplicarImaterialidadeDeCartao(registros: readonly RegistroExtraidoFaturaSantander[], regras: ReadonlyMap<string, RegraCartao>): RegistroExtraidoFaturaSantander[] {
  if (regras.size === 0) return [...registros]
  const regraDe = (cartao: string | null | undefined) => { const chave = chaveDoCartao(cartao); return chave === null ? undefined : regras.get(chave) }
  return registros.map((r) => {
    if (!cartaoSemProva(r) || !mesmoEfeitoEconomico(regraDe(r.cartaoObservado), regraDe(r.cartaoPorOrdemDeLeitura))) return r
    return {
      ...r,
      cartaoObservado: r.cartaoPorOrdemDeLeitura!,
      titularObservado: r.titularPorOrdemDeLeitura ?? r.titularObservado,
      cartaoPorColuna: r.cartaoObservado,
      titularPorColuna: r.titularObservado,
      cartaoImaterialPorRegra: true as const
    }
  })
}

/**
 * Última camada: dúvida de cartão que sobrou (sem prova de subtotal e com efeito econômico diferente ou sem regra). NÃO é bloqueio: o valor da linha é comprovado por outra via
 * e a ordem de leitura — a estrutura do documento, que fechou 100% dos subtotais verificáveis — é a atribuição. O que a coluna diria fica auditável e a linha leva
 * `cartaoNaoConferido` (aviso informativo; a pessoa corrige quando quiser). Nada é inventado: os dois candidatos vêm do próprio documento.
 */
export function aplicarOrdemDeLeituraSemProva(registros: readonly RegistroExtraidoFaturaSantander[]): RegistroExtraidoFaturaSantander[] {
  return registros.map((r) => {
    if (!cartaoSemProva(r)) return r
    return {
      ...r,
      cartaoObservado: r.cartaoPorOrdemDeLeitura!,
      titularObservado: r.titularPorOrdemDeLeitura ?? r.titularObservado,
      cartaoPorColuna: r.cartaoObservado,
      titularPorColuna: r.titularObservado,
      cartaoNaoConferido: true as const
    }
  })
}

/** Imaterialidade por regra primeiro (sem aviso), depois a ordem de leitura sem prova (com aviso). */
export function finalizarAtribuicaoDeCartao(registros: readonly RegistroExtraidoFaturaSantander[], regras: ReadonlyMap<string, RegraCartao>): RegistroExtraidoFaturaSantander[] {
  return aplicarOrdemDeLeituraSemProva(aplicarImaterialidadeDeCartao(registros, regras))
}

/** A linha vira fato financeiro, o cartão por coluna difere do por ordem de leitura e nenhum subtotal impresso prova a ordem. */
export function cartaoSemProva(registro: Pick<RegistroExtraidoFaturaSantander, 'natureza' | 'cartaoObservado' | 'cartaoPorOrdemDeLeitura'>): boolean {
  return registro.natureza !== 'pagamento' && registro.natureza !== 'credito-nao-classificado' &&
    registro.cartaoPorOrdemDeLeitura !== undefined && registro.cartaoPorOrdemDeLeitura !== registro.cartaoObservado
}
