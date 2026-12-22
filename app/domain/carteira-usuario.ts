import { chaveNomeCategoria } from './categoria-usuario.js'
import { normalizarComponenteChaveAtivo } from './chave-ativo-declarado.js'

/**
 * Carteira cadastrada pelo usuário e declarações manuais por ativo (itens 3 e 5).
 *
 * A carteira é um AGRUPADOR manual que o usuário atribui a ativos; é distinta de Titular (comprovado por documento) e os dois nunca
 * se fundem. O percentual de participação é um número DECLARADO pelo usuário para um ativo: é exibido como declarado e NÃO entra
 * em nenhum cálculo (não altera valor, total, composição nem patrimônio informado). Domínio puro; nada é inferido.
 */
export const TAMANHO_MAXIMO_NOME_CARTEIRA = 60
export const TAMANHO_MAXIMO_CHAVE_ATIVO = 200

export class DadoCarteiraInvalidoError extends Error {
  constructor(
    readonly campo: 'nome' | 'chaveAtivo' | 'participacao',
    readonly motivo: 'vazio' | 'longo' | 'caractere-invalido' | 'formato' | 'faixa'
  ) {
    super(`${campo}:${motivo}`)
    this.name = 'DadoCarteiraInvalidoError'
  }
}

const CONTROLE = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]')

function textoLimpo(texto: unknown, campo: 'nome' | 'chaveAtivo', limite: number): string {
  if (typeof texto !== 'string') throw new DadoCarteiraInvalidoError(campo, 'vazio')
  if (CONTROLE.test(texto)) throw new DadoCarteiraInvalidoError(campo, 'caractere-invalido')
  const t = normalizarComponenteChaveAtivo(texto) // mesma normalização do renderer (`chave-ativo-declarado.ts`)
  if (t === '') throw new DadoCarteiraInvalidoError(campo, 'vazio')
  if ([...t].length > limite) throw new DadoCarteiraInvalidoError(campo, 'longo')
  return t
}

export const normalizarNomeCarteira = (texto: unknown) => textoLimpo(texto, 'nome', TAMANHO_MAXIMO_NOME_CARTEIRA)
export const normalizarChaveAtivo = (texto: unknown) => textoLimpo(texto, 'chaveAtivo', TAMANHO_MAXIMO_CHAVE_ATIVO)
/** Chave de comparação (sem caixa/acento) — impede duplicata disfarçada ("Longo prazo" == "longo  prazo"). */
export const chaveNomeCarteira = (nome: string) => chaveNomeCategoria(nome)

/**
 * "12", "12,5", "12.5", "33,33", "100" (com ou sem "%") → pontos-base inteiros (1/100 de %). Faixa 0–100; no máximo 2 casas decimais.
 * Qualquer outra forma é recusada — nunca arredonda nem adivinha.
 */
export function parsePercentualParticipacao(texto: unknown): number {
  if (typeof texto !== 'string') throw new DadoCarteiraInvalidoError('participacao', 'formato')
  const t = texto.trim().replace(/\s+/g, '').replace(/%$/, '').replace(',', '.')
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(t)
  if (!m) throw new DadoCarteiraInvalidoError('participacao', 'formato')
  const pontos = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0')
  if (pontos > 10000) throw new DadoCarteiraInvalidoError('participacao', 'faixa')
  return pontos
}
