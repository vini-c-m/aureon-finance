export type ColunaSantanderFatura = 'esquerda' | 'direita'

export interface ProvenienciaSantanderFatura {
  pagina: number
  coluna: ColunaSantanderFatura
  indiceLinha: number
  /** Só em linha vista APENAS na imagem (ausente da camada de texto): faixa vertical em px a 300 dpi; `indiceLinha` é 0 nesse caso. */
  regiaoImagem?: { y0: number; y1: number }
}

export type NaturezaLancamentoSantanderFatura =
  | 'compra'
  | 'saque'
  | 'pagamento'
  | 'credito-nao-classificado'
  | 'encargo'
  | 'tarifa'

export function normalizarTextoSantanderFatura(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export class FormatoNaoReconhecidoErrorSantanderFatura extends Error {}
export class CampoInesperadoErrorSantanderFatura extends Error {}
