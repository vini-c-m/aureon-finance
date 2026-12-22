import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { extrairHistoricoClassificado, extrairPlanoDeContas, extrairTabRegras } from '../ingestion/taxonomia-cliente/extrair.js'
import type { EntradaRegra, EntradaTaxonomia } from '../domain/taxonomia.js'
import type { NaturezaAprovavel } from '../domain/decisoes-aprovadas.js'
import { importarTaxonomiaEmTransacao, type ResultadoImportacaoTaxonomia } from '../persistence/repositorio-taxonomia.js'
import { importarRegrasEmTransacao, type ResultadoImportacaoRegras } from '../persistence/repositorio-regras.js'
import { aplicarAliasEmLista, mapaDeAliases } from '../persistence/repositorio-categoria-alias.js'
import {
  importarMapeamentoEmissorEmTransacao,
  type ResultadoImportacaoMapeamentoEmissor
} from '../persistence/repositorio-mapeamento-emissor.js'

/**
 * Conhecimento COMPLEMENTAR de uma referência local (regras adicionais, extensões de taxonomia e mapeamento `categoriaEmissor`), lido de
 * configuração local pelo chamador — o pacote não conhece o conteúdo de nenhuma referência particular. Vazio por padrão.
 */
export interface ComplementoReferenciaLocal {
  regras: readonly EntradaRegra[]
  extensoesTaxonomia: readonly EntradaTaxonomia[]
  mapeamentoCategoriaEmissor: readonly EntradaRegra[]
  /** Equivalências de par aprovadas; só o gerador da base de conhecimento as usa. */
  equivalenciasAprovadas?: readonly { de: EntradaTaxonomia; para: EntradaTaxonomia }[]
  /** Contrapartes de PIX/TED aprovadas por uma pessoa; só o gerador da base de conhecimento as usa (casam por nome exato, nunca por trecho). */
  contrapartesAprovadas?: readonly { nomes: readonly string[]; sentido?: 'entrada' | 'saida' | null; categoria: string; subcategoria: string; valorCentavos?: number | null }[]
  /** Decisões de comerciante/texto aprovadas por uma pessoa; só o gerador da base de conhecimento as usa. */
  decisoesAprovadas?: readonly { chaves: readonly string[]; sentido?: 'entrada' | 'saida' | null; categoria: string; subcategoria: string; natureza?: NaturezaAprovavel | null; valorCentavos?: number | null; origens?: readonly string[] | null }[]
  /**
   * Decisões sobre UMA COMPRA aprovadas uma a uma; só o gerador da base de conhecimento as usa, e só como impressão opaca. `estenderParcelas`: a decisão vale também
   * para as demais parcelas da mesma compra (mesmo banco, comerciante, data da compra e total de parcelas).
   */
  decisoesPorCompra?: readonly DecisaoPorCompraConfig[]
  /** Regras aprendidas no aplicativo e exportadas; só o gerador da base de conhecimento as usa. */
  regrasAprendidasExportadas?: readonly RegraAprendidaExportadaConfig[]
  /** Categoria de apresentação para PIX/TED sem finalidade conhecida: destino dos enviados e dos recebidos. */
  apresentacaoPixTed?: { enviados?: EntradaTaxonomia | null; recebidos?: EntradaTaxonomia | null; boletos?: EntradaTaxonomia | null } | null
  /** Classificações patrimoniais de ativos já aprovadas por uma pessoa; aplicadas pela classificação manual com aprendizado, sem pacote de conhecimento (`classificacoes-patrimoniais-aprovadas.ts`). */
  classificacoesPatrimoniaisAprovadas?: readonly { ativo: string; categoria: string; subcategoria: string }[]
}

export interface DecisaoPorCompraConfig {
  banco: 'c6' | 'santander' | 'itau'
  /** Descrição como a linha da fatura a traz (a mesma que o aplicativo mostra). */
  descricao: string
  parcela: { atual: number; total: number } | null
  /** Valor da linha com o sinal do documento (compra positiva, crédito negativo). */
  centavos: number
  /** "dd/mm" da compra. */
  dataCompra: string
  categoria: string
  subcategoria: string
  estenderParcelas?: boolean
}

export interface RegraAprendidaExportadaConfig {
  origemTipo: string
  sentido: 'entrada' | 'saida'
  modo: 'exata' | 'modelo'
  chave: string
  categoria: string
  subcategoria: string
  tipoEconomico: 'Despesa' | 'Receita' | null
}

export const SEM_COMPLEMENTO_REFERENCIA: ComplementoReferenciaLocal = { regras: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [] }

export interface ResultadoReferenciaDespesas {
  planoDeContasLidos: number
  tabRegrasLidas: number
  historicoClassificadoLido: number
  taxonomia: ResultadoImportacaoTaxonomia
  regras: ResultadoImportacaoRegras
  mapeamentoEmissor: ResultadoImportacaoMapeamentoEmissor
  reaproveitado: boolean
}

/**
 * Importa exclusivamente conhecimento de classificação. A aba Extrato só
 * fornece Descrição/Categoria/Subcategoria pelo extrator aprovado; datas,
 * contas e valores nunca chegam a esta função de persistência. As três
 * estruturas de referência são atualizadas numa única transação.
 */
export async function importarReferenciaDespesas(
  db: Kysely<Database>,
  bytes: Uint8Array,
  contrapartesSensiveis: readonly string[] = [],
  complemento: ComplementoReferenciaLocal = SEM_COMPLEMENTO_REFERENCIA
): Promise<ResultadoReferenciaDespesas> {
  const [planoDeContas, tabRegras, historicoClassificado] = await Promise.all([
    extrairPlanoDeContas(bytes),
    extrairTabRegras(bytes),
    extrairHistoricoClassificado(bytes)
  ])

  return db.transaction().execute(async (trx) => {
    // Categorias renomeadas/reorganizadas pelo usuário (alias persistente): o nome antigo da planilha entra já com o nome novo — nunca ressuscita.
    const alias = await mapaDeAliases(trx)
    const plano = aplicarAliasEmLista(alias, planoDeContas)
    const taxonomia = await importarTaxonomiaEmTransacao(trx, [...plano, ...aplicarAliasEmLista(alias, complemento.extensoesTaxonomia)])
    const regras = await importarRegrasEmTransacao(
      trx,
      aplicarAliasEmLista(alias, [...tabRegras, ...historicoClassificado, ...complemento.regras]),
      contrapartesSensiveis
    )
    const mapeamentoEmissor = await importarMapeamentoEmissorEmTransacao(trx, aplicarAliasEmLista(alias, complemento.mapeamentoCategoriaEmissor), plano)
    const reaproveitado =
      taxonomia.inseridas === 0 &&
      regras.inseridas === 0 &&
      regras.atualizadas === 0 &&
      mapeamentoEmissor.inseridas === 0 &&
      mapeamentoEmissor.atualizadas === 0

    return {
      planoDeContasLidos: planoDeContas.length,
      tabRegrasLidas: tabRegras.length,
      historicoClassificadoLido: historicoClassificado.length,
      taxonomia,
      regras,
      mapeamentoEmissor,
      reaproveitado
    }
  })
}
