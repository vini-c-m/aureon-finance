import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import type { ConteudoBaseConhecimento } from '../domain/base-conhecimento.js'
import { chaveParCategoria } from '../domain/categoria-usuario.js'

/**
 * As personalizações de categoria que viajam num pacote gerado a partir das decisões do aplicativo: as RENOMEAÇÕES (alias) e as categorias que o usuário CRIOU.
 *
 * Instalação aditiva e idempotente, sempre a favor do que a pessoa já decidiu NESTE banco:
 *  - alias: se já existe um alias (ativo OU desfeito) para o mesmo par antigo, o local vence e o caso é contado — o pacote nunca sobrescreve nem ressuscita uma decisão local;
 *  - categoria do usuário: entra com origem `usuario` (continua editável) só se o par ainda não existe.
 * Nada é apagado e nenhuma classificação é tocada aqui (a reavaliação, que vem depois, aplica o alias ao gravar).
 */
export interface ResultadoPersonalizacoesBase {
  aliasesCriados: number
  aliasesLocaisVencem: number
  categoriasCriadas: number
}

export async function aplicarPersonalizacoesDoPacote(db: Kysely<Database>, conteudo: ConteudoBaseConhecimento, agora: string = new Date().toISOString()): Promise<ResultadoPersonalizacoesBase> {
  const aliases = conteudo.despesas.aliases ?? []
  const categorias = conteudo.despesas.categoriasUsuario ?? []
  const categoriasPatrimonio = conteudo.patrimonio.categoriasUsuario ?? []
  const resultado: ResultadoPersonalizacoesBase = { aliasesCriados: 0, aliasesLocaisVencem: 0, categoriasCriadas: 0 }
  if (aliases.length === 0 && categorias.length === 0 && categoriasPatrimonio.length === 0) return resultado

  await db.transaction().execute(async (trx) => {
    const locais = await trx.selectFrom('categoria_alias').select(['categoria_antiga', 'subcategoria_antiga', 'categoria_nova', 'subcategoria_nova', 'estado']).where('dominio', '=', 'despesas').execute()
    const porAntigo = new Map(locais.map((l) => [chaveParCategoria(l.categoria_antiga, l.subcategoria_antiga), l] as const))
    for (const a of aliases) {
      const local = porAntigo.get(chaveParCategoria(a.de.categoria, a.de.subcategoria))
      if (local) {
        // mesma decisão já gravada = nada a fazer; decisão diferente (ou desfeita pela pessoa) = o local vence e é contado
        const igual = local.estado === 'ativa' && chaveParCategoria(local.categoria_nova, local.subcategoria_nova) === chaveParCategoria(a.para.categoria, a.para.subcategoria)
        if (!igual) {
          resultado.aliasesLocaisVencem += 1
          // As regras do pacote já vêm com o NOME NOVO DELE; a decisão local (ativa) para o mesmo conceito vence encadeando: nome do pacote → nome local. Nunca sobrescreve o alias local.
          const chavePacote = chaveParCategoria(a.para.categoria, a.para.subcategoria)
          if (local.estado === 'ativa' && chavePacote !== chaveParCategoria(local.categoria_nova, local.subcategoria_nova) && !porAntigo.has(chavePacote)) {
            const cadeia = await trx
              .insertInto('categoria_alias')
              .values({ dominio: 'despesas', categoria_antiga: a.para.categoria, subcategoria_antiga: a.para.subcategoria, categoria_nova: local.categoria_nova, subcategoria_nova: local.subcategoria_nova, estado: 'ativa', criado_em: agora, desfeito_em: null })
              .returning('id')
              .executeTakeFirstOrThrow()
            await trx.insertInto('categoria_alias_historico').values({ alias_id: cadeia.id, acao: 'renomear', detalhe_json: JSON.stringify({ de: a.para, para: { categoria: local.categoria_nova, subcategoria: local.subcategoria_nova }, origem: 'pacote-segue-decisao-local' }), alterado_em: agora }).execute()
            porAntigo.set(chavePacote, { categoria_antiga: a.para.categoria, subcategoria_antiga: a.para.subcategoria, categoria_nova: local.categoria_nova, subcategoria_nova: local.subcategoria_nova, estado: 'ativa' })
            resultado.aliasesCriados += 1
          }
        }
        continue
      }
      const inserido = await trx
        .insertInto('categoria_alias')
        .values({ dominio: 'despesas', categoria_antiga: a.de.categoria, subcategoria_antiga: a.de.subcategoria, categoria_nova: a.para.categoria, subcategoria_nova: a.para.subcategoria, estado: 'ativa', criado_em: agora, desfeito_em: null })
        .returning('id')
        .executeTakeFirstOrThrow()
      await trx.insertInto('categoria_alias_historico').values({ alias_id: inserido.id, acao: 'renomear', detalhe_json: JSON.stringify({ de: a.de, para: a.para, origem: 'pacote' }), alterado_em: agora }).execute()
      resultado.aliasesCriados += 1
    }

    const existentes = new Set((await trx.selectFrom('categoria_taxonomia').select(['categoria', 'subcategoria']).execute()).map((e) => chaveParCategoria(e.categoria, e.subcategoria)))
    for (const c of categorias) {
      const chave = chaveParCategoria(c.categoria, c.subcategoria)
      // um par que este banco renomeou para outro nome (alias local ativo) não volta a existir como categoria
      if (existentes.has(chave) || porAntigo.get(chave)?.estado === 'ativa') continue
      await trx.insertInto('categoria_taxonomia').values({ categoria: c.categoria, subcategoria: c.subcategoria, criado_em: agora, origem: 'usuario' }).execute()
      existentes.add(chave)
      resultado.categoriasCriadas += 1
    }

    const existentesPatrimonio = new Set((await trx.selectFrom('categoria_taxonomia_patrimonial').select(['categoria', 'subcategoria']).execute()).map((e) => chaveParCategoria(e.categoria, e.subcategoria)))
    for (const c of categoriasPatrimonio) {
      const chave = chaveParCategoria(c.categoria, c.subcategoria)
      if (existentesPatrimonio.has(chave)) continue
      await trx.insertInto('categoria_taxonomia_patrimonial').values({ categoria: c.categoria, subcategoria: c.subcategoria, criado_em: agora, origem: 'usuario' }).execute()
      existentesPatrimonio.add(chave)
      resultado.categoriasCriadas += 1
    }
  })
  return resultado
}
