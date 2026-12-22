import { describe, expect, it } from 'vitest'
import { createCanvas } from '@napi-rs/canvas'
import {
  decidirLinha,
  divergenciaExplicada,
  estimarDeslocamentoPx,
  haTracoNegativo,
  lerLinhaLancamentoOcr
} from '../../../../app/ingestion/santander-fatura/leitura-imagem.js'
import type { RegistroExtraidoFaturaSantander } from '../../../../app/domain/registro-extraido.js'

function registro(sobrescrever: Partial<RegistroExtraidoFaturaSantander> = {}): RegistroExtraidoFaturaSantander {
  return {
    documentoFisicoId: 'doc', provenancia: { pagina: 2, coluna: 'esquerda', indiceLinha: 5 }, natureza: 'compra', secaoOriginal: 'despesas',
    titularObservado: 'T', cartaoObservado: '5228 XXXX XXXX 4488', produtoObservado: 'P', dataOriginal: '15/01', descricaoOriginal: 'LOJA', parcela: null,
    valorReais: 427.58, valorDolares: null, internacional: false, textoValorReaisOriginal: '42758', textoValorDolaresOriginal: null, ...sobrescrever
  }
}
const leitura = (data: string | null, centavos: number | null, negativo = false) => ({
  data, centavos, valorTexto: centavos === null ? null : (centavos / 100).toFixed(2).replace('.', ','), negativo, descricao: 'LOJA'
})

describe('lerLinhaLancamentoOcr', () => {
  it('lê data, descrição e valor, com ruído de ícone antes da data e coluna de parcela entre descrição e valor', () => {
    expect(lerLinhaLancamentoOcr('») — 08/08 FERREIRA COSTA          06/08       53,96')).toMatchObject({ data: '08/08', centavos: 5396, negativo: false })
    expect(lerLinhaLancamentoOcr('7) 18/11 FERREIRA COSTA     03/10     1.374,10')).toMatchObject({ data: '18/11', centavos: 137410 })
  })
  it('reconhece o sinal e não aceita valor sem vírgula nem linhas que não são lançamentos', () => {
    expect(lerLinhaLancamentoOcr('19/01 P*NETSHOES                       -184,89')).toMatchObject({ centavos: 18489, negativo: true })
    expect(lerLinhaLancamentoOcr('24/10 AMAZON BR      04/04      2247')).toBeNull()
    expect(lerLinhaLancamentoOcr('Pagando o valor EXATO de R$4.361,35 até o dia 15/02, utilizando o código de barras')).toBeNull()
  })
})

describe('divergenciaExplicada — só PERDA de dígito da camada corrige', () => {
  it('dígito perdido no valor (a camada tem menos algarismos, em ordem) é explicado', () => {
    expect(divergenciaExplicada({ data: '22/01', centavos: 2758 }, { data: '22/01', centavos: 42758 })).toBe(true)
    expect(divergenciaExplicada({ data: '24/10', centavos: 247 }, { data: '24/10', centavos: 2247 })).toBe(true)
  })
  it('troca de um dígito por outro NÃO é explicada (duas leituras OCR já repetiram a mesma troca errada numa fatura que concilia exatamente)', () => {
    expect(divergenciaExplicada({ data: '11/08', centavos: 39200 }, { data: '11/08', centavos: 38200 })).toBe(false)
    expect(divergenciaExplicada({ data: '15/10', centavos: 9865 }, { data: '18/10', centavos: 9865 })).toBe(false)
  })
  it('dígito a mais na camada não é explicado; data só é corrigida quando a data da camada é inválida', () => {
    expect(divergenciaExplicada({ data: '13/01', centavos: 36500 }, { data: '13/01', centavos: 3600 })).toBe(false)
    expect(divergenciaExplicada({ data: '21/17', centavos: 31032 }, { data: '21/11', centavos: 31032 })).toBe(true)
    expect(divergenciaExplicada({ data: '03/01', centavos: 11260 }, { data: '09/01', centavos: 11260 })).toBe(false)
  })
})

