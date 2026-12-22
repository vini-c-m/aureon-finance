export function construirPdfA4Sintetico(conteudo = ''): Buffer {
  const stream = Buffer.from(conteudo, 'latin1')
  const objetos: Array<string | Buffer> = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n',
    Buffer.concat([Buffer.from(`4 0 obj\n<< /Length ${stream.length} >>\nstream\n`, 'latin1'), stream, Buffer.from('\nendstream\nendobj\n', 'latin1')]),
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n'
  ]
  const cabecalho = Buffer.from('%PDF-1.4\n', 'latin1')
  const partes: Buffer[] = [cabecalho]
  const offsets: number[] = []
  let posicao = cabecalho.length
  for (const objeto of objetos) {
    offsets.push(posicao)
    const parte = typeof objeto === 'string' ? Buffer.from(objeto, 'latin1') : objeto
    partes.push(parte)
    posicao += parte.length
  }
  const xref = `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${posicao}\n%%EOF`
  partes.push(Buffer.from(xref, 'latin1'))
  return Buffer.concat(partes)
}

/** Página A4 coberta por uma imagem (1×1 cinza escalada) e texto INVISÍVEL por cima (modo 3), como um escaneado com camada OCR; `visivel` desenha também texto normal. */
export function pdfA4TextoSobreImagem(opcoes: { visivel?: boolean; imagemPequena?: boolean; camadaTexto?: string } = {}): Buffer {
  const escala = opcoes.imagemPequena ? '100 0 0 100 0 0' : '595 0 0 842 0 0'
  const camada = opcoes.camadaTexto ?? `BT 3 Tr /F1 12 Tf 1 0 0 1 50 790 Tm (TOTAL FICTICIO 123,45) Tj ET${opcoes.visivel ? '\nBT 0 Tr /F1 12 Tf 1 0 0 1 50 700 Tm (TEXTO VISIVEL) Tj ET' : ''}`
  const conteudo = Buffer.from(`q ${escala} cm /Im0 Do Q\n${camada}`, 'latin1')
  const imagem = Buffer.from([0x80])
  const objetos: Buffer[] = [
    Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'latin1'),
    Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n', 'latin1'),
    Buffer.from('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> /XObject << /Im0 6 0 R >> >> /Contents 4 0 R >>\nendobj\n', 'latin1'),
    Buffer.concat([Buffer.from(`4 0 obj\n<< /Length ${conteudo.length} >>\nstream\n`, 'latin1'), conteudo, Buffer.from('\nendstream\nendobj\n', 'latin1')]),
    Buffer.from('5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n', 'latin1'),
    Buffer.concat([Buffer.from(`6 0 obj\n<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${imagem.length} >>\nstream\n`, 'latin1'), imagem, Buffer.from('\nendstream\nendobj\n', 'latin1')])
  ]
  const cabecalho = Buffer.from('%PDF-1.4\n', 'latin1')
  const partes: Buffer[] = [cabecalho]
  const offsets: number[] = []
  let posicao = cabecalho.length
  for (const o of objetos) { offsets.push(posicao); partes.push(o); posicao += o.length }
  partes.push(Buffer.from(`xref\n0 7\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${posicao}\n%%EOF`, 'latin1'))
  return Buffer.concat(partes)
}

export function pdfA4Textual(texto = 'DOCUMENTO TEXTUAL SINTETICO'): Buffer {
  return construirPdfA4Sintetico(`BT\n/F1 12 Tf\n1 0 0 1 50 790 Tm (${texto}) Tj\nET`)
}

export function pdfA4RasterNaoVazio(): Buffer {
  return construirPdfA4Sintetico('0 0 0 rg\n50 700 300 20 re\nf')
}
