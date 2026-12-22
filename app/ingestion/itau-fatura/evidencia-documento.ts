import type { ConferenciaLancamentosItau, EvidenciaDocumentoFaturaItau } from '../../domain/registro-extraido.js'
import type { PaginaTexto } from './pdf-texto.js'

/**
 * Evidência de nível documento da fatura Itaú: total, vencimento e pagamento da fatura anterior, lidos do resumo impresso na primeira página.
 * Só linhas com o rótulo literal do emissor; valor ou data que apareça duas vezes com conteúdo DIFERENTE vira `null` (ambíguo) — nunca se escolhe um.
 */
const DINHEIRO = /(\d{1,3}(?:\.\d{3})*,\d{2})/.source
const RE_TOTAL_FATURA = new RegExp(String.raw`^(?:=\s*)?total desta fatura\s+${DINHEIRO}$`, 'i')
const RE_TOTAL_ANTERIOR = new RegExp(String.raw`^total da fatura anterior\s+${DINHEIRO}$`, 'i')
const RE_PAGAMENTO = new RegExp(String.raw`^pagamento efetuado em (\d{2})/(\d{2})/(\d{4})\s*-\s*${DINHEIRO}$`, 'i')
const RE_VENCIMENTO = /^vencimento:\s*(\d{2})\/(\d{2})\/(\d{4})$/i

export function centavosDeTextoBr(texto: string): number {
  return Math.round(Number(texto.replace(/\./g, '').replace(',', '.')) * 100)
}

function unico<T>(valores: readonly T[]): T | null {
  if (valores.length === 0) return null
  const chaves = new Set(valores.map((v) => JSON.stringify(v)))
  return chaves.size === 1 ? valores[0]! : null
}

export function extrairEvidenciaDocumentoItau(paginas: readonly PaginaTexto[]): EvidenciaDocumentoFaturaItau {
  const totais: number[] = []
  const anteriores: number[] = []
  const pagamentos: { data: string; valorCentavos: number }[] = []
  const vencimentos: string[] = []
  for (const pagina of paginas) {
    for (const coluna of pagina.colunas) {
      for (const linha of coluna.linhas) {
        const texto = linha.texto.replace(/\s+/g, ' ').trim()
        const total = RE_TOTAL_FATURA.exec(texto)
        if (total) totais.push(centavosDeTextoBr(total[1]!))
        const anterior = RE_TOTAL_ANTERIOR.exec(texto)
        if (anterior) anteriores.push(centavosDeTextoBr(anterior[1]!))
        const pag = RE_PAGAMENTO.exec(texto)
        if (pag) pagamentos.push({ data: `${pag[3]}-${pag[2]}-${pag[1]}`, valorCentavos: centavosDeTextoBr(pag[4]!) })
        const venc = RE_VENCIMENTO.exec(texto)
        if (venc) vencimentos.push(`${venc[3]}-${venc[2]}-${venc[1]}`)
      }
    }
  }
  return {
    totalFaturaCentavos: unico(totais),
    vencimento: unico(vencimentos),
    pagamentoAnterior: unico(pagamentos),
    totalFaturaAnteriorCentavos: unico(anteriores)
  }
}

const RE_TOTAL_DETALHE = new RegExp(String.raw`^(?:\S{1,2}\s+)?total dos lan[cç]amentos atuais\s+${DINHEIRO}$`, 'i')
const RE_TOTAL_CAPA = new RegExp(String.raw`^lan[cç]amentos atuais\s+${DINHEIRO}$`, 'i')

/** Totais impressos dos lançamentos ATUAIS: não incluem saldo anterior, pagamento nem financiamento. `contraditorio` = o mesmo rótulo aparece com valores diferentes. */
export interface TotaisLancamentosAtuais {
  detalhe: number | null
  capa: number | null
  contraditorio: boolean
}

export function lerTotaisLancamentosAtuais(paginas: readonly PaginaTexto[]): TotaisLancamentosAtuais {
  const detalhes: number[] = []
  const capas: number[] = []
  for (const pagina of paginas) {
    for (const coluna of pagina.colunas) {
      for (const linha of coluna.linhas) {
        const texto = linha.texto.replace(/\s+/g, ' ').trim()
        const detalhe = RE_TOTAL_DETALHE.exec(texto)
        if (detalhe) detalhes.push(centavosDeTextoBr(detalhe[1]!))
        const capa = RE_TOTAL_CAPA.exec(texto)
        if (capa) capas.push(centavosDeTextoBr(capa[1]!))
      }
    }
  }
  const detalhe = unico(detalhes)
  const capa = unico(capas)
  return { detalhe, capa, contraditorio: (detalhe === null && detalhes.length > 0) || (capa === null && capas.length > 0 && detalhe === null) }
}

/**
 * Confere a leitura com o que o próprio documento imprime. Soma igual ao total do detalhamento (ou, na falta dele, ao da capa) prova a leitura; diferença é
 * declarada, nunca compensada com lançamento inventado. Sem total para comparar, um indício de linha não interpretada ou um subtotal de cartão que não fecha impede declarar a
 * leitura integral.
 */
export function conferirLancamentosItau(totais: TotaisLancamentosAtuais, somaLidaCentavos: number, indicios: { linhasNaoInterpretadas: number; subtotaisDivergentes: number }): ConferenciaLancamentosItau {
  const impresso = totais.contraditorio ? null : (totais.detalhe ?? totais.capa)
  if (impresso !== null) {
    const diferencaCentavos = impresso - somaLidaCentavos
    return { estado: diferencaCentavos === 0 ? 'exata' : 'divergente', diferencaCentavos, ...indicios }
  }
  const semProva = totais.contraditorio || indicios.linhasNaoInterpretadas > 0 || indicios.subtotaisDivergentes > 0
  return { estado: semProva ? 'nao-comprovada' : 'sem-total', diferencaCentavos: null, ...indicios }
}
