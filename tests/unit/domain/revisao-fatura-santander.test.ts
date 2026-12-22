import { describe, expect, it } from 'vitest'
import {
  aguardaDecisao,
  avaliarRevisao,
  cartoesDoDocumento,
  conferirComResumo,
  diferencaDespesasFatura,
  exigeDecisaoDeCartao,
  exigeDecisaoDeValor,
  linhaComLeituraProvada,
  linhaFinal,
  propostaDeFechamentoPorImagem,
  validarCamposDecisao,
  type DecisaoSantander,
  type LinhaBaseSantander,
  type ResumoDeclaradoSantander
} from '../../../app/domain/revisao-fatura-santander.js'

const A = '1111 XXXX XXXX 1111'
const B = '2222 XXXX XXXX 2222'

function linha(id: number, extra: Partial<LinhaBaseSantander> = {}): LinhaBaseSantander {
  return {
    registroId: id, ordem: id, pagina: 1, coluna: 'esquerda', natureza: 'compra', secaoOriginal: 'despesas',
    titularObservado: 'TITULAR A', cartaoObservado: A, produtoObservado: null, cartaoPorOrdemDeLeitura: A, titularPorOrdemDeLeitura: 'TITULAR A',
    dataOriginal: '06/03', descricaoOriginal: `LOJA ${id}`, parcela: null, valorReais: 100, valorDolares: null, internacional: false, ...extra
  }
}
const decisao = (campos: Partial<NonNullable<DecisaoSantander['campos']>> = {}, tipo: DecisaoSantander['tipo'] = 'confirmada'): DecisaoSantander => ({
  tipo, versao: 1, campos: tipo === 'rejeitada' ? null : { dataOriginal: null, descricao: null, valorReais: null, cartao: null, ...campos }
})
const resumo = (despesas: number, pagamentos = 0, creditos = 0): ResumoDeclaradoSantander => ({ despesasBrasil: despesas, despesasExterior: 0, pagamentos, creditos })

describe('Leitura provada por linha e diferença informativa', () => {
  const confirmada = { situacao: 'confirmada' as const, camada: null, ocrColuna: null, ocrLinha: null, sinal: 'positivo' as const, verificacaoSinal: { ocrColuna: null, ocrLinha: null, traco: null }, motivo: 'x' }
  it('o valor é provado individualmente: imagem confirmou, ou (sem imagem) o VALOR TOTAL do cartão fechou; corrigida/incerta/sem prova, não', () => {
    expect(linhaComLeituraProvada(linha(1, { leituraImagem: confirmada }))).toBe(true)
    expect(linhaComLeituraProvada(linha(2))).toBe(false) // sem imagem e sem subtotal conferido nada prova o valor
    expect(linhaComLeituraProvada(linha(3, { leituraImagem: { ...confirmada, situacao: 'corrigida' } }))).toBe(false)
    expect(linhaComLeituraProvada(linha(4, { leituraImagem: { ...confirmada, situacao: 'incerta' } }))).toBe(false)
    expect(linhaComLeituraProvada(linha(6, { subtotalDoCartao: 'conferido' }))).toBe(true)
    expect(linhaComLeituraProvada(linha(7, { subtotalDoCartao: 'divergente' }))).toBe(false)
    // Subtotal conferido não salva um valor que a imagem marcou como incerto/corrigido: a informação individual conflitante exige revisão.
    expect(linhaComLeituraProvada(linha(8, { subtotalDoCartao: 'conferido', leituraImagem: { ...confirmada, situacao: 'incerta' } }))).toBe(false)
  })
  it('o CARTÃO em dúvida nunca bloqueia o valor provado (vira aviso informativo)', () => {
    expect(linhaComLeituraProvada(linha(5, { leituraImagem: confirmada, cartaoPorOrdemDeLeitura: B }))).toBe(true)
  })
  it('a diferença com o resumo impresso é informativa: positiva quando o lido ficou abaixo, nula sem resumo', () => {
    const lidas = [{ valorReais: 100, natureza: 'compra' as const }, { valorReais: 50, natureza: 'compra' as const }, { valorReais: -100, natureza: 'pagamento' as const }]
    expect(diferencaDespesasFatura(resumo(322.1), lidas)).toBe(17_210)
    expect(diferencaDespesasFatura(resumo(150), lidas)).toBe(0)
    expect(diferencaDespesasFatura(null, lidas)).toBeNull()
  })
})

