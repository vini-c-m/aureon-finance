import { describe, expect, it } from 'vitest'
import { classificarEvidenciasOcr, decidirCamposOcr, extrairVencimento } from '../../../../app/ingestion/itau-ocr/pipeline.js'
import type { EvidenciaCampoOcr, CampoEstruturalOcr } from '../../../../app/ingestion/itau-ocr/contrato.js'

function evidencia(campo: CampoEstruturalOcr, textoEscolhido: string | null, leituras: Array<[string, number]>): EvidenciaCampoOcr {
  return {
    campo,
    bbox: { x: 1, y: 2, largura: 3, altura: 4 },
    textoEscolhido,
    origem: 'ocr',
    motivoRetencao: null,
    leituras: leituras.map(([texto, confianca], indice) => ({ texto, confianca, variante: ['cinza-contraste', 'otsu', 'adaptativo'][indice] as 'cinza-contraste' }))
  }
}

const leit = (...itens: Array<[string, number]>) => itens.map(([texto, confianca], i) => ({ texto, confianca, variante: (['cinza-contraste', 'otsu', 'adaptativo'] as const)[i % 3]! }))

describe('data lida por OCR: resíduo de divisória e "1" do ícone (comprovados no corpus real)', () => {
  const escolher = (...itens: Array<[string, number]>) => decidirCamposOcr(leit(...itens), leit(['12,34', 90], ['12,34', 90]), leit(['LOJA', 80], ['LOJA', 80])).dataEscolhida

  it('remove o resíduo " /" e "/" final depois da data', () => {
    expect(escolher(['19/05 /', 92], ['19/05 /', 92])).toBe('19/05')
    expect(escolher(['31/01/', 80], ['31/01', 80])).toBe('31/01')
  })

  it('remove o "1" do ícone fundido à frente do dia (dia de 3 dígitos nunca é data válida)', () => {
    expect(escolher(['126/01', 80], ['126/01', 70])).toBe('26/01')
    expect(escolher(['130/01', 80], ['30/01', 58])).toBe('30/01')
  })

  it('NÃO completa dia de 1 dígito nem aceita dia/mês inválido após o ajuste', () => {
    expect(escolher(['1/02', 90], ['1/02', 90])).toBeNull() // poderia ser 01, 11 ou 21
    expect(escolher(['145/01', 90], ['145/01', 90])).toBeNull() // 45 nunca é dia
    expect(escolher(['112/13', 90], ['112/13', 90])).toBeNull() // mês 13
    expect(escolher(['4/01', 0], ['', 0], ['2/01', 51])).toBeNull()
  })

  it('leituras que discordam do dia continuam sem escolha concordante (classe C)', () => {
    const data = evidencia('data', '24/04', [['124/04', 58], ['14/04', 64]])
    const r = classificarEvidenciasOcr(data, evidencia('descricao', 'LOJA', [['LOJA', 75], ['LOJA', 70]]), evidencia('valor', '12,34', [['12,34', 95], ['12,34', 90]]))
    expect(r.classificacao).toBe('C')
  })
})

describe('vencimento lido por OCR', () => {
  it('aceita espaços ao redor das barras e rejeita data inexistente; sem rótulo não há vencimento', () => {
    expect(extrairVencimento('Vencimento: 01/03/2026')).toBe('2026-03-01')
    expect(extrairVencimento('Vencimento 01 / 03 / 2026')).toBe('2026-03-01')
    expect(extrairVencimento('vencimento em 31/02/2026')).toBeNull()
    expect(extrairVencimento('Previsão do próximo fechamento: 25/02/2026.')).toBeNull() // fechamento NÃO é vencimento
  })
})

describe('classificação conservadora A/B/C do OCR Itaú', () => {
  it('valor concordante com confiança residual (< 25) vai a C, nunca a B', () => {
    const r = classificarEvidenciasOcr(
      evidencia('data', '05/02', [['05/02', 90], ['05/02', 80]]),
      evidencia('descricao', 'LOJA TESTE', [['LOJA TESTE', 75], ['LOJA TESTE', 70]]),
      evidencia('valor', '-0,04', [['-0,04', 0], ['-0,04', 0]])
    )
    expect(r).toEqual({ classificacao: 'C', motivo: 'evidencia-insuficiente' })
  })

  it('só classifica A quando os três campos críticos concordam e atingem os pisos', () => {
    const resultado = classificarEvidenciasOcr(
      evidencia('data', '05/02', [['05/02', 90], ['05/02', 80]]),
      evidencia('descricao', 'LOJA TESTE', [['LOJA TESTE', 75], ['LOJA TESTE', 70]]),
      evidencia('valor', '12,34', [['12,34', 95], ['12,34', 90]])
    )
    expect(resultado).toEqual({ classificacao: 'A', motivo: null })
  })

  it('mantém em B uma reconstrução válida com ambiguidade crítica', () => {
    const resultado = classificarEvidenciasOcr(
      evidencia('data', '05/02', [['05/02', 90], ['05/02', 80]]),
      evidencia('descricao', 'LOJA TESTE', [['LOJA TESTE', 75], ['LOJA TESTE?', 70], ['LOJA TESTE.', 65]]),
      evidencia('valor', '12,34', [['12,34', 95], ['12,34', 90]])
    )
    expect(resultado).toEqual({ classificacao: 'B', motivo: 'ambiguidade-critica' })
  })

  it('retém em C campo ausente, leitura não concordante ou confiança residual', () => {
    const descricao = evidencia('descricao', 'LOJA TESTE', [['LOJA TESTE', 75], ['LOJA TESTE', 70]])
    const valor = evidencia('valor', '12,34', [['12,34', 95], ['12,34', 90]])
    expect(classificarEvidenciasOcr(evidencia('data', null, [['?', 0]]), descricao, valor).classificacao).toBe('C')
    expect(classificarEvidenciasOcr(evidencia('data', '05/02', [['05/02', 90], ['06/02', 90], ['07/02', 90]]), descricao, valor).classificacao).toBe('C')
    expect(classificarEvidenciasOcr(evidencia('data', '05/02', [['05/02', 20], ['05/02', 24]]), descricao, valor).classificacao).toBe('C')
  })
})
