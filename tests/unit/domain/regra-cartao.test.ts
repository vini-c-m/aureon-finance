import { describe, expect, it } from 'vitest'
import {
  chaveDoCartao,
  classificacaoPorRegraDeCartao,
  indexarRegras,
  mesmoEfeitoEconomico,
  provenienciaDaRegraCartao,
  type RegraCartao
} from '../../../app/domain/regra-cartao'
import { REGRAS_CARTAO_SINTETICAS as DECISAO_CARTOES_MASTER } from '../../helpers/regras-cartao-sinteticas'
import { aplicarImaterialidadeDeCartao } from '../../../app/ingestion/santander-fatura/prova-cartao'
import type { RegistroExtraidoFaturaSantander } from '../../../app/domain/registro-extraido'

const regra = (cartao: string, extra: Partial<RegraCartao> = {}): RegraCartao => ({ cartao, tratamento: 'consumo', atribuicaoEconomica: 'titular-principal', portadorDistinto: false, ativa: true, versao: 1, ...extra })
const mascara = (fim: string) => `5228 XXXX XXXX ${fim}`

describe('chave do cartão', () => {
  it('são os quatro últimos dígitos impressos; sem quatro dígitos finais não há chave', () => {
    expect(chaveDoCartao('5228 XXXX XXXX 6101')).toBe('6101')
    expect(chaveDoCartao('  5228 XXXX XXXX 6101 ')).toBe('6101')
    expect(chaveDoCartao('XXXX')).toBeNull()
    expect(chaveDoCartao(null)).toBeNull()
    expect(chaveDoCartao(undefined)).toBeNull()
  })
  it('a proveniência da classificação identifica o cartão', () => expect(provenienciaDaRegraCartao('6161')).toBe('cartao-santander:6161'))
})

describe('o que a regra impõe a uma linha', () => {
  const aporte = regra('6161', { tratamento: 'aporte-cotas-gouveias' })
  it('só COMPRA de cartão com tratamento de aporte vira Investimento / Cotas Gouveias, tipo AporteInvestimento', () => {
    expect(classificacaoPorRegraDeCartao(aporte, 'compra')).toEqual({ categoria: 'Investimento', subcategoria: 'Cotas Gouveias', tipoEconomico: 'AporteInvestimento' })
  })
  it('pagamento, crédito/estorno, encargo, tarifa e saque preservam a natureza do documento (nada é presumido compra)', () => {
    for (const natureza of ['pagamento', 'credito-nao-classificado', 'encargo', 'tarifa', 'saque']) expect(classificacaoPorRegraDeCartao(aporte, natureza)).toBeNull()
  })
  it('consumo, regra inativa e cartão sem regra não impõem nada', () => {
    expect(classificacaoPorRegraDeCartao(regra('6101'), 'compra')).toBeNull()
    expect(classificacaoPorRegraDeCartao({ ...aporte, ativa: false }, 'compra')).toBeNull()
    expect(classificacaoPorRegraDeCartao(undefined, 'compra')).toBeNull()
  })
})

describe('efeito econômico', () => {
  it('é igual só com regra ativa dos dois lados, mesmo tratamento e mesma atribuição', () => {
    expect(mesmoEfeitoEconomico(regra('6101'), regra('6102'))).toBe(true)
    expect(mesmoEfeitoEconomico(regra('6101'), regra('6104', { portadorDistinto: true }))).toBe(true) // portador distinto não muda a atribuição econômica
    expect(mesmoEfeitoEconomico(regra('6101'), regra('6161', { tratamento: 'aporte-cotas-gouveias' }))).toBe(false)
    expect(mesmoEfeitoEconomico(regra('6101'), undefined)).toBe(false)
    expect(mesmoEfeitoEconomico(regra('6101'), regra('6102', { ativa: false }))).toBe(false)
  })
})

