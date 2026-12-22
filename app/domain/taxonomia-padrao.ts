import type { EntradaTaxonomia } from './taxonomia.js'
import { CATEGORIA_OPCOES, SUBCATEGORIA_OPCOES } from './opcoes.js'

/**
 * Taxonomia PADRÃO do Aureon (S0a) — vocabulário GENÉRICO e versionado, disponível em qualquer instalação limpa, SEM depender de
 * nenhum documento do usuário. Não é o Plano de Contas nem a planilha de referência de nenhum usuário: essas continuam sendo
 * referências PARTICULARES, importadas à parte (`importar-referencia-despesas.ts` / `importar-referencia-investimentos.ts`) e
 * somadas a esta, nunca substituídas por ela. Não contém ativo, merchant, contraparte, conta nem regra de correspondência —
 * só nomes de Categoria/Subcategoria.
 *
 * Origem do conteúdo (para revisão de produto):
 * - OBRIGATÓRIO por contrato do código: `Receitas / Salário` (`resumirSalarioIdentificado` exige estes nomes exatos) e
 *   `Renda Variável / Opções` (`CATEGORIA_OPCOES`/`SUBCATEGORIA_OPCOES`, regra estrutural de opções B3).
 * - DOMÍNIO EXISTENTE: `Receitas / Aluguel` e `Receitas / Outras receitas` (sugestões já oferecidas no cadastro de receita manual).
 * - PROPOSTA GENÉRICA (vocabulário comum de finanças pessoais e de classes de ativos, NÃO derivável do domínio atual): todo o resto.
 *   Sujeita a aprovação de produto; alterar a lista é só editar este arquivo e incrementar `TAXONOMIA_PADRAO_VERSAO`.
 *
 * Despesas/Receitas (`categoria_taxonomia`) NÃO são gravadas no banco: `reconciliarRegras` reconcilia as regras do usuário contra a
 * taxonomia PERSISTIDA, e semear o padrão ali mudaria o resultado de referências já importadas. Elas são expostas por
 * `mesclarTaxonomia` (padrão + persistida) na leitura. A taxonomia patrimonial é gravada (a regra aprendida patrimonial tem FK
 * para `categoria_taxonomia_patrimonial`) — ver `app/application/taxonomia-padrao.ts`.
 */
export const TAXONOMIA_PADRAO_VERSAO = 1

const par = (categoria: string, subcategorias: readonly string[]): EntradaTaxonomia[] => subcategorias.map((subcategoria) => ({ categoria, subcategoria }))

/** Despesas e Receitas (mesmo espaço de nomes de `categoria_taxonomia`: `Receitas` é uma categoria dele). */
export const TAXONOMIA_PADRAO_DESPESAS: readonly EntradaTaxonomia[] = [
  ...par('Moradia', ['Aluguel', 'Condomínio', 'Energia', 'Água e Gás', 'Internet e Telefone', 'Manutenção']),
  ...par('Alimentação', ['Mercado', 'Restaurantes e Delivery']),
  ...par('Transporte', ['Combustível', 'Aplicativos e Táxi', 'Transporte Público', 'Veículo']),
  ...par('Saúde', ['Plano de Saúde', 'Consultas e Exames', 'Farmácia']),
  ...par('Educação', ['Mensalidades', 'Cursos']),
  ...par('Lazer', ['Viagens', 'Cultura e Entretenimento', 'Assinaturas']),
  ...par('Vestuário', ['Roupas e Calçados']),
  ...par('Impostos e Tarifas', ['Impostos e Taxas', 'Tarifas Bancárias', 'Juros e Encargos']),
  ...par('Outros', ['Presentes e Doações', 'Outras despesas']),
  ...par('Receitas', ['Salário', 'Aluguel', 'Outras receitas'])
]

/** Patrimônio/Investimentos (`categoria_taxonomia_patrimonial`). */
export const TAXONOMIA_PADRAO_PATRIMONIAL: readonly EntradaTaxonomia[] = [
  ...par('Renda Fixa', ['Tesouro Direto', 'Títulos Bancários', 'Crédito Privado', 'Fundo de Renda Fixa', 'Previdência']),
  ...par('Renda Variável', ['Ações Brasil', 'Ações Internacionais', 'Fundos Imobiliários', 'Fundo de Ações', SUBCATEGORIA_OPCOES]),
  ...par('Multimercado', ['Fundo Multimercado']),
  ...par('Alternativos', ['Criptoativos', 'Outros ativos'])
]

// Garantia estrutural: o par exigido pela regra de opções é exatamente o do domínio (nunca uma cópia que possa divergir).
if (!TAXONOMIA_PADRAO_PATRIMONIAL.some((e) => e.categoria === CATEGORIA_OPCOES && e.subcategoria === SUBCATEGORIA_OPCOES)) {
  throw new Error('taxonomia padrão patrimonial precisa conter o par de opções do domínio')
}

/** União SEM duplicar (igualdade exata de Categoria+Subcategoria); a ordem da primeira lista é preservada, depois o que só a segunda traz. */
export function mesclarTaxonomia(base: readonly EntradaTaxonomia[], adicional: readonly EntradaTaxonomia[]): EntradaTaxonomia[] {
  const vistos = new Set<string>()
  const resultado: EntradaTaxonomia[] = []
  for (const e of [...base, ...adicional]) {
    const chave = `${e.categoria}\u0000${e.subcategoria}`
    if (vistos.has(chave)) continue
    vistos.add(chave)
    resultado.push({ categoria: e.categoria, subcategoria: e.subcategoria })
  }
  return resultado
}
