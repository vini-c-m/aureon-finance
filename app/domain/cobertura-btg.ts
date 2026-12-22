/**
 * Cobertura documental do BTG (auditoria forense Pacote 3, F08): o que o Aureon LEU de cada mercado × o que o Sumário do PRÓPRIO documento declara.
 * Módulo puro. Nada aqui soma fontes, estima ou preenche lacuna: mercado sem leitura aparece como "não lido" com o valor declarado; o total só é
 * "consolidável" quando TODOS os mercados declarados foram lidos até a tolerância de arredondamento. Valor ausente ≠ zero.
 */

export type FonteLeituraBtg = 'renda-variavel' | 'renda-fixa' | 'fundos' | 'previdencia' | 'derivativos' | 'transito' | 'conta-corrente'
export type SituacaoCoberturaBtg = 'lido-completo' | 'lido-parcial' | 'nao-lido'

export interface MercadoSumarioEntrada {
  mercado: string
  saldoBrutoCentavos: number
}

export interface ItemCoberturaBtg {
  mercado: string
  declaradoCentavos: number
  /** `null` quando o Aureon não tem leitura para este mercado (não é zero). */
  lidoCentavos: number | null
  diferencaCentavos: number | null
  situacao: SituacaoCoberturaBtg
}

export interface CoberturaBtg {
  itens: ItemCoberturaBtg[]
  totalDeclaradoCentavos: number
  /** Soma só do que foi lido. */
  totalLidoCentavos: number
  /** `null` quando o total declarado é zero ou negativo (percentual sem sentido). */
  percentualLido: number | null
  consolidavel: boolean
}

/** Tolerância de arredondamento entre a soma das linhas e o saldo impresso no Sumário (R$ 0,05). */
export const TOLERANCIA_COBERTURA_CENTAVOS = 5

function normalizar(nome: string): string {
  return nome.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase()
}

/** Mercado do Sumário → capacidade de leitura que o cobre. Qualquer outro ( Valores em Trânsito, Conta Corrente…) não tem leitura de posição. */
export function fonteDeLeituraDoMercado(mercado: string): FonteLeituraBtg | null {
  switch (normalizar(mercado)) {
    case 'renda variavel':
      return 'renda-variavel'
    case 'renda fixa':
      return 'renda-fixa'
    case 'fundos de investimento':
      return 'fundos'
    case 'previdencia':
      return 'previdencia'
    case 'derivativos':
      return 'derivativos'
    case 'valores em transito':
      return 'transito'
    case 'conta corrente':
      return 'conta-corrente'
    default:
      return null
  }
}

/**
 * `lidoPorFonte[fonte] === null` = a capacidade NUNCA foi processada para este documento (ex.: importado antes de existir): é "não lido", não "lido 0".
 * Capacidade processada sem nenhum registro é `0` (lido 0 contra um Sumário > 0 = parcial, com a diferença declarada).
 */
/**
 * O que cada mercado do Sumário É — dito, nunca deduzido do valor: `posicao` (investimento que compõe patrimônio de custódia), `fluxo-a-liquidar` (Valores em Trânsito: o que ainda vai ser
 * liquidado, inclusive débitos de negociação) e `saldo` (Conta Corrente: caixa na conta de investimento). O resultado acumulado do aluguel de ações é componente de Renda Variável (ver
 * `componentes` na cobertura), não um mercado. Mercado desconhecido não ganha natureza. Nenhuma natureza aqui autoriza somar ao patrimônio informado.
 */
export type NaturezaMercadoBtg = 'posicao' | 'fluxo-a-liquidar' | 'saldo'

export function naturezaDoMercado(mercado: string): NaturezaMercadoBtg | null {
  switch (normalizar(mercado)) {
    case 'renda variavel':
    case 'renda fixa':
    case 'fundos de investimento':
    case 'previdencia':
    case 'derivativos':
      return 'posicao'
    case 'valores em transito':
      return 'fluxo-a-liquidar'
    case 'conta corrente':
      return 'saldo'
    default:
      return null
  }
}

export function calcularCoberturaBtg(mercados: readonly MercadoSumarioEntrada[], lidoPorFonte: Readonly<Record<FonteLeituraBtg, number | null>>): CoberturaBtg {
  const itens: ItemCoberturaBtg[] = mercados.map((m) => {
    const fonte = fonteDeLeituraDoMercado(m.mercado)
    if (fonte === null || lidoPorFonte[fonte] === null) return { mercado: m.mercado, declaradoCentavos: m.saldoBrutoCentavos, lidoCentavos: null, diferencaCentavos: null, situacao: 'nao-lido' }
    const lido = lidoPorFonte[fonte] as number
    const diferenca = m.saldoBrutoCentavos - lido
    return {
      mercado: m.mercado,
      declaradoCentavos: m.saldoBrutoCentavos,
      lidoCentavos: lido,
      diferencaCentavos: diferenca,
      situacao: Math.abs(diferenca) <= TOLERANCIA_COBERTURA_CENTAVOS ? 'lido-completo' : 'lido-parcial'
    }
  })
  const totalDeclaradoCentavos = itens.reduce((a, i) => a + i.declaradoCentavos, 0)
  const totalLidoCentavos = itens.reduce((a, i) => a + (i.lidoCentavos ?? 0), 0)
  // O percentual é sobre MÓDULOS: Derivativos declarados são negativos (opções vendidas) e, no total líquido, faziam a leitura passar de 100% sem que nada a mais tivesse sido lido.
  const declaradoAbsoluto = itens.reduce((a, i) => a + Math.abs(i.declaradoCentavos), 0)
  const lidoAbsoluto = itens.reduce((a, i) => a + Math.abs(i.lidoCentavos ?? 0), 0)
  return {
    itens,
    totalDeclaradoCentavos,
    totalLidoCentavos,
    percentualLido: declaradoAbsoluto > 0 ? (lidoAbsoluto / declaradoAbsoluto) * 100 : null,
    consolidavel: itens.length > 0 && itens.every((i) => i.situacao === 'lido-completo')
  }
}
