import { describe, expect, it } from 'vitest'
import { lerPdfSemSenha } from '../../../../app/ingestion/pdf-texto'
import { extrairFaturaSantander } from '../../../../app/ingestion/santander-fatura/extrair'
import {
  MAX_LINHAS_COM_ALTERNATIVA,
  aplicarProvaDeCartao,
  cartaoSemProva,
  chaveDeProvenancia,
  provarBlocoDeCartao
} from '../../../../app/ingestion/santander-fatura/prova-cartao'
import type { BlocoDeCartaoSantander, RegistroExtraidoFaturaSantander } from '../../../../app/domain/registro-extraido'
import { CARTAO_A, CARTAO_B, construirFaturaSantanderRevisao, type OpcoesFaturaSinteticaRevisao } from './fatura-sintetica-revisao'

let seq = 0
function linha(valorReais: number, extra: Partial<RegistroExtraidoFaturaSantander> = {}): RegistroExtraidoFaturaSantander {
  seq++
  return {
    documentoFisicoId: 'doc',
    provenancia: { pagina: 1, coluna: 'esquerda', indiceLinha: seq },
    natureza: 'compra',
    secaoOriginal: 'despesas',
    titularObservado: 'TITULAR A',
    cartaoObservado: CARTAO_A,
    cartaoPorOrdemDeLeitura: CARTAO_B,
    titularPorOrdemDeLeitura: 'TITULAR B',
    produtoObservado: null,
    dataOriginal: '01/03',
    descricaoOriginal: `LOJA ${seq}`,
    parcela: null,
    valorReais,
    valorDolares: null,
    internacional: false,
    textoValorReaisOriginal: String(valorReais),
    textoValorDolaresOriginal: null,
    ...extra
  }
}
const incerta = (valorReais: number, alternativas: string[]): RegistroExtraidoFaturaSantander =>
  linha(valorReais, {
    leituraImagem: {
      situacao: 'incerta',
      camada: { data: '01/03', valor: alternativas[0] ?? null },
      ocrColuna: { data: '01/03', valor: alternativas[1] ?? null },
      ocrLinha: { data: '01/03', valor: alternativas[2] ?? null },
      sinal: 'positivo',
      verificacaoSinal: { ocrColuna: false, ocrLinha: false, traco: false },
      motivo: 'teste'
    }
  })
const bloco = (linhas: RegistroExtraidoFaturaSantander[], subtotalCentavos: number | null): BlocoDeCartaoSantander => ({ linhas: linhas.map((l) => chaveDeProvenancia(l.provenancia)), subtotalCentavos })

describe('provarBlocoDeCartao — o VALOR TOTAL impresso prova (ou não) que as linhas do cartão são exatamente as lidas', () => {
  it('sem subtotal impresso legível não há prova', () => {
    expect(provarBlocoDeCartao([linha(10), linha(20)], null)).toBe('ausente')
  })

  it('camada de texto: a soma tem de ser IGUAL ao subtotal', () => {
    expect(provarBlocoDeCartao([linha(10), linha(20.5)], 3050)).toBe('conferido')
    expect(provarBlocoDeCartao([linha(10), linha(20.5)], 3051)).toBe('divergente') // um centavo basta para não provar
    expect(provarBlocoDeCartao([linha(10)], 3050)).toBe('divergente') // linha perdida
  })

  it('o sinal não importa: o banco soma em módulo as linhas do bloco', () => {
    expect(provarBlocoDeCartao([linha(-10), linha(20)], 3000)).toBe('conferido')
  })

  it('linha incerta: vale UMA única combinação das leituras candidatas que feche o subtotal', () => {
    // 22 (camada) ou 441,22 (as duas leituras de imagem): só com 441,22 a soma fecha.
    const l = incerta(0.22, ['0,22', '441,22', '441,22'])
    expect(provarBlocoDeCartao([linha(1102.4), l], 110240 + 44122)).toBe('conferido')
    expect(provarBlocoDeCartao([linha(1102.4), l], 110240 + 22)).toBe('conferido') // a própria leitura vigente também é candidata
    expect(provarBlocoDeCartao([linha(1102.4), l], 110240 + 999)).toBe('divergente') // nenhuma combinação fecha
  })

  it('duas combinações que fecham o mesmo subtotal = ambíguo = sem prova', () => {
    const a = incerta(1, ['1,00', '2,00'])
    const b = incerta(2, ['2,00', '1,00'])
    expect(provarBlocoDeCartao([a, b], 300)).toBe('divergente') // (1+2) e (2+1) fecham: não é única
  })

  it('linha confirmada pela imagem não oferece alternativas', () => {
    const confirmada = linha(10, { leituraImagem: { situacao: 'confirmada', camada: { data: null, valor: '10,00' }, ocrColuna: { data: null, valor: '99,00' }, ocrLinha: null, sinal: 'positivo', verificacaoSinal: { ocrColuna: false, ocrLinha: false, traco: false }, motivo: 'x' } })
    expect(provarBlocoDeCartao([confirmada], 1000)).toBe('conferido')
    expect(provarBlocoDeCartao([confirmada], 9900)).toBe('divergente')
  })

  it('espaço de combinações grande demais não vale como prova (poderia fechar por coincidência)', () => {
    const muitas = Array.from({ length: MAX_LINHAS_COM_ALTERNATIVA + 1 }, (_, i) => incerta(i + 1, [`${i + 1},00`, `${i + 2},00`]))
    const alvo = muitas.reduce((s, l) => s + Math.round(l.valorReais * 100), 0)
    expect(provarBlocoDeCartao(muitas, alvo)).toBe('divergente')
  })
})

