import { describe, expect, it, vi } from 'vitest'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { lerCelula } from '../../../../app/ingestion/itau-ocr/pipeline.js'
import { detectarIconeNaFaixa, prepararCelula } from '../../../../app/ingestion/itau-ocr/preprocessamento.js'

function paginaSintetica(): Buffer {
  const canvas = createCanvas(240, 90)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#000'
  ctx.fillRect(8, 15, 45, 40)
  ctx.fillRect(92, 20, 35, 25)
  return canvas.toBuffer('image/png')
}

describe('pré-processamento OCR', () => {
  it('aplica padding, upscale 2x monetário e variantes sem depender de rede', async () => {
    const pagina = paginaSintetica()
    const cinza = await prepararCelula(pagina, { x: 80, y: 10, largura: 50, altura: 40 }, 'cinza-contraste', { padding: 12, upscale: 2 })
    const otsu = await prepararCelula(pagina, { x: 80, y: 10, largura: 50, altura: 40 }, 'otsu', { padding: 12 })
    const adaptativo = await prepararCelula(pagina, { x: 80, y: 10, largura: 50, altura: 40 }, 'adaptativo', { padding: 12 })
    expect(cinza).toMatchObject({ largura: 148, altura: 128 })
    await expect(loadImage(otsu.png)).resolves.toMatchObject({ width: 74, height: 64 })
    await expect(loadImage(adaptativo.png)).resolves.toMatchObject({ width: 74, height: 64 })
  })

  it('detecta tinta na faixa reservada e remove fisicamente o ícone, preservando a data', async () => {
    await expect(detectarIconeNaFaixa(paginaSintetica(), { x: 0, y: 10, largura: 145, altura: 40 })).resolves.toBe(true)
    const preparada = await prepararCelula(paginaSintetica(), { x: 0, y: 10, largura: 145, altura: 40 }, 'cinza-contraste', { padding: 12, removerIcone: true })
    const imagem = await loadImage(preparada.png)
    const ctx = createCanvas(imagem.width, imagem.height).getContext('2d')
    ctx.drawImage(imagem, 0, 0)
    const pixels = ctx.getImageData(0, 0, imagem.width, imagem.height).data
    const tom = (x: number, y: number) => pixels[(y * imagem.width + x) * 4]
    expect(tom(20, 25)).toBe(255)
    expect(tom(100, 25)).toBeLessThan(100)
  })

  it('faz no máximo três leituras e para depois de duas concordantes', async () => {
    const reconhecer = vi.fn()
      .mockResolvedValueOnce({ texto: '05/02', confianca: 90, linhas: [] })
      .mockResolvedValueOnce({ texto: '06/02', confianca: 90, linhas: [] })
      .mockResolvedValueOnce({ texto: '07/02', confianca: 90, linhas: [] })
    const leituras = await lerCelula({ reconhecer }, paginaSintetica(), { x: 80, y: 10, largura: 50, altura: 40 }, 'data', () => true)
    expect(leituras).toHaveLength(3)
    expect(reconhecer).toHaveBeenCalledTimes(3)

    reconhecer.mockReset().mockResolvedValue({ texto: '05/02', confianca: 90, linhas: [] })
    const concordantes = await lerCelula({ reconhecer }, paginaSintetica(), { x: 80, y: 10, largura: 50, altura: 40 }, 'data', () => false)
    expect(concordantes).toHaveLength(2)
    expect(reconhecer).toHaveBeenCalledTimes(2)
  })
})
