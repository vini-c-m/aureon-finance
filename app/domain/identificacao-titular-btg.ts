import { normalizarNomeProva, textoVarianteCapaPalavras } from './prova-transferencia-propria.js'

/**
 * Identificação AUTOMÁTICA do titular de uma conta BTG pela Capa do extrato (corrige o §6, que excluía o BTG porque o NOME DO ARQUIVO
 * discorda da conta; a Capa é CONTEÚDO do próprio documento e traz o nome completo do titular).
 *
 * A prova é uma só: o rótulo do titular que o XP observa (que pode vir cortado) é o INÍCIO, por palavras inteiras (duas ou mais), do nome da Capa daquela conta — e é o ÚNICO
 * rótulo XP com essa propriedade. O titular gravado é o próprio rótulo do XP (o mesmo que as planilhas Ativos recebem), nunca o nome da Capa: o nome da Capa só existe como
 * fingerprint (HMAC) dos seus prefixos por palavras. Nome do arquivo não entra.
 *
 * Não decide: Capa ilegível/ausente; nenhum rótulo XP casa; mais de um rótulo casa (ex.: pai e filho com início de nome em comum — titulares A e B nunca se misturam)
 * rótulo de uma palavra só. Domínio puro: recebe os fingerprints já calculados.
 */
export type DecisaoTitularBtg =
  | { tipo: 'identificado'; titular: string }
  | { tipo: 'sem-nome-na-capa' }
  | { tipo: 'sem-correspondencia' }
  | { tipo: 'ambiguo' }

/** `hmac`: o mesmo HMAC com a chave da instalação usado para gravar as variantes (`hmacDeNome`). */
export function decidirTitularBtgPelaCapa(
  variantesDaConta: ReadonlySet<string>,
  rotulosXp: readonly string[],
  hmac: (texto: string) => string
): DecisaoTitularBtg {
  if (variantesDaConta.size === 0) return { tipo: 'sem-nome-na-capa' }
  // Um rótulo por pessoa (forma normalizada); a grafia gravada é a do XP, a mesma que as planilhas Ativos usam.
  const porNormalizado = new Map<string, string>()
  for (const bruto of rotulosXp) {
    const rotulo = bruto.replace(/\s+/g, ' ').trim()
    if (rotulo === '') continue
    const n = normalizarNomeProva(rotulo)
    if (!porNormalizado.has(n) || rotulo < porNormalizado.get(n)!) porNormalizado.set(n, rotulo)
  }
  const casam = [...porNormalizado].filter(([n]) => n.split(' ').length >= 2 && variantesDaConta.has(hmac(textoVarianteCapaPalavras(n))))
  if (casam.length === 0) return { tipo: 'sem-correspondencia' }
  if (casam.length > 1) return { tipo: 'ambiguo' }
  return { tipo: 'identificado', titular: casam[0]![1] }
}