describe('aplicarProvaDeCartao — a ordem de leitura só vira atribuição onde o subtotal a prova', () => {
  it('bloco conferido: o cartão/titular passam a ser os da ordem de leitura e o que a coluna diria fica auditável', () => {
    const a = linha(10)
    const b = linha(20, { cartaoObservado: CARTAO_B, titularObservado: 'TITULAR B' }) // coluna = ordem: nada muda
    const [ra, rb] = aplicarProvaDeCartao([a, b], [bloco([a, b], 3000)])
    expect(ra).toMatchObject({ subtotalDoCartao: 'conferido', cartaoObservado: CARTAO_B, titularObservado: 'TITULAR B', cartaoPorColuna: CARTAO_A, titularPorColuna: 'TITULAR A' })
    expect(rb).toMatchObject({ subtotalDoCartao: 'conferido', cartaoObservado: CARTAO_B })
    expect(rb).not.toHaveProperty('cartaoPorColuna')
    expect(cartaoSemProva(ra!)).toBe(false)
  })

  it('bloco que não fecha: a coluna continua sendo a atribuição, a ordem é só sugestão — e a linha segue duvidosa', () => {
    const a = linha(10)
    const [ra] = aplicarProvaDeCartao([a], [bloco([a], 9999)])
    expect(ra).toMatchObject({ subtotalDoCartao: 'divergente', cartaoObservado: CARTAO_A, cartaoPorOrdemDeLeitura: CARTAO_B })
    expect(ra).not.toHaveProperty('cartaoPorColuna')
    expect(cartaoSemProva(ra!)).toBe(true)
  })

  it('pagamento/crédito nunca é "duvidoso": não vira fato financeiro', () => {
    expect(cartaoSemProva({ natureza: 'pagamento', cartaoObservado: CARTAO_A, cartaoPorOrdemDeLeitura: CARTAO_B })).toBe(false)
    expect(cartaoSemProva({ natureza: 'credito-nao-classificado', cartaoObservado: CARTAO_A, cartaoPorOrdemDeLeitura: CARTAO_B })).toBe(false)
  })

  it('monotônica: repetir não desfaz nem reescreve a prova (idempotente)', () => {
    const a = linha(10)
    const b = linha(20)
    const blocos = [bloco([a, b], 3000)]
    const uma = aplicarProvaDeCartao([a, b], blocos)
    const duas = aplicarProvaDeCartao(uma, blocos)
    expect(duas).toEqual(uma)
    // Mesmo que as leituras mudassem depois (soma não fecha mais), um bloco já conferido continua conferido.
    const alterada = uma.map((r) => ({ ...r, valorReais: r.valorReais + 1 }))
    expect(aplicarProvaDeCartao(alterada, blocos).every((r) => r.subtotalDoCartao === 'conferido')).toBe(true)
  })

  it('linha vista só na imagem (sem proveniência de texto) não entra no bloco nem recebe prova', () => {
    const a = linha(10)
    const soImagem = linha(5, { provenancia: { pagina: 1, coluna: 'esquerda', indiceLinha: 0, regiaoImagem: { y0: 1, y1: 2 } } })
    const [ra, rs] = aplicarProvaDeCartao([a, soImagem], [bloco([a], 1000)])
    expect(ra!.subtotalDoCartao).toBe('conferido')
    expect(rs).toEqual(soImagem)
  })

  it('o titular acompanha o cartão e nunca é inferido: sem titular por ordem, mantém o extraído', () => {
    const a = linha(10, { titularPorOrdemDeLeitura: undefined })
    const [ra] = aplicarProvaDeCartao([a], [bloco([a], 1000)])
    expect(ra).toMatchObject({ cartaoObservado: CARTAO_B, titularObservado: 'TITULAR A' })
  })
})

