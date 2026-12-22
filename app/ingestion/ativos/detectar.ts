import { COLUNAS_OBRIGATORIAS } from './estrutura.js'
import { detectarEstruturaAtivosOoxml } from './ooxml.js'

export interface DeteccaoAtivos {
  reconhecido: boolean
  motivo?: string
  variante?: 'html' | 'ooxml'
}

/**
 * Detecção por CONTEÚDO real — nunca pela extensão `.xls` do arquivo
 * (confirmadamente HTML, não OOXML/binário). Exige o marcador de tabela
 * HTML do Excel E as colunas mínimas comprovadas nos exemplares reais —
 * nunca aceita qualquer HTML solto como se fosse este formato.
 *
 * Saneamento pós-Fase 4 (evidência real: "Ativos titular A 30-04.xlsx")
 * confirmado por assinatura de bytes (PK\x03\x04, magic number de um
 * container ZIP/OOXML real) que ESSE exemplar não é o HTML disfarçado de
 * `.xls` — é um `.xlsx` genuíno, mesma tabela lógica (mesmas colunas
 * Ativo/Qtd/.../Setor, auditado), mas em outro container/codificação de
 * valor (números crus em vez de texto formatado em R$/%). É um formato
 * físico diferente. O roteamento distingue o container e, no OOXML, exige
 * a aba `Table` e as 13 colunas comprovadas; nunca decide por nome de
 * arquivo ou mês.
 */
export function detectarFormatoAtivos(bytes: Uint8Array): DeteccaoAtivos {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    const deteccaoOoxml = detectarEstruturaAtivosOoxml(bytes)
    return deteccaoOoxml.reconhecido
      ? { reconhecido: true, variante: 'ooxml' }
      : { reconhecido: false, motivo: deteccaoOoxml.motivo }
  }
  const texto = Buffer.from(bytes).toString('utf8')
  if (!texto.includes('<html') || !texto.includes('urn:schemas-microsoft-com:office:excel')) {
    return { reconhecido: false, motivo: 'não é um documento HTML exportado do Excel' }
  }
  const headerMatch = /<thead>\s*<tr>(.*?)<\/tr>\s*<\/thead>/s.exec(texto)
  if (!headerMatch) {
    return { reconhecido: false, motivo: 'cabeçalho de tabela ausente' }
  }
  const colunas = [...headerMatch[1]!.matchAll(/<th>(.*?)<\/th>/gs)].map((m) => m[1]!.trim())
  const faltando = COLUNAS_OBRIGATORIAS.filter((c) => !colunas.includes(c))
  if (faltando.length > 0) {
    return { reconhecido: false, motivo: `colunas obrigatórias ausentes: ${faltando.join(', ')}` }
  }
  return { reconhecido: true, variante: 'html' }
}
