import { normalizarChaveObservada } from './mapeamento-categoria-ativo.js'

/**
 * Opções sobre ações como Subcategoria de Renda Variável — decisão de
 * produto confirmada pelo usuário (titular A: "Coloca opções como
 * subcategoria da renda variável"), formalizada em
 *
 * Fonte de evidência INDEPENDENTE da BDI ("Banco de Dados
 * Investimentos.xlsx"): a BDI nunca cataloga opções individualmente (não é
 * lacuna de dado, é ausência estrutural do instrumento na planilha de
 * referência do usuário) — por isso esta regra nunca consulta nem depende
 * do mapeamento vindo da BDI, e nunca herda a Categoria/Subcategoria do
 * ativo-objeto.
 *
 * Identificação por ESTRUTURA do código de negociação B3, nunca por nome
 * comercial/similaridade textual: `{4-5 letras do ativo-objeto}{1 letra —
 * mês/tipo de série}{1-3 dígitos — preço de exercício}` (ex.: "BBASA301",
 * "ITUBL400", "WEGED48"). Esse formato nunca coincide com um ticker de ação
 * real (`{4 letras}{1 dígito}`, ex.: "BBAS3") nem com nenhum Código
 * Ativo/nome já catalogado na BDI — as duas fontes nunca competem pela
 * mesma chave observada.
 *
 * Escopo estritamente limitado a opções sobre ações (única evidência
 * estrutural comprovada no corpus real) — futuros, swaps, termos e
 * qualquer outro derivativo permanecem sem regra até evidência estrutural
 * e decisão específica (nunca generalizado por este padrão).
 */

export const CATEGORIA_OPCOES = 'Renda Variável'
export const SUBCATEGORIA_OPCOES = 'Opções'

const PADRAO_CODIGO_OPCAO_B3 = /^[A-Z]{4,5}[A-Z]\d{1,3}$/

export function pareceCodigoOpcaoB3(chaveObservada: string): boolean {
  const semSufixoDecorativo = normalizarChaveObservada(chaveObservada)
  const semEspacos = semSufixoDecorativo.toUpperCase().replace(/\s+/g, '')
  return PADRAO_CODIGO_OPCAO_B3.test(semEspacos)
}