describe('extração de uma fatura (sintética) com o VALOR TOTAL de cada cartão impresso', () => {
  async function extrair(opcoes: OpcoesFaturaSinteticaRevisao) {
    const bytes = construirFaturaSantanderRevisao(opcoes)
    const leitura = await lerPdfSemSenha(bytes)
    if (!leitura.aberto) throw new Error('fatura sintética deveria abrir')
    return extrairFaturaSantander(bytes, leitura.paginas)
  }
  const doCartao = (r: Awaited<ReturnType<typeof extrair>>, descricao: string) => r.registros.find((x) => x.descricaoOriginal.includes(descricao))!

  it('a continuação na coluna direita pertence ao cartão em que a esquerda terminou: provada, vira a atribuição e a fatura concilia', async () => {
    const r = await extrair({ valorLojaDois: '250,00' })
    expect(r.documento.reconciliacaoLancamentos).toBe('exata')
    const tres = doCartao(r, 'LOJA TRES')
    expect(tres).toMatchObject({ cartaoObservado: CARTAO_B, subtotalDoCartao: 'conferido', cartaoPorColuna: CARTAO_A })
    expect(tres).not.toHaveProperty('cartaoPorOrdemDeLeitura') // documento exato: a sugestão não é anexada
    expect(doCartao(r, 'LOJA UM')).toMatchObject({ cartaoObservado: CARTAO_A, subtotalDoCartao: 'conferido' })
    expect(doCartao(r, 'LOJA UM')).not.toHaveProperty('cartaoPorColuna') // coluna já coincidia: nada a corrigir
    expect(doCartao(r, 'PAGAMENTO').subtotalDoCartao).toBeUndefined() // créditos ficam fora do subtotal
  })

  it('dígito perdido na camada de texto: o subtotal não fecha (sem prova), mas o cartão NÃO bloqueia — vale a ordem de leitura, com aviso e a coluna auditável', async () => {
    const r = await extrair({ valorLojaDois: '25,00' })
    expect(r.documento.reconciliacaoLancamentos).toBe('divergente') // o valor perdido é a divergência real
    expect(doCartao(r, 'LOJA TRES')).toMatchObject({ cartaoObservado: CARTAO_B, cartaoPorColuna: CARTAO_A, cartaoPorOrdemDeLeitura: CARTAO_B, subtotalDoCartao: 'divergente', cartaoNaoConferido: true })
  })

  it('totais fecham mas o banco não imprime subtotais: o documento é exato (valores comprovados); o cartão segue a ordem de leitura com aviso informativo', async () => {
    const r = await extrair({ valorLojaDois: '250,00', semSubtotais: true })
    expect(r.documento.reconciliacaoLancamentos).toBe('exata')
    expect(doCartao(r, 'LOJA TRES')).toMatchObject({ cartaoObservado: CARTAO_B, cartaoPorColuna: CARTAO_A, cartaoNaoConferido: true })
    expect(doCartao(r, 'LOJA TRES').subtotalDoCartao).toBe('ausente')
    expect(doCartao(r, 'LOJA UM')).not.toHaveProperty('cartaoNaoConferido')
  })

  it('bytes iguais, extração igual (determinística)', async () => {
    expect(await extrair({ valorLojaDois: '250,00' })).toEqual(await extrair({ valorLojaDois: '250,00' }))
  })
})
