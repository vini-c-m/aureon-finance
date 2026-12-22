import type { PaginaTextoPdf } from '../pdf-texto.js'
import { normalizarTextoSantanderFatura } from './estrutura.js'

export type ResultadoDeteccaoSantanderFatura = { reconhecido: true } | { reconhecido: false; motivo: string }

/**
 * Assinatura estrita da fatura Santander. Exige marca, abertura da fatura,
 * duas seções documentais e o cabeçalho específico da tabela. Palavras
 * genéricas isoladas não bastam e o banner do extrato é exclusão explícita.
 */
export function detectarFormatoSantanderFatura(paginas: readonly PaginaTextoPdf[]): ResultadoDeteccaoSantanderFatura {
  if (paginas.length === 0) return { reconhecido: false, motivo: 'PDF sem páginas' }
  const textos = paginas.flatMap((pagina) => pagina.itens.map((item) => normalizarTextoSantanderFatura(item.texto)))
  const textoCompleto = textos.join(' ')
  if (textoCompleto.replace(/\s+/g, '').includes('extratoconsolidadointeligente')) {
    return { reconhecido: false, motivo: 'documento é extrato Santander, não fatura' }
  }

  const evidencias = [
    textos.some((t) => t.includes('santander')),
    textoCompleto.includes('esta e a fatura do seu cartao'),
    textoCompleto.includes('detalhamento da fatura'),
    textoCompleto.includes('resumo da fatura'),
    textoCompleto.includes('pagamento e demais creditos'),
    textoCompleto.includes('compra data descricao parcela') && textoCompleto.includes('r$') && textoCompleto.includes('us$')
  ]
  return evidencias.every(Boolean)
    ? { reconhecido: true }
    : { reconhecido: false, motivo: 'evidência estrutural insuficiente para fatura Santander' }
}
