/**
 * Identidade de um ativo nas declarações do usuário (carteira e participação): fonte + titular provado + código (ou nome).
 * ÚNICA implementação — o renderer a usa para montar a chave que envia e para procurar a declaração devolvida, e o backend a usa para
 * validar e gravar. Assim não há duas normalizações que possam divergir (ex.: nome com espaços repetidos).
 * Cada componente é normalizado (NFC, espaços colapsados, pontas aparadas) mas NÃO muda de caixa nem perde distinção: fonte, titular e
 * ativo continuam separados por `|` (e `|`/`\` dentro de um componente são escapados, para dois ativos distintos nunca colidirem).
 * Módulo puro, sem dependências.
 */
export type FonteChaveAtivo = 'BTG' | 'XP' | 'Ativos'

export interface IdentidadeAtivoDeclarado {
  fonte?: FonteChaveAtivo | null
  titular: string | null
  codigoAtivo: string | null
  ativo: string
}

export const normalizarComponenteChaveAtivo = (texto: string): string => texto.normalize('NFC').replace(/\s+/g, ' ').trim()

const escapar = (texto: string) => texto.replace(/\\/g, '\\\\').replace(/\|/g, '\\|')
const ou = (texto: string | null | undefined, ausente: string) => {
  const t = texto == null ? '' : normalizarComponenteChaveAtivo(texto)
  return t === '' ? ausente : escapar(t)
}

export function montarChaveAtivoDeclarado(p: IdentidadeAtivoDeclarado): string {
  return `${p.fonte ?? 'sem-fonte'}|${ou(p.titular, 'sem-titular')}|${ou(p.codigoAtivo ?? p.ativo, 'sem-ativo')}`
}
