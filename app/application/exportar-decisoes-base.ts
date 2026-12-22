import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { BANCO_POR_ORIGEM } from '../domain/impressao-compra.js'
import { obterIdentidadeCompra } from '../persistence/repositorio-identidade-compra.js'
import type { DecisoesExportadas } from './gerar-base-conhecimento.js'
import type { DecisaoPorCompraConfig, RegraAprendidaExportadaConfig } from './importar-referencia-despesas.js'

/**
 * Exporta as decisões que a pessoa tomou NO APLICATIVO para a próxima versão oficial do pacote (ferramenta do PUBLICADOR; nunca roda no aplicativo do usuário).
 * Uma instalação limpa com esse pacote reaplica as mesmas decisões sem planilha nem arquivo local:
 * - regra aprendida ATIVA ("lembrar"): vai inteira (origem + sentido + modo + texto → destino). Candidata, suspensa ou desativada não vai — não é decisão confirmada;
 * - classificação MANUAL de uma linha de fatura de cartão (classificação individual ou em lote sem "lembrar"): vira decisão daquela COMPRA (impressão `linha`; parcelada,
 *   também `plano`, para as parcelas seguintes). Linha classificada por regra aprendida não vai como compra: a regra já a cobre.
 * Classificação manual fora de fatura de cartão (PIX/TED/boleto de extrato) não tem identidade de compra segura: é contada como não exportada, nunca generalizada.
 *
 * Só leitura. O resultado contém texto e valor: o chamador grava FORA do repositório.
 */
export interface ResultadoExportacaoDecisoes {
  decisoes: Required<DecisoesExportadas>
  contagem: { aprendidas: number; compras: number; manuaisForaDeFatura: number; manuaisSemIdentidade: number; categoriasUsuario: number; categoriasUsuarioPatrimonio: number; aliases: number }
}

export async function exportarDecisoesDoAplicativo(db: Kysely<Database>): Promise<ResultadoExportacaoDecisoes> {
  const aprendidas: RegraAprendidaExportadaConfig[] = []
  const regras = await db
    .selectFrom('regra_aprendida_classificacao_transacao')
    .select(['origem_tipo', 'sentido', 'modo_chave', 'chave_normalizada', 'categoria', 'subcategoria', 'tipo_economico'])
    .where('status', '=', 'ativa')
    .orderBy('id')
    .execute()
  for (const r of regras) {
    if ((r.sentido !== 'entrada' && r.sentido !== 'saida') || (r.modo_chave !== 'exata' && r.modo_chave !== 'modelo')) continue
    const tipoEconomico = r.tipo_economico === 'Despesa' || r.tipo_economico === 'Receita' ? r.tipo_economico : null
    aprendidas.push({ origemTipo: r.origem_tipo, sentido: r.sentido, modo: r.modo_chave, chave: r.chave_normalizada, categoria: r.categoria, subcategoria: r.subcategoria, tipoEconomico })
  }

  const manuais = await db
    .selectFrom('classificacao_financeira as cf')
    .innerJoin('entidade_definitiva as ed', 'ed.id', 'cf.entidade_definitiva_id')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .select(['ed.id as entidadeId', 'ip.tipo as origemTipo', 'cf.categoria', 'cf.subcategoria'])
    .where('cf.origem', '=', 'manual')
    .where('cf.regra_aprendida_transacao_id', 'is', null)
    .where('cf.categoria', 'is not', null)
    .where('cf.subcategoria', 'is not', null)
    .where('ed.tipo', '=', 'transacao')
    .where('ed.excluida_em', 'is', null)
    .orderBy('ed.id')
    .execute()
  const compras: DecisaoPorCompraConfig[] = []
  let manuaisForaDeFatura = 0
  let manuaisSemIdentidade = 0
  for (const m of manuais) {
    if (BANCO_POR_ORIGEM[m.origemTipo] === undefined) {
      manuaisForaDeFatura += 1
      continue
    }
    const id = await obterIdentidadeCompra(db, m.entidadeId)
    if (id === null || id.dataCompra === null) {
      manuaisSemIdentidade += 1
      continue
    }
    compras.push({ banco: id.banco, descricao: id.descricao, parcela: id.parcela, centavos: id.centavos, dataCompra: id.dataCompra, categoria: m.categoria!, subcategoria: m.subcategoria!, estenderParcelas: id.parcela !== null })
  }
  // Categorias que o usuário criou e renomeações ativas (um alias DESFEITO não vai: a pessoa voltou ao nome original).
  const categoriasUsuario = (await db.selectFrom('categoria_taxonomia').select(['categoria', 'subcategoria']).where('origem', '=', 'usuario').orderBy('categoria').orderBy('subcategoria').execute()).map((c) => ({ categoria: c.categoria, subcategoria: c.subcategoria }))
  const categoriasUsuarioPatrimonio = (await db.selectFrom('categoria_taxonomia_patrimonial').select(['categoria', 'subcategoria']).where('origem', '=', 'usuario').orderBy('categoria').orderBy('subcategoria').execute()).map((c) => ({ categoria: c.categoria, subcategoria: c.subcategoria }))
  const aliasesCategoria = (await db.selectFrom('categoria_alias').select(['categoria_antiga', 'subcategoria_antiga', 'categoria_nova', 'subcategoria_nova']).where('estado', '=', 'ativa').where('dominio', '=', 'despesas').orderBy('id').execute()).map((a) => ({
    de: { categoria: a.categoria_antiga, subcategoria: a.subcategoria_antiga },
    para: { categoria: a.categoria_nova, subcategoria: a.subcategoria_nova }
  }))
  return {
    decisoes: { decisoesPorCompra: compras, regrasAprendidasExportadas: aprendidas, categoriasUsuario, categoriasUsuarioPatrimonio, aliasesCategoria },
    contagem: { aprendidas: aprendidas.length, compras: compras.length, manuaisForaDeFatura, manuaisSemIdentidade, categoriasUsuario: categoriasUsuario.length, categoriasUsuarioPatrimonio: categoriasUsuarioPatrimonio.length, aliases: aliasesCategoria.length }
  }
}
