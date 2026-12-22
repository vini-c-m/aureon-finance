import { ehTextoPixTed } from './decisoes-aprovadas.js'
import { estaResolvida, sentidoDe, type LinhaParaGrupo } from './revisao-lote-classificacao.js'
import { normalizarPalavraChave } from './taxonomia.js'

/**
 * Estado INDEPENDENTE "Finalidade não identificada" para PIX/TED cuja finalidade o documento não revela. Não é categoria, nem natureza econômica, nem prova de coisa alguma:
 * é só a declaração de que ninguém (regra, prova, decisão humana) disse para que serviu a movimentação — e de que, pelo valor, isso não exige decisão obrigatória agora.
 * A movimentação continua inteira (valor, data, documento, direção, totais de entradas/saídas) e reclassificável a qualquer momento.
 */

/** Política v1: PIX/TED desconhecido de valor IGUAL OU SUPERIOR a R$ 5.000 segue como pendência obrigatória. */
export const LIMIAR_MATERIALIDADE_CENTAVOS = 500_000
export const VERSAO_POLITICA_FINALIDADE = 1

export type DirecaoFinalidade = 'entrada' | 'saida'

export type AvaliacaoFinalidade =
  | { estado: 'sem-finalidade'; direcao: DirecaoFinalidade; valorCentavos: number }
  /** PIX/TED sem finalidade, mas material demais para ficar fora das pendências obrigatórias. */
  | { estado: 'pendencia-obrigatoria'; direcao: DirecaoFinalidade; valorCentavos: number }
  | { estado: 'nao-aplicavel' }

type LinhaAvaliavel = Pick<LinhaParaGrupo, 'origemTipo' | 'centavos' | 'texto' | 'categoria' | 'tipoEconomico' | 'origemClassificacao' | 'soPeloTipo'>

/**
 * Precedência: o estado só existe quando NÃO há classificação válida (categoria que não seja só a de apresentação do tipo de movimentação), natureza já definida (inclui transferência
 * própria comprovada ou aprovada, estorno, pagamento de fatura, aporte, resgate — todas gravadas no tipo econômico) ou decisão manual anterior. Só vale para PIX/TED com direção conhecida.
 */
export function avaliarFinalidadeNaoIdentificada(l: LinhaAvaliavel): AvaliacaoFinalidade {
  if (!ehTextoPixTed(normalizarPalavraChave(l.texto))) return { estado: 'nao-aplicavel' }
  if (l.centavos === 0) return { estado: 'nao-aplicavel' } // sem valor não há direção a declarar
  if (l.origemClassificacao === 'manual') return { estado: 'nao-aplicavel' }
  if (estaResolvida(l)) return { estado: 'nao-aplicavel' }
  const direcao = sentidoDe(l)
  if (direcao === 'indefinido') return { estado: 'nao-aplicavel' }
  const valorCentavos = Math.abs(l.centavos)
  return valorCentavos >= LIMIAR_MATERIALIDADE_CENTAVOS ? { estado: 'pendencia-obrigatoria', direcao, valorCentavos } : { estado: 'sem-finalidade', direcao, valorCentavos }
}

/**
 * PIX/TED sem finalidade de valor MATERIAL (política v1) é decisão que "precisa de você" — a mesma avaliação acima, sem regra nova. Usado pela revisão em lote para expor a
 * contagem ao nível "precisa de você" (faixa, selo do menu, Home e Pendências) e para separar esses grupos da pílula "grupos em lote" (para conferir), sem contar duas vezes.
 */
export function ehPixTedMaterial(l: LinhaAvaliavel): boolean {
  return avaliarFinalidadeNaoIdentificada(l).estado === 'pendencia-obrigatoria'
}

export function resumirPixTedMateriais(linhas: readonly LinhaAvaliavel[]): { quantidade: number; centavos: number } {
  let quantidade = 0
  let centavos = 0
  for (const l of linhas) {
    const a = avaliarFinalidadeNaoIdentificada(l)
    if (a.estado !== 'pendencia-obrigatoria') continue
    quantidade++
    centavos += a.valorCentavos
  }
  return { quantidade, centavos }
}
