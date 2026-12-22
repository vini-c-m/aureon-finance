import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { NomeCategoriaInvalidoError, normalizarNomeCategoria } from '../domain/categoria-usuario.js'
import { TAXONOMIA_PADRAO_DESPESAS, TAXONOMIA_PADRAO_PATRIMONIAL } from '../domain/taxonomia-padrao.js'
import { listarPadraoDespesasEfetivo } from './taxonomia-padrao.js'
import type { EntradaTaxonomia } from '../domain/taxonomia.js'
import { CategoriaError, criarCategoria, excluirCategoria, listarCategorias, renomearCategoria, type DominioCategoria } from '../persistence/repositorio-categorias-usuario.js'
import { aplicarAlias, desfazerRenomeacao, listarAliases, mapaDeAliases, previaRenomeacao, renomearPar, RenomeacaoCategoriaRecusadaError } from '../persistence/repositorio-categoria-alias.js'
import { chaveParCategoria } from '../domain/categoria-usuario.js'
import type { AliasCategoriaIpc, ParCategoriaIpc, PreviaRenomeacaoCategoriaIpc, RenomearCategoriaGestaoInput, ResultadoRenomearCategoriaGestaoIpc, CategoriaEditavelIpc, CriarCategoriaIpcInput, ExcluirCategoriaIpcInput, RenomearCategoriaIpcInput, ResultadoCategoriaIpc } from './ipc-contract.js'

/**
 * Categorias e subcategorias editáveis pelo usuário (Despesas/Receitas e Patrimônio). Fronteira de IPC: valida a entrada, nunca
 * confia no renderer, devolve mensagem pronta (o renderer não interpreta texto). Regras de produto: criar é livre dentro do
 * vocabulário (nome válido e par inédito); renomear/excluir só vale para o que o usuário criou e que ainda não foi usado.
 */
const PADRAO_POR_DOMINIO: Record<DominioCategoria, readonly EntradaTaxonomia[]> = {
  despesas: TAXONOMIA_PADRAO_DESPESAS,
  // A padrão patrimonial também é gravada no banco (FK da regra aprendida), mas o RÓTULO é "Padrão do Aureon" — o padrão vence na listagem
  // a persistência não muda.
  patrimonial: TAXONOMIA_PADRAO_PATRIMONIAL
}

const MENSAGENS: Record<string, string> = {
  'ja-existe': 'Já existe uma categoria com esse nome e essa subcategoria.',
  'nao-existe': 'Essa categoria não existe mais.',
  'somente-leitura': 'Essa categoria vem da sua planilha de referência ou do padrão do Aureon e não pode ser alterada aqui.',
  'em-uso': 'Essa categoria já foi usada em classificações. Reclassifique esses lançamentos antes de alterá-la.',
  vazio: 'Preencha o nome.',
  longo: 'O nome é longo demais (máximo 60 caracteres).',
  'caractere-invalido': 'O nome tem caracteres inválidos.',
  erro: 'Não foi possível salvar a categoria.'
}

export function validarDominio(valor: unknown): DominioCategoria {
  if (valor !== 'despesas' && valor !== 'patrimonial') throw new TypeError('dominio-invalido')
  return valor
}

const falha = (codigo: Extract<ResultadoCategoriaIpc, { ok: false }>['codigo'], detalhe: string = codigo): ResultadoCategoriaIpc => ({ ok: false, codigo, mensagem: MENSAGENS[detalhe] ?? MENSAGENS['erro']! })

function traduzir(e: unknown): ResultadoCategoriaIpc {
  if (e instanceof NomeCategoriaInvalidoError) return falha('invalido', e.motivo)
  if (e instanceof CategoriaError) return falha(e.codigo)
  return falha('erro')
}

/** Padrão do código sem os pares que o usuário renomeou/moveu (o par novo já está persistido). Só Despesas tem alias. */
async function padraoEfetivo(db: Kysely<Database>, d: DominioCategoria): Promise<readonly EntradaTaxonomia[]> {
  if (d !== 'despesas') return PADRAO_POR_DOMINIO[d]
  const alias = await mapaDeAliases(db)
  return (await listarPadraoDespesasEfetivo(db)).filter((e) => !alias.has(chaveParCategoria(e.categoria, e.subcategoria)))
}

export async function listarCategoriasIpc(db: Kysely<Database>, dominio: unknown): Promise<CategoriaEditavelIpc[]> {
  const d = validarDominio(dominio)
  return listarCategorias(db, d, await padraoEfetivo(db, d))
}