describe('o que exige decisão', () => {
  it('só linha corrigida/incerta/só-imagem exige decisão de valor; linha confirmada pelas três leituras não', () => {
    const situ = (situacao: 'confirmada' | 'corrigida' | 'incerta' | 'somente-imagem') => linha(1, { leituraImagem: { situacao, camada: null, ocrColuna: null, ocrLinha: null, sinal: 'positivo', verificacaoSinal: { ocrColuna: null, ocrLinha: null, traco: null }, motivo: 'x' } })
    expect(exigeDecisaoDeValor(situ('confirmada'))).toBe(false)
    expect(exigeDecisaoDeValor(situ('corrigida'))).toBe(true)
    expect(exigeDecisaoDeValor(situ('incerta'))).toBe(true)
    expect(exigeDecisaoDeValor(situ('somente-imagem'))).toBe(true)
    expect(exigeDecisaoDeValor(linha(1))).toBe(false) // sem leitura de imagem: nada a conferir por esta via
  })
  it('cartão: exige decisão só quando a extração e a ordem de leitura divergem; sem a sugestão (documento antigo) nunca', () => {
    expect(exigeDecisaoDeCartao(linha(1))).toBe(false)
    expect(exigeDecisaoDeCartao(linha(1, { cartaoPorOrdemDeLeitura: B }))).toBe(true)
    const antiga = linha(1)
    delete antiga.cartaoPorOrdemDeLeitura
    expect(exigeDecisaoDeCartao(antiga)).toBe(false)
  })
  it('qualquer decisão resolve a pendência da linha (a decisão é humana, não depende de a soma fechar)', () => {
    const l = linha(1, { cartaoPorOrdemDeLeitura: B })
    expect(aguardaDecisao(l, null)).toBe(true)
    expect(aguardaDecisao(l, decisao({ cartao: B }))).toBe(false)
    expect(aguardaDecisao(l, decisao({}, 'rejeitada'))).toBe(false)
  })
})

describe('linha final = linha extraída + decisão (o registro nunca é alterado)', () => {
  it('campos nulos mantêm o extraído; data, valor, descrição e cartão decididos prevalecem; o titular acompanha o cartão', () => {
    const l = linha(1, { cartaoPorOrdemDeLeitura: B, titularPorOrdemDeLeitura: 'TITULAR B' })
    const todas = [l, linha(2, { cartaoObservado: B, cartaoPorOrdemDeLeitura: B, titularObservado: 'TITULAR B', titularPorOrdemDeLeitura: 'TITULAR B' })]
    const mantida = linhaFinal(l, decisao(), todas)!
    expect(mantida).toMatchObject({ cartaoObservado: A, titularObservado: 'TITULAR A', valorReais: 100, dataOriginal: '06/03', natureza: 'compra' })
    const decidida = linhaFinal(l, decisao({ cartao: B, valorReais: 250, dataOriginal: '07/03', descricao: 'LOJA CORRIGIDA' }), todas)!
    expect(decidida).toMatchObject({ cartaoObservado: B, titularObservado: 'TITULAR B', valorReais: 250, dataOriginal: '07/03', descricao: 'LOJA CORRIGIDA' })
    expect(linhaFinal(l, decisao({}, 'rejeitada'), todas)).toBeNull()
    expect(l.cartaoObservado).toBe(A) // imutável
  })
  it('valor negativo decidido vira crédito (fora das propostas) e a natureza é recalculada', () => {
    const l = linha(1)
    expect(linhaFinal(l, decisao({ valorReais: -80 }), [l])!.natureza).toBe('credito-nao-classificado')
    expect(linhaFinal(l, decisao({ descricao: 'PAGAMENTO' }), [l])!.natureza).toBe('pagamento')
  })
})

