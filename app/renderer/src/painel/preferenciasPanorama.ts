export const CHAVE_PANORAMA = 'aureon:home:cards-ocultos:v1'
export const CARDS_PANORAMA = [
  { id: 'retrospectiva', rotulo: 'Retrospectiva', ajuda: 'Prévia ou retrospectiva do mês.' },
  { id: 'calendario', rotulo: 'Calendário de Gastos', ajuda: 'Despesas de consumo por dia.' },
  { id: 'fluxo-dinheiro', rotulo: 'Fluxo do Dinheiro', ajuda: 'Diagrama complementar. Entradas, Saídas e Resultado permanecem na Home.' },
  { id: 'tendencias', rotulo: 'Tendências', ajuda: 'Séries complementares do fluxo observado e do saldo da fonte Ativos.' }
] as const
export type CardPanorama = typeof CARDS_PANORAMA[number]['id']
export type PreferenciaPanorama = { ocultos: readonly CardPanorama[]; situacao: 'padrao' | 'salvo' | 'corrompido' | 'indisponivel' | 'sessao' }
// Somente IDs de apresentação; conserva uma escrita recusada entre visitas no mesmo renderer.
let fallback: PreferenciaPanorama | null = null

export function normalizarCards(ids: readonly string[]): CardPanorama[] {
  return CARDS_PANORAMA.filter((c) => ids.includes(c.id)).map((c) => c.id)
}
export function interpretarPanorama(texto: string | null): PreferenciaPanorama {
  if (texto === null) return { ocultos: [], situacao: 'padrao' }
  try {
    if (new TextEncoder().encode(texto).length > 1024) throw new Error('tamanho')
    const valor: unknown = JSON.parse(texto)
    if (!Array.isArray(valor) || valor.length > 16 || !valor.every((v) => typeof v === 'string')) throw new Error('formato')
    return { ocultos: normalizarCards(valor), situacao: 'salvo' }
  } catch { return { ocultos: [], situacao: 'corrompido' } }
}
export function lerPanorama(): PreferenciaPanorama {
  if (fallback) return fallback
  try { return interpretarPanorama(window.localStorage.getItem(CHAVE_PANORAMA)) }
  catch { return { ocultos: [], situacao: 'indisponivel' } }
}
export function salvarPanorama(ids: readonly CardPanorama[]): PreferenciaPanorama {
  const ocultos = normalizarCards(ids)
  try {
    window.localStorage.setItem(CHAVE_PANORAMA, JSON.stringify(ocultos))
    fallback = null
    return { ocultos, situacao: 'salvo' }
  } catch {
    fallback = { ocultos, situacao: 'sessao' }
    return fallback
  }
}