// ----- Gestão: renomear/reorganizar categorias de Despesas, inclusive as já usadas -----
const MENSAGENS_GESTAO: Record<string, string> = {
  'nao-existe': 'Essa categoria não existe mais.',
  'ja-existe': 'Já existe uma categoria com esse nome. Confirme se quer juntar as duas.',
  igual: 'O nome novo é igual ao atual.',
  invalido: 'Confira os nomes: não podem ficar vazios nem ter caracteres inválidos.',
  erro: 'Não foi possível salvar a mudança.'
}
const parValido = (p: ParCategoriaIpc | undefined): ParCategoriaIpc => ({ categoria: normalizarNomeCategoria(p?.categoria, 'categoria'), subcategoria: normalizarNomeCategoria(p?.subcategoria, 'subcategoria') })

export async function previaRenomeacaoCategoriaIpc(db: Kysely<Database>, input: { de: ParCategoriaIpc; para: ParCategoriaIpc }): Promise<PreviaRenomeacaoCategoriaIpc> {
  return previaRenomeacao(db, await padraoEfetivo(db, 'despesas'), parValido(input?.de), parValido(input?.para))
}

export async function renomearCategoriaGestaoIpc(db: Kysely<Database>, input: RenomearCategoriaGestaoInput): Promise<ResultadoRenomearCategoriaGestaoIpc> {
  try {
    const r = await renomearPar(db, { padrao: await padraoEfetivo(db, 'despesas'), de: parValido(input?.de), para: parValido(input?.para), permitirMesclar: input?.permitirMesclar === true })
    return { ok: true, ...r }
  } catch (e) {
    if (e instanceof NomeCategoriaInvalidoError) return { ok: false, codigo: 'invalido', mensagem: MENSAGENS_GESTAO['invalido']! }
    if (e instanceof RenomeacaoCategoriaRecusadaError) return { ok: false, codigo: e.codigo === 'em-uso-por-outro-alias' ? 'erro' : e.codigo, mensagem: MENSAGENS_GESTAO[e.codigo] ?? MENSAGENS_GESTAO['erro']! }
    console.error('[aureon] falha ao renomear categoria.')
    return { ok: false, codigo: 'erro', mensagem: MENSAGENS_GESTAO['erro']! }
  }
}

export async function listarAliasesCategoriaIpc(db: Kysely<Database>): Promise<AliasCategoriaIpc[]> {
  return listarAliases(db)
}

export async function desfazerRenomeacaoCategoriaIpc(db: Kysely<Database>, aliasId: unknown): Promise<ResultadoRenomearCategoriaGestaoIpc> {
  if (typeof aliasId !== 'number' || !Number.isInteger(aliasId) || aliasId < 1) return { ok: false, codigo: 'invalido', mensagem: MENSAGENS_GESTAO['invalido']! }
  try {
    const r = await desfazerRenomeacao(db, aliasId, await padraoEfetivo(db, 'despesas'))
    return { ok: true, ...r }
  } catch (e) {
    if (e instanceof RenomeacaoCategoriaRecusadaError) return { ok: false, codigo: e.codigo === 'em-uso-por-outro-alias' ? 'erro' : e.codigo, mensagem: MENSAGENS_GESTAO[e.codigo] ?? MENSAGENS_GESTAO['erro']! }
    console.error('[aureon] falha ao desfazer renomeação.')
    return { ok: false, codigo: 'erro', mensagem: MENSAGENS_GESTAO['erro']! }
  }
}

void aplicarAlias

export async function criarCategoriaIpc(db: Kysely<Database>, input: CriarCategoriaIpcInput): Promise<ResultadoCategoriaIpc> {
  try {
    const dominio = validarDominio(input?.dominio)
    await criarCategoria(db, dominio, await padraoEfetivo(db, dominio), normalizarNomeCategoria(input.categoria, 'categoria'), normalizarNomeCategoria(input.subcategoria, 'subcategoria'))
    return { ok: true }
  } catch (e) {
    return traduzir(e)
  }
}

export async function renomearCategoriaIpc(db: Kysely<Database>, input: RenomearCategoriaIpcInput): Promise<ResultadoCategoriaIpc> {
  try {
    const dominio = validarDominio(input?.dominio)
    await renomearCategoria(
      db,
      dominio,
      await padraoEfetivo(db, dominio),
      { categoria: normalizarNomeCategoria(input.de?.categoria, 'categoria'), subcategoria: normalizarNomeCategoria(input.de?.subcategoria, 'subcategoria') },
      { categoria: normalizarNomeCategoria(input.para?.categoria, 'categoria'), subcategoria: normalizarNomeCategoria(input.para?.subcategoria, 'subcategoria') }
    )
    return { ok: true }
  } catch (e) {
    return traduzir(e)
  }
}

export async function excluirCategoriaIpc(db: Kysely<Database>, input: ExcluirCategoriaIpcInput): Promise<ResultadoCategoriaIpc> {
  try {
    const dominio = validarDominio(input?.dominio)
    await excluirCategoria(db, dominio, await padraoEfetivo(db, dominio), normalizarNomeCategoria(input.categoria, 'categoria'), normalizarNomeCategoria(input.subcategoria, 'subcategoria'))
    return { ok: true }
  } catch (e) {
    return traduzir(e)
  }
}
