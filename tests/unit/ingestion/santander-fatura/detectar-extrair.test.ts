import { describe, expect, it } from 'vitest'
import { detectarFormatoSantanderFatura } from '../../../../app/ingestion/santander-fatura/detectar.js'
import { extrairFaturaSantander } from '../../../../app/ingestion/santander-fatura/extrair.js'
import type { PaginaTextoPdf } from '../../../../app/ingestion/pdf-texto.js'

function pagina(linhas: Array<{ y: number; itens: Array<[number, string]> }>): PaginaTextoPdf {
  return {
    numero: 1,
    largura: 600,
    altura: 800,
    itens: linhas.flatMap((linha) => linha.itens.map(([x, texto]) => ({ x, y: linha.y, texto })))
  }
}

function documentoValido(): PaginaTextoPdf[] {
  return [
    pagina([
      { y: 760, itens: [[10, 'Santander']] },
      { y: 740, itens: [[10, 'Olá, PESSOA TESTE! Esta é a fatura do seu cartão']] },
      { y: 725, itens: [[10, 'UNIQUE VISA contendo compras e pagamentos realizados']] },
      { y: 700, itens: [[10, 'Detalhamento da Fatura']] },
      { y: 680, itens: [[10, 'Pagamento e Demais Créditos']] },
      { y: 665, itens: [[10, 'Compra'], [35, 'Data'], [52, 'Descrição'], [166, 'Parcela'], [219, 'R$'], [242, 'US$']] },
      { y: 650, itens: [[33, '05/03 PAGAMENTO DE FATURA-INTERNET'], [205, '-100,00']] },
      { y: 630, itens: [[10, 'Despesas']] },
      { y: 615, itens: [[10, 'Compra'], [35, 'Data'], [52, 'Descrição'], [166, 'Parcela'], [219, 'R$'], [242, 'US$']] },
      { y: 600, itens: [[33, '06/03 COMPRA TESTE'], [168, '02/03'], [205, '12345'], [245, '10,00']] },
      { y: 580, itens: [[10, 'Resumo da Fatura']] }
    ])
  ]
}

/** Documento sintético com resumo declarado coerente (compra 123,45 + pagamento 100,00) e, opcionalmente, linhas extras em Despesas. */
function documentoComResumo(extras: Array<{ y: number; itens: Array<[number, string]> }> = [], resumo = { brasil: '12345', pagamentos: '10000', creditos: '000' }): PaginaTextoPdf[] {
  const base = documentoValido()[0]!
  const resumoLinhas = [
    { y: 560, itens: [[10, 'Total Despesas/Débitos no Brasil'], [200, resumo.brasil]] as Array<[number, string]> },
    { y: 545, itens: [[10, 'Total Despesas/Débitos no Exterior'], [200, '000']] as Array<[number, string]> },
    { y: 530, itens: [[10, 'Total de pagamentos'], [200, resumo.pagamentos]] as Array<[number, string]> },
    { y: 515, itens: [[10, 'Total de créditos'], [200, resumo.creditos]] as Array<[number, string]> }
  ]
  const antesDoResumo = base.itens.filter((i) => i.y > 580 || i.texto !== 'Resumo da Fatura')
  const extrasItens = extras.flatMap((l) => l.itens.map(([x, texto]) => ({ x, y: l.y, texto })))
  const resumoItens = resumoLinhas.flatMap((l) => l.itens.map(([x, texto]) => ({ x, y: l.y, texto })))
  return [{ ...base, itens: [...antesDoResumo, ...extrasItens, { x: 10, y: 580, texto: 'Resumo da Fatura' }, ...resumoItens] }]
}

