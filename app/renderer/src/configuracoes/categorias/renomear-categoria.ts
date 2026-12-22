import type { AliasCategoriaIpc, AureonApi, CategoriaEditavelIpc, DominioCategoriaIpc } from '../../../../application/ipc-contract'
import { agrupar, caminhoDaRenomeacao, chaveDoPar, mesmoNome, somarPrevias, type Caminho, type ResumoPrevia } from './modelo'

/**
 * Mudar o nome de uma categoria INTEIRA: a operação existente (par a par, cada uma numa transação, com histórico e desfazer) aplicada a cada subcategoria. Não há canal
 * novo nem gravação nova. Como o conjunto não é uma transação só:
 *  1. CONFERE TUDO antes (nomes, colisão com outra categoria, cada subcategoria); qualquer recusa = nada é gravado;
 *  2. ao confirmar, relê a lista e as prévias: se algo mudou desde a conferência, nada é gravado;
 *  3. se parar no meio, devolve exatamente o que mudou e o que falta, e permite CONTINUAR ou VOLTAR o que mudou.
 */
export type ApiCategorias = Pick<AureonApi, 'categorias' | 'categoriasGestao'>

export interface Passo {
  item: CategoriaEditavelIpc
  caminho: Caminho
}
export interface PlanoCategoria {
  dominio: DominioCategoriaIpc
  de: string
  para: string
  passos: Passo[]
  resumo: ResumoPrevia
}
export type Conferencia = { ok: true; plano: PlanoCategoria } | { ok: false; mensagem: string }

