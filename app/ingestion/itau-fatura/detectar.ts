import type { PaginaTexto } from './pdf-texto.js'
import { ehLinhaCabecalhoColuna, identificarTituloSecao, normalizarChave } from './estrutura.js'

export type ResultadoDeteccaoItau = { reconhecido: true } | { reconhecido: false; motivo: string }

const RE_MASCARA_CARTAO = /\d{4}\.X{4}\.X{4}\.\d{4}/

/**
 * Detecção estrutural da fatura Itaú — opera sobre texto JÁ EXTRAÍDO e
 * posicionado (após desbloqueio). Nunca confia em nome de arquivo,
 * extensão ou palavras genéricas isoladas como "fatura"/"cartão"/"Itaú".
 * Exige a COMBINAÇÃO de cinco evidências estruturais independentes,
 * todas observadas no exemplar real: rótulo "Titular", rótulo "Cartão",
 * máscara de número de cartão no formato `####.XXXX.XXXX.####`, título de
 * seção "Lançamentos: compras e saques" e um cabeçalho de coluna
 * (DATA/ESTABELECIMENTO/...). Um PDF qualquer contendo só algumas dessas
 * palavras isoladamente não é reconhecido.
 */
export function detectarFormatoItauFatura(paginas: PaginaTexto[]): ResultadoDeteccaoItau {
  if (paginas.length === 0) {
    return { reconhecido: false, motivo: 'PDF sem páginas' }
  }

  const todasLinhas = paginas.flatMap((p) => p.colunas.flatMap((c) => c.linhas))
  const todosTextos = todasLinhas.map((l) => l.texto)

  // Os rótulos "Titular"/"Cartão" às vezes ficam na mesma linha visual que o valor ao lado (baseline
  // ligeiramente diferente no PDF de origem) — comparação por prefixo, não igualdade exata da linha inteira.
  const temTitular = todosTextos.some((t) => normalizarChave(t).startsWith(normalizarChave('Titular')))
  const temCartaoLabel = todosTextos.some((t) => normalizarChave(t).startsWith(normalizarChave('Cartão')))
  const temMascaraCartao = todosTextos.some((t) => RE_MASCARA_CARTAO.test(t.replace(/\s+/g, '')))
  const temTituloSecaoCorrente = todosTextos.some((t) => identificarTituloSecao(t) === 'correnteNacional')
  const temCabecalhoColuna = todasLinhas.some((l) => ehLinhaCabecalhoColuna(l.texto))

  const evidencias = [temTitular, temCartaoLabel, temMascaraCartao, temTituloSecaoCorrente, temCabecalhoColuna]
  if (evidencias.every(Boolean)) {
    return { reconhecido: true }
  }

  return {
    reconhecido: false,
    motivo: 'evidência estrutural insuficiente para o formato Itaú Fatura'
  }
}