describe('validação da decisão', () => {
  const cartoes = [A, B]
  it('aceita campos nulos e valores válidos; recusa data, valor, descrição e cartão inválidos', () => {
    expect(validarCamposDecisao({ dataOriginal: null, descricao: null, valorReais: null, cartao: null }, cartoes)).toBeNull()
    expect(validarCamposDecisao({ dataOriginal: '31/12', descricao: 'LOJA', valorReais: 10.5, cartao: B }, cartoes)).toBeNull()
    expect(validarCamposDecisao(null, cartoes)).toBe('campos-ausentes')
    expect(validarCamposDecisao({ dataOriginal: '32/01', descricao: null, valorReais: null, cartao: null }, cartoes)).toBe('data-invalida')
    expect(validarCamposDecisao({ dataOriginal: '10/13', descricao: null, valorReais: null, cartao: null }, cartoes)).toBe('data-invalida')
    expect(validarCamposDecisao({ dataOriginal: null, descricao: null, valorReais: 0, cartao: null }, cartoes)).toBe('valor-invalido')
    expect(validarCamposDecisao({ dataOriginal: null, descricao: null, valorReais: 1.234, cartao: null }, cartoes)).toBe('valor-invalido')
    expect(validarCamposDecisao({ dataOriginal: null, descricao: null, valorReais: Number.NaN, cartao: null }, cartoes)).toBe('valor-invalido')
    expect(validarCamposDecisao({ dataOriginal: null, descricao: 'x', valorReais: null, cartao: null }, cartoes)).toBe('descricao-invalida')
    expect(validarCamposDecisao({ dataOriginal: null, descricao: null, valorReais: null, cartao: '9999 XXXX XXXX 9999' }, cartoes)).toBe('cartao-invalido')
  })
  it('só os cartões que o documento mostra são opções', () => {
    expect(cartoesDoDocumento([linha(1), linha(2, { cartaoObservado: A, cartaoPorOrdemDeLeitura: B })])).toEqual([A, B])
  })
})

describe('conferência e incorporação: a soma NUNCA substitui a decisão', () => {
  it('soma exata mas linha aguardando decisão: não pode incorporar', () => {
    const linhas = [linha(1), linha(2, { cartaoPorOrdemDeLeitura: B })]
    const estado = avaliarRevisao(linhas, new Map(), resumo(200))
    expect(estado.conferencia.exata).toBe(true)
    expect(estado.pendentes).toBe(1)
    expect(estado.podeIncorporar).toBe(false)
    expect(estado.motivoNaoPode).toBe('linhas-aguardam-decisao')
  })
  it('tudo decidido: pode incorporar com a soma exata E com soma diferente (D1: a conferência é só informativa)', () => {
    const linhas = [linha(1), linha(2, { cartaoPorOrdemDeLeitura: B })]
    const decisoes = new Map([[2, decisao({ cartao: B })]])
    expect(avaliarRevisao(linhas, decisoes, resumo(200)).podeIncorporar).toBe(true)
    const diferente = avaliarRevisao(linhas, decisoes, resumo(201))
    expect(diferente.conferencia.exata).toBe(false) // a diferença continua visível…
    expect(diferente.podeIncorporar).toBe(true) // …mas nunca bloqueia
    expect(diferente.motivoNaoPode).toBeNull()
  })
  it('linha confirmada sem data/valor válido não incorpora (linha incompleta)', () => {
    const incompleta = linha(1, { dataOriginal: '', leituraImagem: { situacao: 'somente-imagem', camada: null, ocrColuna: null, ocrLinha: null, sinal: 'nao-comprovado', verificacaoSinal: { ocrColuna: null, ocrLinha: null, traco: null }, motivo: 'x' } })
    const estado = avaliarRevisao([incompleta], new Map([[1, decisao()]]), resumo(100))
    expect(estado.pendentes).toBe(0)
    expect(estado.podeIncorporar).toBe(false)
    expect(estado.motivoNaoPode).toBe('linha-incompleta')
  })
  it('pagamentos e créditos entram na conferência por categoria, em módulo', () => {
    const finais = [
      linhaFinal(linha(1), null, [])!,
      linhaFinal(linha(2, { natureza: 'pagamento', valorReais: -100 }), null, [])!,
      linhaFinal(linha(3, { natureza: 'credito-nao-classificado', valorReais: -20 }), null, [])!
    ]
    expect(conferirComResumo(finais, resumo(100, 100, 20))).toMatchObject({ exata: true, despesas: { lidoCentavos: 10_000 }, pagamentos: { lidoCentavos: 10_000 }, creditos: { lidoCentavos: 2_000 } })
    expect(conferirComResumo(finais, resumo(100, 100, 21)).exata).toBe(false)
  })
})

