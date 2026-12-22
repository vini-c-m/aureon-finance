/**
 * PDF sintético mínimo de fatura Itaú (sem criptografia de PDF; `abrirPdfComSenha` ignora a senha quando o PDF não está
 * protegido). Extraído de `tests/integration/processar-documento.test.ts` para reuso — nenhum dado real.
 */
export interface LinhaPdfSintetica {
  x: number
  y: number
  texto: string
}

function escaparTextoPdf(texto: string): string {
  return texto.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

/**
 * Gaps horizontais entre células da mesma linha precisam ser largos o
 * bastante (validado empiricamente) para que pdfjs-dist trate cada `Tj`
 * como um item de texto separado — gaps pequenos são fundidos num único
 * item pela heurística interna de "mesma corrida de texto" da biblioteca,
 * exatamente como acontece com espaço normal entre palavras.
 */
export function construirItauFaturaPdfSintetico(linhas: readonly LinhaPdfSintetica[]): Buffer {
  const operacoes = linhas
    .map((linha) => `1 0 0 1 ${linha.x} ${linha.y} Tm (${escaparTextoPdf(linha.texto)}) Tj`)
    .join('\n')
  const conteudo = `BT\n/F1 10 Tf\n${operacoes}\nET`
  const streamBytes = Buffer.from(conteudo, 'latin1')

  const objetos = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 900 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n',
    Buffer.concat([
      Buffer.from(`4 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n`, 'latin1'),
      streamBytes,
      Buffer.from('\nendstream\nendobj\n', 'latin1')
    ]),
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n'
  ]

  const cabecalho = Buffer.from('%PDF-1.4\n', 'latin1')
  const partes: Buffer[] = [cabecalho]
  const offsets: number[] = []
  let posicao = cabecalho.length

  for (const objeto of objetos) {
    offsets.push(posicao)
    const buffer = typeof objeto === 'string' ? Buffer.from(objeto, 'latin1') : objeto
    partes.push(buffer)
    posicao += buffer.length
  }

  const offsetXref = posicao
  const linhasXref = ['0000000000 65535 f \n', ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)]
  const xref = `xref\n0 ${objetos.length + 1}\n${linhasXref.join('')}trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${offsetXref}\n%%EOF`

  partes.push(Buffer.from(xref, 'latin1'))
  return Buffer.concat(partes)
}

