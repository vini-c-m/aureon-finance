/**
 * Sobreposição de posições BTG entre documentos — regra ÚNICA, usada pela Evolução Patrimonial e pelo Resumo da Carteira (as duas telas
 * nunca divergem sobre o que é sobreposição).
 *
 * A MESMA posição (ativo + data-base) em dois documentos do mesmo recorte é uma sobreposição: reemissão ou outra conta. Só deixa de ser
 * sobreposição quando os documentos provam contas DIFERENTES (cada documento com `contaId` conhecido e distinto): são carteiras distintas
 * e somam. Mesma conta, ou conta desconhecida em qualquer dos dois, não tem critério seguro (emissões divergentes não têm vencedor
 * automático — a regra documental da retorno-fundos) e o recorte fica ambíguo: nenhum subtotal, nenhuma composição, nenhuma emissão
 * escolhida. Duas linhas do mesmo ativo DENTRO do mesmo documento não são sobreposição. Módulo puro.
 */
export interface PosicaoParaSobreposicaoBtg {
  documentoFisicoId: string
  /** Conta (HMAC opaco) provada pelo documento; `null`/ausente = conta desconhecida (nunca presumida). */
  contaId?: string | null
  /** Identidade do ativo dentro do documento (código de negociação, senão nome, normalizado). `undefined` = não comparável. */
  identidadeAtivo?: string
  /** Data-base da posição quando o formato a traz (BTG Fundos); `null` quando não. */
  dataBase?: string | null
}

export function btgTemSobreposicao(posicoes: readonly PosicaoParaSobreposicaoBtg[]): boolean {
  const porPosicao = new Map<string, PosicaoParaSobreposicaoBtg[]>()
  for (const p of posicoes) {
    if (p.identidadeAtivo === undefined) continue
    const chave = `${p.identidadeAtivo}\u0000${p.dataBase ?? ''}`
    porPosicao.set(chave, [...(porPosicao.get(chave) ?? []), p])
  }
  for (const lista of porPosicao.values()) {
    const documentos = new Map<string, string | null>()
    for (const p of lista) documentos.set(p.documentoFisicoId, p.contaId ?? null)
    if (documentos.size < 2) continue
    const contas = [...documentos.values()]
    const todasConhecidas = contas.every((c) => c !== null)
    const todasDistintas = todasConhecidas && new Set(contas).size === contas.length
    if (!todasDistintas) return true
  }
  return false
}

/** Normalização única da identidade do ativo para a comparação de sobreposição. */
export const identidadeAtivoBtg = (p: { codigoAtivo: string | null; ativo: string }): string => (p.codigoAtivo ?? p.ativo).normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