const NADA = 'Nada foi alterado.'
const FALHA = `Não foi possível conferir agora. ${NADA}`
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`

async function contexto(api: ApiCategorias, dominio: DominioCategoriaIpc): Promise<{ lista: CategoriaEditavelIpc[]; aliases: AliasCategoriaIpc[] | null; haGestao: boolean }> {
  const haGestao = dominio === 'despesas' && typeof api.categoriasGestao?.aliases === 'function'
  const [lista, aliases] = await Promise.all([api.categorias.listar(dominio), haGestao ? api.categoriasGestao.aliases().catch(() => null) : Promise.resolve(null)])
  return { lista, aliases, haGestao }
}

export async function conferirCategoria(api: ApiCategorias, dominio: DominioCategoriaIpc, de: string, paraDigitado: string): Promise<Conferencia> {
  const para = paraDigitado.replace(/\s+/g, ' ').trim()
  if (para === '') return { ok: false, mensagem: 'Preencha o nome.' }
  if (para === de) return { ok: false, mensagem: `O nome novo é igual ao atual. ${NADA}` }
  try {
    const { lista, aliases, haGestao } = await contexto(api, dominio)
    const grupos = agrupar(lista)
    const grupo = grupos.find((g) => g.categoria === de)
    if (!grupo) return { ok: false, mensagem: `Essa categoria não existe mais. ${NADA}` }
    if (grupos.some((g) => g.categoria !== de && mesmoNome(g.categoria, para))) return { ok: false, mensagem: `Já existe uma categoria com esse nome. ${NADA}` }
    const passos: Passo[] = []
    for (const item of grupo.itens) {
      const caminho = caminhoDaRenomeacao(dominio, item, aliases, haGestao)
      if (caminho === null) return { ok: false, mensagem: `Esta categoria tem subcategorias que não podem mudar de nome. ${NADA}` }
      passos.push({ item, caminho })
    }
    const porGestao = passos.filter((p) => p.caminho === 'gestao')
    if (porGestao.length > 0 && mesmoNome(de, para)) return { ok: false, mensagem: `O nome novo é igual ao atual: maiúsculas e acentos não contam. ${NADA}` }
    const previas = []
    for (const { item } of porGestao) {
      const previa = await api.categoriasGestao.previa({ de: { categoria: de, subcategoria: item.subcategoria }, para: { categoria: para, subcategoria: item.subcategoria } })
      if (!previa.existe) return { ok: false, mensagem: `A subcategoria “${item.subcategoria}” não existe mais. ${NADA}` }
      if (previa.destinoExiste) return { ok: false, mensagem: `Já existe “${para} › ${item.subcategoria}”. ${NADA}` }
      previas.push(previa)
    }
    return { ok: true, plano: { dominio, de, para, passos, resumo: somarPrevias(previas) } }
  } catch {
    return { ok: false, mensagem: porqueInvalido(para) ?? FALHA }
  }
}

/** O processo principal recusa nomes inválidos lançando: a mensagem diz o que conferir sem reinterpretar a regra. */
function porqueInvalido(nome: string): string | null {
  return [...nome].length > 60 ? `O nome é longo demais (máximo 60 caracteres). ${NADA}` : null
}

/** Uma mudança já gravada, com o que é preciso para voltá-la pela própria operação existente. */
export interface Mudanca {
  de: string
  para: string
  subcategoria: string
  caminho: Caminho
  aliasId: number | null
}
export interface Andamento {
  dominio: DominioCategoriaIpc
  de: string
  para: string
  feitas: Mudanca[]
  faltam: string[]
  mensagem: string
}
export type Aplicacao = { estado: 'completa'; feitas: Mudanca[] } | { estado: 'recusada'; mensagem: string } | { estado: 'parcial'; andamento: Andamento }

async function aplicarPasso(api: ApiCategorias, dominio: DominioCategoriaIpc, de: string, para: string, passo: Passo): Promise<{ ok: true; mudanca: Mudanca } | { ok: false; mensagem: string }> {
  const { subcategoria } = passo.item
  const par = { de: { categoria: de, subcategoria }, para: { categoria: para, subcategoria } }
  try {
    if (passo.caminho === 'direta') {
      const r = await api.categorias.renomear({ dominio, ...par })
      return r.ok ? { ok: true, mudanca: { de, para, subcategoria, caminho: 'direta', aliasId: null } } : { ok: false, mensagem: r.mensagem }
    }
    const r = await api.categoriasGestao.renomear({ ...par, permitirMesclar: false }) // nunca junta categorias por aqui
    return r.ok ? { ok: true, mudanca: { de, para, subcategoria, caminho: 'gestao', aliasId: r.aliasId } } : { ok: false, mensagem: r.mensagem }
  } catch {
    return { ok: false, mensagem: 'Não foi possível salvar agora.' }
  }
}

/** A chamada que falhou pode ter sido gravada antes de a resposta se perder: o que vale é o que a lista diz. */
async function reconferirFalha(api: ApiCategorias, dominio: DominioCategoriaIpc, de: string, para: string, passo: Passo): Promise<Mudanca | null> {
  try {
    const { lista, aliases } = await contexto(api, dominio)
    const chaves = new Set(lista.map(chaveDoPar))
    const { subcategoria } = passo.item
    if (chaves.has(chaveDoPar({ categoria: de, subcategoria })) || !chaves.has(chaveDoPar({ categoria: para, subcategoria }))) return null
    const alias = aliases?.find((a) => a.estado === 'ativa' && a.de.categoria === de && a.de.subcategoria === subcategoria && a.para.categoria === para)
    return { de, para, subcategoria, caminho: passo.caminho, aliasId: alias?.id ?? null }
  } catch {
    return null
  }
}

export async function aplicarCategoria(api: ApiCategorias, plano: PlanoCategoria, jaFeitas: readonly Mudanca[] = []): Promise<Aplicacao> {
  const feitas: Mudanca[] = [...jaFeitas]
  for (let i = 0; i < plano.passos.length; i++) {
    const passo = plano.passos[i]!
    const r = await aplicarPasso(api, plano.dominio, plano.de, plano.para, passo)
    const mudanca = r.ok ? r.mudanca : await reconferirFalha(api, plano.dominio, plano.de, plano.para, passo)
    if (mudanca) {
      feitas.push(mudanca)
      continue
    }
    const mensagem = r.ok ? '' : r.mensagem
    if (feitas.length === 0) return { estado: 'recusada', mensagem: `${mensagem} ${NADA}` }
    return { estado: 'parcial', andamento: { dominio: plano.dominio, de: plano.de, para: plano.para, feitas, faltam: plano.passos.slice(i).map((p) => p.item.subcategoria), mensagem } }
  }
  return { estado: 'completa', feitas }
}

/** Confirmação da pessoa: confere tudo de novo (a lista pode ter mudado) e só então grava. */
export async function confirmarCategoria(api: ApiCategorias, plano: PlanoCategoria): Promise<Aplicacao> {
  const agora = await conferirCategoria(api, plano.dominio, plano.de, plano.para)
  if (!agora.ok) return { estado: 'recusada', mensagem: agora.mensagem }
  const mesmas = (p: PlanoCategoria) => p.passos.map((x) => chaveDoPar(x.item)).sort().join('\u0001')
  if (mesmas(agora.plano) !== mesmas(plano)) return { estado: 'recusada', mensagem: `A lista de subcategorias mudou desde a conferência. Confira de novo. ${NADA}` }
  return aplicarCategoria(api, agora.plano)
}

/** Continua uma mudança que parou no meio: só o que ainda está com o nome antigo, conferido de novo. */
export async function continuarCategoria(api: ApiCategorias, a: Andamento): Promise<Aplicacao> {
  try {
    const { lista, aliases, haGestao } = await contexto(api, a.dominio)
    const restantes = lista.filter((i) => i.categoria === a.de)
    const passos: Passo[] = []
    for (const item of restantes) {
      const caminho = caminhoDaRenomeacao(a.dominio, item, aliases, haGestao)
      const destinoOcupado = lista.some((i) => i.categoria === a.para && mesmoNome(i.subcategoria, item.subcategoria))
      if (caminho === null || destinoOcupado) return { estado: 'parcial', andamento: { ...a, faltam: restantes.map((r) => r.subcategoria), mensagem: `“${item.subcategoria}” não pode mudar de nome agora.` } }
      passos.push({ item, caminho })
    }
    return await aplicarCategoria(api, { dominio: a.dominio, de: a.de, para: a.para, passos, resumo: { lancamentos: 0, outros: 0 } }, a.feitas)
  } catch {
    return { estado: 'parcial', andamento: { ...a, mensagem: 'Não foi possível continuar agora.' } }
  }
}

export type Volta = { estado: 'completa' } | { estado: 'parcial'; andamento: Andamento }

/** Volta o que mudou, da última para a primeira, pelo Desfazer existente (ou pelo nome, no que nada usava). */
export async function voltarCategoria(api: ApiCategorias, a: Andamento): Promise<Volta> {
  const feitas = [...a.feitas]
  const voltaram: string[] = []
  while (feitas.length > 0) {
    const m = feitas[feitas.length - 1]!
    let mensagem: string | null = null
    try {
      if (m.aliasId !== null) {
        const r = await api.categoriasGestao.desfazer(m.aliasId)
        if (!r.ok) mensagem = r.mensagem
      } else {
        const r = await api.categorias.renomear({ dominio: a.dominio, de: { categoria: m.para, subcategoria: m.subcategoria }, para: { categoria: m.de, subcategoria: m.subcategoria } })
        if (!r.ok) mensagem = r.mensagem
      }
    } catch {
      mensagem = 'Não foi possível voltar agora.'
    }
    if (mensagem !== null) return { estado: 'parcial', andamento: { ...a, feitas, faltam: [...a.faltam, ...voltaram], mensagem } }
    feitas.pop()
    voltaram.push(m.subcategoria)
  }
  return { estado: 'completa' }
}

export const textoDoAndamento = (a: Andamento): string =>
  `A mudança parou no meio: ${plural(a.feitas.length, 'subcategoria já está', 'subcategorias já estão')} em “${a.para}” (${a.feitas.map((f) => f.subcategoria).join(', ')}) e ${plural(a.faltam.length, 'continua', 'continuam')} em “${a.de}” (${a.faltam.join(', ')}). Nenhum valor mudou.`
