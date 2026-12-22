import type { RegimeLeitura } from './regime-leitura-santander.js'

/**
 * Partes do resumo mensal que NÃO dependem do mês (integridade da promoção, conciliação de cartão, omissões documentais, cartões fora dos totais). A Home lê seis meses seguidos;
 * sem compartilhar, cada mês refaz todas. Quem chama decide COMO compartilhar: o processo principal usa o cache por GERAÇÃO (`cache-leituras.ts`), com a mesma invalidação das
 * leituras inteiras; o padrão (`lerDireto`) não guarda nada. Regras: o valor compartilhado é somente leitura; falha (exceção ou `falhou`) nunca é guardada; o regime faz parte da chave.
 */
export type CompartilharLeitura = <T>(parte: string, regime: RegimeLeitura, ler: () => Promise<T>, falhou?: (valor: T) => boolean) => Promise<T>

export const lerDireto: CompartilharLeitura = (_parte, _regime, ler) => ler()
