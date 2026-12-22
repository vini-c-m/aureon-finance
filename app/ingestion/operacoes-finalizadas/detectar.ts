import { COLUNAS_OBRIGATORIAS } from './estrutura.js'

export interface DeteccaoOperacoesFinalizadas {
  reconhecido: boolean
  motivo?: string
}

/**
 * Detecção por CONTEÚDO real — nunca pela extensão `.xls`/nome do arquivo
 * (mesmo container físico de "Ativos": HTML puro exportado do Excel).
 * Distinção determinística entre os dois formatos é o CONJUNTO de colunas
 * obrigatórias: "Operações Finalizadas" exige Data/Tipo/Corretora/Preço
 * Liquidação/Total Liquidação/Resultado/% Resultado — nenhuma delas existe
 * no cabeçalho de "Ativos" (que exige Total investido/Total atual/Ganho/%
 * Ganho/Setor, ausentes aqui). Um documento nunca pode satisfazer as duas
 * listas de colunas obrigatórias ao mesmo tempo — nunca precisa de
 * prioridade/ordem entre os detectores.
 */
export function detectarFormatoOperacoesFinalizadas(bytes: Uint8Array): DeteccaoOperacoesFinalizadas {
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
  return { reconhecido: true }
}
