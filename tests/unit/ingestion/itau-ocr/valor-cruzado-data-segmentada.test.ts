import { describe, expect, it } from 'vitest'
import { createCanvas } from '@napi-rs/canvas'
import { classificarEvidenciasOcr, decidirCamposOcr, reconstruirValorSemVirgula } from '../../../../app/ingestion/itau-ocr/pipeline.js'
import { JANELA_DATA_PX, prepararDataSegmentada } from '../../../../app/ingestion/itau-ocr/preprocessamento.js'
import type { CampoEstruturalOcr, EvidenciaCampoOcr, LeituraCelulaOcr } from '../../../../app/ingestion/itau-ocr/contrato.js'

const leit = (texto: string, confianca = 90, variante: LeituraCelulaOcr['variante'] = 'cinza-contraste'): LeituraCelulaOcr => ({ texto, confianca, variante })

function evidencia(campo: CampoEstruturalOcr, textoEscolhido: string | null, leituras: LeituraCelulaOcr[], extra: Partial<EvidenciaCampoOcr> = {}): EvidenciaCampoOcr {
  return { campo, bbox: { x: 1, y: 2, largura: 3, altura: 4 }, textoEscolhido, origem: 'ocr', motivoRetencao: null, leituras, ...extra }
}
const dataOk = evidencia('data', '05/02', [leit('05/02', 90), leit('05/02', 85, 'otsu')])
const descricaoOk = evidencia('descricao', 'LOJA TESTE', [leit('LOJA TESTE', 80), leit('LOJA TESTE', 75, 'otsu')])

describe('valor sem vírgula: reconstrução com duas casas, sempre exigindo a leitura cruzada', () => {
  it('reconstrói só quando a leitura cruzada e a página coincidem nos mesmos dígitos', () => {
    expect(reconstruirValorSemVirgula([leit('12241'), leit('12241', 80, 'otsu')], leit('12241', 90, 'pdf-direto-200dpi'))).toEqual({ texto: '122,41', valor: 122.41, sinal: 'positivo' })
    expect(reconstruirValorSemVirgula([leit('24847')], leit('24847', 90, 'pdf-direto-200dpi'))?.valor).toBe(248.47)
    expect(reconstruirValorSemVirgula([leit('123456')], leit('123456', 90, 'pdf-direto-200dpi'))?.texto).toBe('1.234,56')
  })
  it('sem leitura cruzada, com dígitos diferentes entre as fontes ou com sinal: não reconstrói', () => {
    expect(reconstruirValorSemVirgula([leit('12241')], null)).toBeNull()
    expect(reconstruirValorSemVirgula([leit('12241')], leit('12341', 90, 'pdf-direto-200dpi'))).toBeNull()
    expect(reconstruirValorSemVirgula([leit('-12241')], leit('12241', 90, 'pdf-direto-200dpi'))).toBeNull()
    expect(reconstruirValorSemVirgula([leit('12')], leit('12', 90, 'pdf-direto-200dpi'))).toBeNull() // curto demais
    expect(reconstruirValorSemVirgula([leit('12,41')], leit('12241', 90, 'pdf-direto-200dpi'))).toBeNull() // a página já tem vírgula: não é o caso
  })
  it('valor reconstruído nunca passa de B, ainda que data e descrição sejam fortes', () => {
    const valor = evidencia('valor', '122,41', [leit('12241', 95), leit('12241', 95, 'otsu')], { reconstruido: 'virgula', leituraCruzada: leit('12241', 95, 'pdf-direto-200dpi') })
    expect(classificarEvidenciasOcr(dataOk, descricaoOk, valor)).toEqual({ classificacao: 'B', motivo: 'virgula-reconstruida' })
  })
  it('reconstrução com data sem concordância continua em C (a reconstrução não resgata linha fraca)', () => {
    const valor = evidencia('valor', '122,41', [leit('12241', 95), leit('12241', 95, 'otsu')], { reconstruido: 'virgula', leituraCruzada: leit('12241', 95, 'pdf-direto-200dpi') })
    const dataFraca = evidencia('data', '05/02', [leit('05/02', 90), leit('15/02', 85, 'otsu')])
    expect(classificarEvidenciasOcr(dataFraca, descricaoOk, valor).classificacao).toBe('C')
  })
})

