export type ClassificacaoOcr = 'A' | 'B' | 'C'
export type VariantePreProcessamento = 'cinza-contraste' | 'otsu' | 'adaptativo' | 'pdf-direto-200dpi'
export type CampoEstruturalOcr = 'data' | 'descricao' | 'parcela' | 'valor' | 'sinal'
export type SecaoOcrItau = 'lancamentos-atuais' | 'produtos-servicos' | 'parcelas-futuras'

export interface BoundingBoxOcr {
  x: number
  y: number
  largura: number
  altura: number
}

export interface LeituraCelulaOcr {
  texto: string
  confianca: number
  variante: VariantePreProcessamento
}

export interface EvidenciaCampoOcr {
  campo: CampoEstruturalOcr
  bbox: BoundingBoxOcr
  leituras: LeituraCelulaOcr[]
  textoEscolhido: string | null
  origem: 'ocr'
  motivoRetencao: string | null
  /**
   * Valor: segunda leitura da MESMA célula renderizada direto do PDF (200 dpi), fora da contagem de concordância. Só pode REBAIXAR a classe
   * (divergência → no máximo B) ou, junto das leituras da página, sustentar uma vírgula reconstruída; nunca eleva nem substitui a escolha.
   */
  leituraCruzada?: LeituraCelulaOcr
  /** Valor sem vírgula na imagem: a vírgula foi reconstruída (sempre duas casas decimais). Nunca classe A. */
  reconstruido?: 'virgula'
}

export interface SugestaoLinhaOcrItau {
  data: string | null
  descricao: string | null
  parcela: { parcelaAtual: number; totalParcelas: number; textoOriginal: string } | null
  valorReais: number | null
  sinal: 'positivo' | 'negativo' | null
}

export interface LinhaOcrItau {
  chave: string
  documentoFisicoId: string
  pagina: number
  bbox: BoundingBoxOcr
  secao: SecaoOcrItau
  classificacao: ClassificacaoOcr
  motivoRetencao: string | null
  sugestao: SugestaoLinhaOcrItau
  evidencias: EvidenciaCampoOcr[]
  recortePng: Uint8Array
}

export interface ResultadoOcrItau {
  documentoFisicoId: string
  paginas: number
  paginasVazias: number[]
  linhasDocumentais: number
  lancamentosAtuais: number
  classificacoes: Record<ClassificacaoOcr, number>
  vencimento: string | null
  totalImpressoCentavos: number | null
  linhas: LinhaOcrItau[]
}

export const VERSAO_PROCESSAMENTO_OCR_ITAU = 1