describe('decisão do usuário para a Master Advantage', () => {
  const porCartao = new Map(DECISAO_CARTOES_MASTER.map((d) => [d.cartao, d]))
  it('cinco cartões, um por chave', () => expect([...porCartao.keys()].sort()).toEqual(['6101', '6102', '6103', '6104', '6161']))
  it('6101, 6102 e 6103: despesas do titular principal conforme a natureza', () => {
    for (const c of ['6101', '6102', '6103']) expect(porCartao.get(c)).toMatchObject({ tratamento: 'consumo', atribuicaoEconomica: 'titular-principal', portadorDistinto: false })
  })
  it('6104: portador distinto identificado, mas o consumo é atribuído ao titular principal', () => expect(porCartao.get('6104')).toMatchObject({ tratamento: 'consumo', atribuicaoEconomica: 'titular-principal', portadorDistinto: true }))
  it('6161: aporte em Cotas Gouveias', () => expect(porCartao.get('6161')).toMatchObject({ tratamento: 'aporte-cotas-gouveias' }))
  it('nenhum nome de pessoa na decisão', () => expect(JSON.stringify(DECISAO_CARTOES_MASTER)).not.toMatch(/ines|eduardo|azoka/i))
})

describe('dúvida de cartão IMATERIAL (os dois cartões têm o mesmo efeito econômico)', () => {
  const regras = indexarRegras(DECISAO_CARTOES_MASTER.map((d) => regra(d.cartao, { tratamento: d.tratamento, portadorDistinto: d.portadorDistinto })))
  function linha(coluna: string, ordem: string, extra: Partial<RegistroExtraidoFaturaSantander> = {}): RegistroExtraidoFaturaSantander {
    return {
      documentoFisicoId: 'd', provenancia: { pagina: 1, coluna: 'direita', indiceLinha: 1 }, natureza: 'compra', secaoOriginal: 'despesas',
      titularObservado: 'TITULAR COLUNA', cartaoObservado: mascara(coluna), cartaoPorOrdemDeLeitura: mascara(ordem), titularPorOrdemDeLeitura: 'TITULAR ORDEM',
      produtoObservado: null, dataOriginal: '01/03', descricaoOriginal: 'LOJA', parcela: null, valorReais: 10, valorDolares: null, internacional: false,
      textoValorReaisOriginal: '10,00', textoValorDolaresOriginal: null, subtotalDoCartao: 'divergente', ...extra
    }
  }
  it('entre dois cartões de consumo vale a ordem de leitura, com a coluna auditável e a marca da regra', () => {
    const [r] = aplicarImaterialidadeDeCartao([linha('6101', '6102')], regras)
    expect(r).toMatchObject({ cartaoObservado: mascara('6102'), titularObservado: 'TITULAR ORDEM', cartaoPorColuna: mascara('6101'), titularPorColuna: 'TITULAR COLUNA', cartaoImaterialPorRegra: true })
  })
  it('o portador distinto (6104) é consumo do titular principal: dúvida com outro cartão de consumo também é imaterial', () => {
    expect(aplicarImaterialidadeDeCartao([linha('6104', '6101')], regras)[0]).toMatchObject({ cartaoObservado: mascara('6101'), cartaoImaterialPorRegra: true })
  })
  it('dúvida que envolve o cartão de aporte (6161) é MATERIAL: nada muda, a pessoa decide', () => {
    for (const [c, o] of [['6101', '6161'], ['6161', '6102']] as const) {
      const original = linha(c, o)
      expect(aplicarImaterialidadeDeCartao([original], regras)[0]).toEqual(original)
    }
  })
  it('sem regra para algum dos cartões, ou sem nenhuma regra, nunca é imaterial', () => {
    const original = linha('6101', '1234')
    expect(aplicarImaterialidadeDeCartao([original], regras)[0]).toEqual(original)
    expect(aplicarImaterialidadeDeCartao([linha('6101', '6102')], new Map())[0]).toEqual(linha('6101', '6102'))
  })
  it('linha que não é compra, ou sem dúvida, fica como está', () => {
    const pagamento = linha('6101', '6102', { natureza: 'pagamento' })
    const igual = linha('6101', '6101')
    expect(aplicarImaterialidadeDeCartao([pagamento, igual], regras)).toEqual([pagamento, igual])
  })
})
