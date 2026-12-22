import { carregarWorkbook } from '../shared/workbook.js'
import type { EntradaRegra, EntradaTaxonomia } from '../../domain/taxonomia.js'
import {
  ABA_BANCO_DADOS_INVESTIMENTOS,
  COLUNA_ATIVO,
  COLUNA_CODIGO_ATIVO,
  COLUNA_SUB_TIPO,
  COLUNA_TIPO,
  normalizarTexto
} from './estrutura.js'

/** Lançado quando a aba esperada não existe no workbook — nunca importa "melhor esforço" de estrutura não reconhecida. */
export class AbaTaxonomiaInvestimentosNaoEncontradaError extends Error {}

/**
 * Extrai a taxonomia patrimonial (Categoria≈Tipo, Subcategoria≈Sub_tipo)
 * de "Banco de Dados Investimentos.xlsx" — por DISTINÇÃO das linhas reais
 * (nunca uma lista fixa/hardcoded: se o usuário adicionar uma nova classe
 * numa reimportação futura, ela aparece automaticamente aqui). Linha sem
 * Tipo OU sem Sub_tipo é evidência incompleta e é ignorada — nunca inventa
 * o par. Grafia preservada exatamente como o usuário registrou, mesmo
 * quando duas linhas usam variantes de capitalização para o mesmo conceito
 * (ex.: "Pós-Fixada"/"Pós-fixada", confirmado no exemplar real) — cada
 * variante vira um par válido próprio; reconciliação não casefold
 * Categoria/Subcategoria (mesmo princípio já usado em `reconciliarRegras`).
 */
export async function extrairTaxonomiaPatrimonial(bytes: Uint8Array): Promise<EntradaTaxonomia[]> {
  const workbook = await carregarWorkbook(bytes)
  const worksheet = workbook.getWorksheet(ABA_BANCO_DADOS_INVESTIMENTOS)
  if (!worksheet) {
    throw new AbaTaxonomiaInvestimentosNaoEncontradaError(`aba "${ABA_BANCO_DADOS_INVESTIMENTOS}" não encontrada`)
  }

  const pares = new Map<string, EntradaTaxonomia>()
  for (let numeroLinha = 2; numeroLinha <= worksheet.rowCount; numeroLinha++) {
    const row = worksheet.getRow(numeroLinha)
    const categoria = normalizarTexto(row.getCell(COLUNA_TIPO).value)
    const subcategoria = normalizarTexto(row.getCell(COLUNA_SUB_TIPO).value)
    if (categoria === '' || subcategoria === '') continue
    const chave = `${categoria} :: ${subcategoria}`
    if (!pares.has(chave)) pares.set(chave, { categoria, subcategoria })
  }
  return [...pares.values()]
}

/**
 * Extrai o mapeamento Código Ativo/nome → Categoria/Subcategoria de "Banco
 * de Dados Investimentos.xlsx". Cada linha com Tipo+Sub_tipo preenchidos
 * produz até DUAS entradas (mesma linha, duas chaves de correspondência
 * possíveis, nunca combinadas): uma pela coluna "Código Ativo" (chave
 * preferencial — auditoria confirmou correspondência exata com BTG Ações/
 * Renda Fixa) e outra pela coluna "Ativo" (nome — única chave viável para
 * fontes sem código próprio, como XP/BTG Fundos/"Ativos"; auditoria real
 * confirmou 0% de correspondência entre essas fontes e a coluna "Código
 * Ativo", que para posições de fundo frequentemente traz um apelido
 * informal, ex.: "Kinea Prev", não um código de negociação real). Nunca
 * combina as duas colunas numa chave composta nem infere qual delas o
 * consumidor deveria usar — cada chamador decide, por formato de origem,
 * qual campo observado consultar (`app/domain/mapeamento-categoria-ativo.ts`).
 * Linha sem Tipo OU sem Sub_tipo é ignorada (nunca classifica com par
 * incompleto). Deduplicação de linhas idênticas é responsabilidade da
 * reconciliação (`reconciliarRegras`), nunca desta extração.
 */
export async function extrairMapeamentoAtivos(bytes: Uint8Array): Promise<EntradaRegra[]> {
  const workbook = await carregarWorkbook(bytes)
  const worksheet = workbook.getWorksheet(ABA_BANCO_DADOS_INVESTIMENTOS)
  if (!worksheet) {
    throw new AbaTaxonomiaInvestimentosNaoEncontradaError(`aba "${ABA_BANCO_DADOS_INVESTIMENTOS}" não encontrada`)
  }

  const entradas: EntradaRegra[] = []
  for (let numeroLinha = 2; numeroLinha <= worksheet.rowCount; numeroLinha++) {
    const row = worksheet.getRow(numeroLinha)
    const categoria = normalizarTexto(row.getCell(COLUNA_TIPO).value)
    const subcategoria = normalizarTexto(row.getCell(COLUNA_SUB_TIPO).value)
    if (categoria === '' || subcategoria === '') continue

    const codigoAtivo = normalizarTexto(row.getCell(COLUNA_CODIGO_ATIVO).value)
    const ativo = normalizarTexto(row.getCell(COLUNA_ATIVO).value)
    if (codigoAtivo !== '') entradas.push({ palavraChave: codigoAtivo, categoria, subcategoria })
    if (ativo !== '') entradas.push({ palavraChave: ativo, categoria, subcategoria })
  }
  return entradas
}