describe('leitura cruzada do valor só REBAIXA', () => {
  const lidos = [leit('76,68', 95), leit('76,68', 95, 'otsu')]
  it('cruzada igual à escolha: classe preservada (A continua A)', () => {
    const valor = evidencia('valor', '76,68', lidos, { leituraCruzada: leit('76,68', 90, 'pdf-direto-200dpi') })
    expect(classificarEvidenciasOcr(dataOk, descricaoOk, valor).classificacao).toBe('A')
  })
  it('cruzada válida e diferente da escolha: no máximo B, com o motivo próprio — e a escolha NÃO é trocada', () => {
    const valor = evidencia('valor', '16,68', [leit('16,68', 95), leit('16,68', 95, 'otsu')], { leituraCruzada: leit('76,68', 90, 'pdf-direto-200dpi') })
    expect(classificarEvidenciasOcr(dataOk, descricaoOk, valor)).toEqual({ classificacao: 'B', motivo: 'valor-divergente-entre-leitores' })
    expect(valor.textoEscolhido).toBe('16,68')
  })
  it('cruzada ilegível (sem valor válido) não muda nada; e a cruzada nunca eleva uma linha C', () => {
    const valor = evidencia('valor', '76,68', lidos, { leituraCruzada: leit('', 0, 'pdf-direto-200dpi') })
    expect(classificarEvidenciasOcr(dataOk, descricaoOk, valor).classificacao).toBe('A')
    const dataDiscordante = evidencia('data', '05/02', [leit('05/02', 90), leit('06/02', 85, 'otsu')])
    const comCruzada = evidencia('valor', '76,68', lidos, { leituraCruzada: leit('76,68', 99, 'pdf-direto-200dpi') })
    expect(classificarEvidenciasOcr(dataDiscordante, descricaoOk, comCruzada).classificacao).toBe('C')
  })
})

describe('prepararDataSegmentada', () => {
  /** Página sintética: faixa de linha com um "ícone" colado e quatro "dígitos" (blocos 14×22) seguidos de folga e da descrição. */
  function pagina(): { png: Buffer; linha: { x: number; y: number; largura: number; altura: number } } {
    const canvas = createCanvas(900, 200)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, 900, 200)
    ctx.fillStyle = '#000'
    ctx.fillRect(40, 62, 26, 26) // ícone
    for (const x of [100, 120, 150, 170]) ctx.fillRect(x, 60, 14, 24) // dígitos da data
    for (const x of [300, 320, 340]) ctx.fillRect(x, 60, 14, 24) // descrição, depois da folga
    return { png: canvas.toBuffer('image/png'), linha: { x: 20, y: 50, largura: 800, altura: 70 } }
  }
  it('isola a data ancorada na borda direita: a descrição e a folga ficam de fora, ampliada 3× com borda', async () => {
    const { png, linha } = pagina()
    const r = await prepararDataSegmentada(png, linha, 'cinza-contraste')
    expect(r).not.toBeNull()
    const larguraData = 170 + 14 - 40 // do ícone ao fim do último dígito da data (a janela cobre até JANELA_DATA_PX)
    expect(JANELA_DATA_PX).toBe(77)
    expect(r!.largura).toBeLessThan((larguraData + 10) * 3 + 48)
    expect(r!.largura).toBeGreaterThan(40 * 3)
  })
  it('linha sem dígitos localizáveis devolve null (o chamador mantém o recorte antigo)', async () => {
    const canvas = createCanvas(900, 200)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, 900, 200)
    expect(await prepararDataSegmentada(canvas.toBuffer('image/png'), { x: 20, y: 50, largura: 800, altura: 70 }, 'cinza-contraste')).toBeNull()
  })
})

describe('Milhar lido com espaço e leitura cruzada já formatada', () => {
  it('a leitura cruzada bem formada ("3.763,10") sustenta a reconstrução da página sem vírgula ("376310"), só com os mesmos dígitos', () => {
    expect(reconstruirValorSemVirgula([leit('376310'), leit('376310', 80, 'otsu')], leit('3.763,10', 90, 'pdf-direto-200dpi'))).toEqual({ texto: '3.763,10', valor: 3763.1, sinal: 'positivo' })
    expect(reconstruirValorSemVirgula([leit('376310')], leit('3.763,11', 90, 'pdf-direto-200dpi'))).toBeNull() // dígitos diferentes
    expect(reconstruirValorSemVirgula([leit('376310')], leit('-3.763,10', 90, 'pdf-direto-200dpi'))).toBeNull() // nunca sustenta valor negativo
  })
  it('milhar com espaço ("1 720,72") é aceito no formato canônico; formato inválido continua rejeitado', () => {
    const valor = (leituras: LeituraCelulaOcr[]) => decidirCamposOcr([], leituras, []).valorMelhor
    expect(valor([leit('1 720,72'), leit('1 720,72', 80, 'otsu')])).toMatchObject({ texto: '1.720,72', valor: 1720.72, sinal: 'positivo' })
    expect(valor([leit('12 345,60'), leit('12.345,60', 80, 'otsu')])).toMatchObject({ texto: '12.345,60', valor: 12345.6 })
    expect(valor([leit('1 720,7'), leit('1 720,7', 80, 'otsu')])).toBeNull()
    expect(valor([leit('17 20,72x9'), leit('abc', 80, 'otsu')])).toBeNull()
  })
})