describe('Santander fatura — sinal, ícone fundido e janela da célula R$ (correção da fatura Master de fevereiro)', () => {
  const bytes = new TextEncoder().encode('pdf-sintetico-sinal')

  it('controle: resumo declarado coerente reconcilia de forma exata', () => {
    expect(extrairFaturaSantander(bytes, documentoComResumo()).documento.reconciliacaoLancamentos).toBe('exata')
  })

  it('linha com ícone fundido à data (item em x<20, prefixo ") —" com dígito) é extraída — nunca ignorada em silêncio', () => {
    const r = extrairFaturaSantander(bytes, documentoComResumo([{ y: 595, itens: [[17, '7) — 07/03 LOJA ICONE'], [205, '5000']] }], { brasil: '17345', pagamentos: '10000', creditos: '000' }))
    expect(r.registros).toHaveLength(3)
    expect(r.registros[2]).toMatchObject({ natureza: 'compra', dataOriginal: '07/03', descricaoOriginal: 'LOJA ICONE', valorReais: 50 })
    expect(r.documento.reconciliacaoLancamentos).toBe('exata') // o travessão do ÍCONE não é sinal: o valor segue positivo
  })

  it('célula R$ iniciando em x≈184,6 (abaixo do limite antigo de 185) é lida', () => {
    const r = extrairFaturaSantander(bytes, documentoComResumo([{ y: 595, itens: [[30, '07/03 LOJA BORDA'], [184.6, '2500']] }], { brasil: '14845', pagamentos: '10000', creditos: '000' }))
    expect(r.registros.find((x) => x.descricaoOriginal === 'LOJA BORDA')).toMatchObject({ natureza: 'compra', valorReais: 25 })
    expect(r.documento.reconciliacaoLancamentos).toBe('exata')
  })

  it('sinal de menos Unicode (U+2212) e travessão COLADO ao número são sinais negativos (crédito não classificado)', () => {
    const r = extrairFaturaSantander(bytes, documentoComResumo([
      { y: 596, itens: [[33, '08/03 ESTORNO UM'], [205, '−5000']] },
      { y: 594, itens: [[33, '09/03 ESTORNO DOIS'], [205, '—3000']] },
      { y: 592, itens: [[33, '09/03 ESTORNO TRES'], [205, '–2000']] }
    ]))
    const creditos = r.registros.filter((x) => x.natureza === 'credito-nao-classificado')
    expect(creditos.map((c) => c.valorReais).sort((a, b) => a - b)).toEqual([-50, -30, -20])
  })

  it('travessão SEPARADO do valor não prova sinal: o módulo é lido, nada vira crédito e a reconciliação nunca é "exata" (documento retido)', () => {
    const r = extrairFaturaSantander(bytes, documentoComResumo([{ y: 595, itens: [[30, '07/03 LOJA AMBIGUA'], [185, '— 1.125,00']] }], { brasil: '135595', pagamentos: '10000', creditos: '000' }))
    const ambigua = r.registros.find((x) => x.descricaoOriginal === 'LOJA AMBIGUA')!
    expect(ambigua).toMatchObject({ natureza: 'compra', valorReais: 1125 })
    // Os totais declarados fecham EXATAMENTE (123,45 + 1.125,00 = 1.248,45), mas o sinal da linha não é provado: fica divergente.
    expect(r.documento.reconciliacaoLancamentos).toBe('divergente')
  })

  it('travessão como item próprio logo antes do valor também mantém a reconciliação divergente', () => {
    const r = extrairFaturaSantander(bytes, documentoComResumo([{ y: 595, itens: [[30, '07/03 LOJA ITEM TRAVESSAO'], [184, '—'], [197, '3.000,00']] }], { brasil: '312345', pagamentos: '10000', creditos: '000' }))
    expect(r.registros.find((x) => x.descricaoOriginal === 'LOJA ITEM TRAVESSAO')).toMatchObject({ natureza: 'compra', valorReais: 3000 })
    expect(r.documento.reconciliacaoLancamentos).toBe('divergente')
  })
})

describe('Santander fatura — detector e parser', () => {
  it('exige a combinação estrutural completa e rejeita palavras genéricas', () => {
    expect(detectarFormatoSantanderFatura(documentoValido()).reconhecido).toBe(true)
    expect(detectarFormatoSantanderFatura([pagina([{ y: 10, itens: [[10, 'Santander fatura cartão']] }])]).reconhecido).toBe(false)
  })

  it('rejeita explicitamente o banner do extrato Santander', () => {
    const paginas = documentoValido()
    paginas[0]!.itens.push({ x: 10, y: 790, texto: 'EXTRATO CONSOLIDADO INTELIGENTE' })
    expect(detectarFormatoSantanderFatura(paginas).reconhecido).toBe(false)
  })

  it('separa pagamento, compra parcelada e internacional; normaliza moeda sem separador apenas dentro da coluna R$', () => {
    const resultado = extrairFaturaSantander(new TextEncoder().encode('pdf-sintetico'), documentoValido())
    expect(resultado.registros).toHaveLength(2)
    expect(resultado.registros[0]).toMatchObject({ natureza: 'pagamento', dataOriginal: '05/03' })
    expect(resultado.registros[1]).toMatchObject({
      natureza: 'compra',
      dataOriginal: '06/03',
      valorReais: 123.45,
      valorDolares: 10,
      internacional: true,
      parcela: { parcelaAtual: 2, totalParcelas: 3, textoOriginal: '02/03' }
    })
  })
})