describe('decidirLinha — política de evidência', () => {
  it('camada e as duas leituras de imagem coincidem → confirmada, sem alterar nada', () => {
    const r = decidirLinha(registro(), leitura('15/01', 42758), leitura('15/01', 42758), false)
    expect(r.leituraImagem?.situacao).toBe('confirmada')
    expect(r.valorReais).toBe(427.58)
    expect(r.leituraImagem?.verificacaoSinal).toEqual({ ocrColuna: false, ocrLinha: false, traco: false })
  })
  it('camada perdeu dígito e as duas leituras de imagem coincidem → corrigida, com a leitura da camada preservada como evidência', () => {
    const r = decidirLinha(registro({ valorReais: 27.58, textoValorReaisOriginal: '2758' }), leitura('15/01', 42758), leitura('15/01', 42758), false)
    expect(r.leituraImagem?.situacao).toBe('corrigida')
    expect(r.valorReais).toBe(427.58)
    expect(r.textoValorReaisOriginal).toBe('2758')
    expect(r.leituraImagem?.camada?.valor).toBe('27,58')
  })
  it('as duas leituras de imagem coincidem com um valor DIFERENTE por troca de dígito → incerta; a camada permanece', () => {
    const r = decidirLinha(registro({ valorReais: 392 }), leitura('15/01', 38200), leitura('15/01', 38200), false)
    expect(r.leituraImagem?.situacao).toBe('incerta')
    expect(r.valorReais).toBe(392)
  })
  it('leituras de imagem que divergem entre si, inválidas ou ausentes → incerta, nunca maioria', () => {
    expect(decidirLinha(registro(), leitura('15/01', 42758), leitura('15/01', 42759), false).leituraImagem?.situacao).toBe('incerta')
    expect(decidirLinha(registro(), leitura('174/01', 42758), leitura('15/01', 42758), false).leituraImagem?.situacao).toBe('incerta')
    expect(decidirLinha(registro(), leitura('15/01', 42758), null, null).leituraImagem?.situacao).toBe('incerta')
    expect(decidirLinha(registro(), null, null, null).leituraImagem?.situacao).toBe('incerta')
  })
  it('sinal negativo comprovado pelas TRÊS verificações numa linha que a camada tratava como compra → vira crédito (corrigida)', () => {
    const r = decidirLinha(registro({ valorReais: 184.89, dataOriginal: '19/01' }), leitura('19/01', 18489, true), leitura('19/01', 18489, true), true)
    expect(r.leituraImagem).toMatchObject({ situacao: 'corrigida', sinal: 'negativo' })
    expect(r.natureza).toBe('credito-nao-classificado')
    expect(r.valorReais).toBe(-184.89)
  })
  it('sinal negativo visto por apenas parte das verificações numa linha comum → incerta (nunca decidido)', () => {
    expect(decidirLinha(registro({ valorReais: 184.89, dataOriginal: '19/01' }), leitura('19/01', 18489, true), leitura('19/01', 18489, true), false).leituraImagem?.situacao).toBe('incerta')
    expect(decidirLinha(registro({ valorReais: 184.89, dataOriginal: '19/01' }), leitura('19/01', 18489, true), leitura('19/01', 18489, false), true).leituraImagem?.situacao).toBe('incerta')
  })
  it('linha que a camada já trata como pagamento/crédito: qualquer verificação negativa confirma; unanimidade de "sem sinal" é conflito', () => {
    const pagamento = registro({ natureza: 'pagamento', secaoOriginal: 'creditos', valorReais: 23856.75, dataOriginal: '15/01' })
    const r = decidirLinha(pagamento, leitura('15/01', 2385675, true), leitura('15/01', 2385675, false), true)
    expect(r.leituraImagem).toMatchObject({ situacao: 'confirmada', sinal: 'negativo' })
    expect(r.natureza).toBe('pagamento')
    const conflito = decidirLinha(pagamento, leitura('15/01', 2385675, false), leitura('15/01', 2385675, false), false)
    expect(conflito.leituraImagem).toMatchObject({ situacao: 'incerta', sinal: 'positivo' })
  })
})

describe('estimarDeslocamentoPx', () => {
  const camada = [0, 1, 2, 3].map((i) => ({ registro: registro({ dataOriginal: `1${i}/01`, valorReais: 10 + i }), centroEsperadoY: 100 + i * 50 - 10 }))
  it('usa a moda das diferenças entre linhas que coincidem em data e valor', () => {
    const imagem = camada.map((c) => ({ centroY: c.centroEsperadoY + 10 - 22, leitura: leitura(c.registro.dataOriginal, Math.round(c.registro.valorReais * 100)) }))
    expect(estimarDeslocamentoPx(camada, imagem)).toBe(22)
  })
  it('com menos de três coincidências devolve o padrão (10 px)', () => {
    const imagem = camada.slice(0, 2).map((c) => ({ centroY: c.centroEsperadoY + 10 - 30, leitura: leitura(c.registro.dataOriginal, Math.round(c.registro.valorReais * 100)) }))
    expect(estimarDeslocamentoPx(camada, imagem)).toBe(10)
  })
})

describe('haTracoNegativo — verificação geométrica do sinal', () => {
  /** Faixa 120×40 branca; "dígitos" são retângulos 8×20 pretos; o traço é um retângulo 8×2 à esquerda do primeiro dígito, na altura indicada. */
  function faixa(traco: 'meio' | 'base' | 'nenhum'): { dados: Uint8ClampedArray; largura: number; altura: number } {
    const canvas = createCanvas(120, 40)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, 120, 40)
    ctx.fillStyle = '#000'
    for (const x of [40, 54, 68, 82]) ctx.fillRect(x, 10, 8, 20)
    if (traco !== 'nenhum') ctx.fillRect(28, traco === 'meio' ? 19 : 29, 8, 2)
    return { dados: ctx.getImageData(0, 0, 120, 40).data, largura: 120, altura: 40 }
  }
  it('traço à esquerda do primeiro dígito, à meia altura → negativo', () => {
    const f = faixa('meio')
    expect(haTracoNegativo(f.dados, f.largura, f.altura, { x0: 38, x1: 92 })).toBe(true)
  })
  it('sem traço → não negativo; traço rente à base (sublinhado/ruído) não conta', () => {
    const sem = faixa('nenhum')
    expect(haTracoNegativo(sem.dados, sem.largura, sem.altura, { x0: 38, x1: 92 })).toBe(false)
    const baixo = faixa('base')
    expect(haTracoNegativo(baixo.dados, baixo.largura, baixo.altura, { x0: 38, x1: 92 })).toBe(false)
  })
  it('faixa sem dígitos não decide', () => {
    const ctx = createCanvas(40, 20).getContext('2d')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, 40, 20)
    expect(haTracoNegativo(ctx.getImageData(0, 0, 40, 20).data, 40, 20, { x0: 0, x1: 40 })).toBeNull()
  })
})