describe('prova de fechamento por imagem (informativa: nunca decide nem incorpora)', () => {
  const lei = (camada: string, col: string | null, lin: string | null) => ({
    situacao: 'incerta' as const, camada: { data: '06/03', valor: camada }, ocrColuna: col ? { data: '06/03', valor: col } : null, ocrLinha: lin ? { data: '06/03', valor: lin } : null,
    sinal: 'positivo' as const, verificacaoSinal: { ocrColuna: null, ocrLinha: null, traco: null }, motivo: 'x'
  })

  it('propõe a combinação ÚNICA que fecha o resumo exatamente; sem ela nada é proposto', () => {
    // camada perdeu um dígito em duas linhas (10,00→0,00 não, 40,00 lido 4,00): a imagem oferece o valor que fecha
    const linhas = [linha(1), linha(2, { valorReais: 4, leituraImagem: lei('4,00', '40,00', null) }), linha(3, { valorReais: 7, leituraImagem: lei('7,00', '70,00', '7,00') })]
    // declarado = 100 + 40 + 7 (a linha 3 fica como está: camada e leitura por linha concordam)
    expect(propostaDeFechamentoPorImagem(linhas, resumo(147))).toEqual({ tipo: 'unica', alteracoes: [{ registroId: 2, valorReais: 40 }] })
    expect(propostaDeFechamentoPorImagem(linhas, resumo(111))).toEqual({ tipo: 'ja-fecha' })
    expect(propostaDeFechamentoPorImagem(linhas, resumo(1000))).toEqual({ tipo: 'nenhuma' })
  })

  it('ambígua quando mais de uma combinação fecha; linha confirmada nunca entra; a proposta não altera as linhas recebidas', () => {
    const linhas = [linha(1, { valorReais: 10, leituraImagem: lei('10,00', '20,00', null) }), linha(2, { valorReais: 10, leituraImagem: lei('10,00', '20,00', null) })]
    expect(propostaDeFechamentoPorImagem(linhas, resumo(30))).toMatchObject({ tipo: 'ambigua', combinacoes: 2 })
    const confirmada = [linha(1, { valorReais: 10, leituraImagem: { ...lei('10,00', '20,00', null), situacao: 'confirmada' } })]
    expect(propostaDeFechamentoPorImagem(confirmada, resumo(20))).toEqual({ tipo: 'nenhuma' })
    expect(linhas[0]!.valorReais).toBe(10)
  })

  it('crédito/sinal: a leitura de imagem herda o sinal da linha extraída (módulo); mais linhas variáveis do que o limite não propõe nada', () => {
    const muitas = Array.from({ length: 61 }, (_, i) => linha(i + 1, { valorReais: 10, leituraImagem: lei('10,00', '20,00', '30,00') }))
    expect(propostaDeFechamentoPorImagem(muitas, resumo(1))).toEqual({ tipo: 'indisponivel' })
  })
})
