/**
 * Categorias e subcategorias criadas pelo usuário (requisito do usuário — "cadastrar ou alterar categorias e subcategorias"). Domínio puro: normalização e validação de nomes. Nada é inferido; um nome inválido é recusado.
 */
export const TAMANHO_MAXIMO_NOME_CATEGORIA = 60

export class NomeCategoriaInvalidoError extends Error {
  constructor(readonly campo: 'categoria' | 'subcategoria', readonly motivo: 'vazio' | 'longo' | 'caractere-invalido') {
    super(`${campo}:${motivo}`)
    this.name = 'NomeCategoriaInvalidoError'
  }
}

const CARACTERE_DE_CONTROLE = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]')
const MARCAS_DE_ACENTO = new RegExp('[\\u0300-\\u036f]', 'g')

/** NFC, sem espaços nas pontas, espaços internos colapsados. */
export function normalizarNomeCategoria(texto: unknown, campo: 'categoria' | 'subcategoria'): string {
  if (typeof texto !== 'string') throw new NomeCategoriaInvalidoError(campo, 'vazio')
  // caracteres de controle (inclui quebras de linha) são recusados ANTES de colapsar espaços
  if (CARACTERE_DE_CONTROLE.test(texto)) throw new NomeCategoriaInvalidoError(campo, 'caractere-invalido')
  const nome = texto.normalize('NFC').replace(/\s+/g, ' ').trim()
  if (nome === '') throw new NomeCategoriaInvalidoError(campo, 'vazio')
  if ([...nome].length > TAMANHO_MAXIMO_NOME_CATEGORIA) throw new NomeCategoriaInvalidoError(campo, 'longo')
  return nome
}

/** Chave de comparação: sem diferença de caixa nem de acento ("Saúde" == "saude"), para impedir duplicata disfarçada. */
export function chaveNomeCategoria(nome: string): string {
  return nome.normalize('NFD').replace(MARCAS_DE_ACENTO, '').toLowerCase()
}

export const chaveParCategoria = (categoria: string, subcategoria: string) => `${chaveNomeCategoria(categoria)}\u0000${chaveNomeCategoria(subcategoria)}`
