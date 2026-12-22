import { existsSync } from 'node:fs'
import { createCanvas, GlobalFonts } from '@napi-rs/canvas'

/**
 * PDF A4 RASTER (só imagem, nenhum texto) 100% sintético, com o layout estrutural de uma fatura de cartão Itaú: duas colunas, seção
 * "Lançamentos: compras e saques", linhas data | descrição | valor entre réguas horizontais e "Total dos lançamentos atuais".
 * Estabelecimentos e valores fictícios; nenhum documento real. A leitura OCR (tesseract local) é deliberadamente imperfeita —
 * é o que torna a REVISÃO ASSISTIDA obrigatória (as linhas chegam como classe C e só viram fato depois da decisão humana).
 * Usa a fonte Arial do sistema (Windows): sem ela o teste deve ficar em skip explícito (`ARIAL_DISPONIVEL`).
 */
const ARIAL = 'C:/Windows/Fonts/arial.ttf'
const ARIAL_BOLD = 'C:/Windows/Fonts/arialbd.ttf'
export const ARIAL_DISPONIVEL = existsSync(ARIAL) && existsSync(ARIAL_BOLD)

export const LINHAS_FATURA_ITAU_RASTER = {
  esquerda: [
    ['05/03', 'LOJA TESTE SINTETICA', '123,45'],
    ['07/03', 'MERCADO FICTICIO', '89,90'],
    ['09/03', 'POSTO EXEMPLO', '210,00']
  ],
  direita: [
    ['11/03', 'FARMACIA EXEMPLO', '45,60'],
    ['12/03', 'RESTAURANTE TESTE', '132,10']
  ]
} as const
export const TOTAL_FATURA_ITAU_RASTER_CENTAVOS = 60105
export const VENCIMENTO_FATURA_ITAU_RASTER = '2026-03-10'

export function construirFaturaItauRasterSintetica(): Buffer {
  if (!ARIAL_DISPONIVEL) throw new Error('fonte Arial do sistema indisponível')
  GlobalFonts.registerFromPath(ARIAL, 'ArialSint')
  GlobalFonts.registerFromPath(ARIAL_BOLD, 'ArialSintBold')
  const W = 2480
  const H = 3508
  const canvas = createCanvas(W, H)
  const g = canvas.getContext('2d')
  g.fillStyle = '#ffffff'
  g.fillRect(0, 0, W, H)
  g.fillStyle = '#000000'
  g.textBaseline = 'alphabetic'
  g.font = '64px ArialSintBold'
  g.fillText('Banco Itaú', 600, 330)
  g.font = '76px ArialSintBold'
  g.fillText('Vencimento: 10/03/2026', 600, 450)

  const colunas = [
    { x: 600, w: 840 },
    { x: 1480, w: 840 }
  ]
  g.font = '44px ArialSintBold'
  g.fillText('Lançamentos: compras e saques', colunas[0]!.x, 600)

  const regua = (col: { x: number; w: number }, y: number) => {
    g.fillStyle = '#999999'
    g.fillRect(col.x - 30, y, col.w + 30, 2)
    g.fillStyle = '#000000'
  }
  const linha = (col: { x: number; w: number }, yRegua: number, [data, desc, valor]: readonly string[]) => {
    g.font = '44px ArialSint'
    const base = yRegua + 52
    g.fillText(data!, col.x + 80, base)
    g.fillText(desc!, col.x + 160, base)
    g.fillText(valor!, col.x + col.w - 20 - g.measureText(valor!).width, base)
  }
  ;(['esquerda', 'direita'] as const).forEach((lado, i) => {
    const col = colunas[i]!
    let y = 690
    regua(col, y)
    for (const l of LINHAS_FATURA_ITAU_RASTER[lado]) {
      linha(col, y, l)
      y += 75
      regua(col, y)
    }
  })

  g.font = '40px ArialSintBold'
  const total = '601,05'
  g.fillText('Total dos lançamentos atuais', colunas[1]!.x, 1150)
  g.fillText(total, colunas[1]!.x + colunas[1]!.w - 20 - g.measureText(total).width, 1150)

  const jpeg = canvas.toBuffer('image/jpeg', 92)
  const objetos: Buffer[] = []
  const add = (b: string | Buffer) => objetos.push(Buffer.isBuffer(b) ? b : Buffer.from(b, 'latin1'))
  add('<< /Type /Catalog /Pages 2 0 R >>')
  add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>')
  const conteudo = 'q 595 0 0 842 0 0 cm /Im0 Do Q'
  add(`<< /Length ${conteudo.length} >>\nstream\n${conteudo}\nendstream`)
  add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, 'latin1'), jpeg, Buffer.from('\nendstream', 'latin1')]))
  const partes: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')]
  const offsets: number[] = []
  let pos = partes[0]!.length
  objetos.forEach((o, i) => {
    offsets.push(pos)
    const p = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), o, Buffer.from('\nendobj\n', 'latin1')])
    partes.push(p)
    pos += p.length
  })
  let xref = `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`
  for (const o of offsets) xref += `${String(o).padStart(10, '0')} 00000 n \n`
  partes.push(Buffer.from(`${xref}trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${pos}\n%%EOF\n`, 'latin1'))
  return Buffer.concat(partes)
}
