import { describe, expect, it } from 'vitest'
import { impressaoDaFaturaSantander, parearMesmaFatura, type LancamentoParaPareamento } from '../../../app/domain/reapresentacao-santander'
import { aplicarOrdemDeLeituraSemProva, aplicarProvaDeCartao, chaveDeProvenancia, finalizarAtribuicaoDeCartao } from '../../../app/ingestion/santander-fatura/prova-cartao'
import type { RegistroExtraidoFaturaSantander } from '../../../app/domain/registro-extraido'

const doc = (extra: Partial<Parameters<typeof impressaoDaFaturaSantander>[0]> = {}) => ({
  vencimentoOriginal: '15/02/2026',
  cobertura: { inicioOriginal: '09/12/25', fimOriginal: '08/01/26' },
  resumoDeclarado: { despesasBrasil: 100, despesasExterior: 0, pagamentos: 50, creditos: 1 },
  produtoObservado: 'BLACK MASTERCARD',
  titularObservado: 'x',
  ...extra
})

describe('impressão da FATURA (identifica a mesma fatura em duas versões do documento)', () => {
  it('não depende de cobertura nem de titular (layouts diferentes leem esses campos de forma diferente)', () => {
    expect(impressaoDaFaturaSantander(doc())).toBe(impressaoDaFaturaSantander(doc({ cobertura: { inicioOriginal: '09/01/26', fimOriginal: '09/02/26' }, titularObservado: 'outro' })))
  })
  it('muda com vencimento, qualquer dos quatro totais ou produto; sem vencimento ou resumo não há impressão', () => {
    const base = impressaoDaFaturaSantander(doc())
    expect(impressaoDaFaturaSantander(doc({ vencimentoOriginal: '15/03/2026' }))).not.toBe(base)
    expect(impressaoDaFaturaSantander(doc({ resumoDeclarado: { despesasBrasil: 100.01, despesasExterior: 0, pagamentos: 50, creditos: 1 } }))).not.toBe(base)
    expect(impressaoDaFaturaSantander(doc({ resumoDeclarado: { despesasBrasil: 100, despesasExterior: 0, pagamentos: 50, creditos: 1.01 } }))).not.toBe(base)
    expect(impressaoDaFaturaSantander(doc({ produtoObservado: 'UNIQUE VISA' }))).not.toBe(base)
    expect(impressaoDaFaturaSantander(doc({ vencimentoOriginal: null }))).toBeNull()
    expect(impressaoDaFaturaSantander(doc({ resumoDeclarado: null }))).toBeNull()
  })
})

const l = (dataOriginal: string, valorReais: number, parcela: [number, number] | null = null, natureza = 'compra'): LancamentoParaPareamento => ({
  dataOriginal, valorReais, natureza, parcela: parcela ? { parcelaAtual: parcela[0], totalParcelas: parcela[1] } : null
})

describe('pareamento da MESMA fatura impressa, linha a linha', () => {
  it('pareia por data, valor em centavos, natureza e parcela compatível — a descrição (degradada na versão antiga) não entra', () => {
    const antigas = [l('01/02', 10), l('02/02', 20.5), l('03/02', 5)]
    const novas = [l('03/02', 5), l('01/02', 10), l('02/02', 20.5), l('04/02', 7)]
    expect([...parearMesmaFatura(novas, antigas)]).toEqual([[0, 2], [1, 0], [2, 1]]) // a 4ª é lançamento novo de verdade
  })
  it('parcela ausente num dos lados (a versão degradada perdeu a coluna) é compatível; parcelas diferentes não', () => {
    expect(parearMesmaFatura([l('01/02', 10, [4, 12])], [l('01/02', 10)]).size).toBe(1)
    expect(parearMesmaFatura([l('01/02', 10)], [l('01/02', 10, [4, 12])]).size).toBe(1)
    expect(parearMesmaFatura([l('01/02', 10, [4, 12])], [l('01/02', 10, [5, 12])]).size).toBe(0)
  })
  it('um para um (multiconjunto): duas compras idênticas legítimas na nova não casam com UMA só da antiga', () => {
    expect(parearMesmaFatura([l('01/02', 10), l('01/02', 10)], [l('01/02', 10)]).size).toBe(1)
    expect(parearMesmaFatura([l('01/02', 10), l('01/02', 10)], [l('01/02', 10), l('01/02', 10)]).size).toBe(2)
  })
  it('valor, data ou natureza diferentes nunca pareiam (nem a 1 centavo)', () => {
    expect(parearMesmaFatura([l('01/02', 10.01)], [l('01/02', 10)]).size).toBe(0)
    expect(parearMesmaFatura([l('02/02', 10)], [l('01/02', 10)]).size).toBe(0)
    expect(parearMesmaFatura([l('01/02', 10, null, 'tarifa')], [l('01/02', 10)]).size).toBe(0)
  })
})

let seq = 0
function r(extra: Partial<RegistroExtraidoFaturaSantander> = {}): RegistroExtraidoFaturaSantander {
  seq++
  return {
    documentoFisicoId: 'd', provenancia: { pagina: 1, coluna: 'esquerda', indiceLinha: seq }, natureza: 'compra', secaoOriginal: 'despesas',
    titularObservado: 'T COLUNA', cartaoObservado: 'C COLUNA', cartaoPorOrdemDeLeitura: 'C ORDEM', titularPorOrdemDeLeitura: 'T ORDEM', produtoObservado: null,
    dataOriginal: '01/02', descricaoOriginal: 'X', parcela: null, valorReais: 10, valorDolares: null, internacional: false, textoValorReaisOriginal: '10,00', textoValorDolaresOriginal: null, ...extra
  }
}

describe('cartão sem prova: ordem de leitura com aviso (nunca bloqueio)', () => {
  it('a linha passa a seguir a ordem de leitura, com a coluna auditável e o aviso', () => {
    expect(aplicarOrdemDeLeituraSemProva([r()])[0]).toMatchObject({ cartaoObservado: 'C ORDEM', titularObservado: 'T ORDEM', cartaoPorColuna: 'C COLUNA', titularPorColuna: 'T COLUNA', cartaoNaoConferido: true })
  })
  it('sem dúvida, ou fora de compra (pagamento/crédito), nada muda', () => {
    const igual = r({ cartaoObservado: 'C ORDEM' })
    const pagamento = r({ natureza: 'pagamento' })
    expect(aplicarOrdemDeLeituraSemProva([igual, pagamento])).toEqual([igual, pagamento])
  })
  it('sem regras de cartão, finalizar equivale a aplicar a ordem de leitura com aviso', () => {
    expect(finalizarAtribuicaoDeCartao([r()], new Map())[0]).toMatchObject({ cartaoObservado: 'C ORDEM', cartaoNaoConferido: true })
  })
  it('a prova que chega depois (leitura por imagem) encerra o aviso', () => {
    const avisada = aplicarOrdemDeLeituraSemProva([r({ valorReais: 10 })])[0]!
    const bloco = [{ linhas: [chaveDeProvenancia(avisada.provenancia)], subtotalCentavos: 1000 }]
    const [provada] = aplicarProvaDeCartao([avisada], bloco)
    expect(provada).toMatchObject({ subtotalDoCartao: 'conferido', cartaoObservado: 'C ORDEM' })
    expect(provada).not.toHaveProperty('cartaoNaoConferido')
  })
})
