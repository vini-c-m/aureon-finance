import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarEstruturalBaseAtivo } from '../persistence/repositorio-base-conhecimento.js'
import { CATEGORIA_OPCOES, SUBCATEGORIA_OPCOES } from '../domain/opcoes.js'
import {
  chaveForteDe,
  consolidarProvas,
  familiaDaOrigem,
  provarClasseDaPosicao,
  type ClasseProvada,
  type EntradaProva,
  type FatosDocumentais,
  type ResultadoProva
} from '../domain/prova-documental-classificacao.js'
import type { ProvaClassificacaoPatrimonialIpc } from './ipc-contract.js'
import { carregarConferenciaOpcoesBtg } from './conferencia-opcoes-btg.js'

/**
 * Prova documental da classe das posições — SOMENTE LEITURA. Compara, para cada posição confirmada, a classe que os documentos
 * provam (domínio `prova-documental-classificacao.ts`) com a categoria que o Aureon aplicou. Nada é classificado, reclassificado, aprendido ou gravado aqui.
 */
const dobrar = (t: string): string => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '')

/**
 * Subcategoria que cada classe NÃO estrutural espera: a CATEGORIA APROVADA pelo usuário (BDI/Patrimonio.xlsx; opções:), não prova documental. FII tem dois nomes da MESMA
 * subcategoria: o da taxonomia do usuário (singular) e o da taxonomia padrão do produto (plural), que a D2 grava quando não há base ativa — nenhum dos dois é incoerência.
 */
const SUBCATEGORIA_ESPERADA: Readonly<Record<'fii' | 'fundo-di' | 'previdencia' | 'alternativo', readonly string[]>> = {
  fii: ['Fundo Imobiliário', 'Fundos Imobiliários'],
  'fundo-di': ['Pós-Fixada'],
  previdencia: ['Fundo de Previdência'],
  alternativo: ['Alternativo']
}

/**
 * A categoria aplicada combina com a classe PROVADA? `null` = nada a comparar (classe estrutural sem par na base instalada: nunca "coerente" por omissão). Pura e só de leitura.
 */
export function categoriaCoerenteComClasse(
  classe: ClasseProvada,
  aplicada: { categoria: string; subcategoria: string | null },
  parEstrutural: ReadonlyMap<ClasseProvada, string>
): boolean | null {
  if (classe === 'opcao') return aplicada.categoria === CATEGORIA_OPCOES && aplicada.subcategoria === SUBCATEGORIA_OPCOES
  const doPar = parEstrutural.get(classe)
  const esperadas = classe === 'fii' || classe === 'fundo-di' || classe === 'previdencia' || classe === 'alternativo' ? SUBCATEGORIA_ESPERADA[classe] : doPar === undefined ? undefined : [doPar]
  if (esperadas === undefined) return null
  return aplicada.subcategoria !== null && esperadas.some((e) => dobrar(aplicada.subcategoria!) === dobrar(e))
}

export interface LinhaProvaPosicao {
  id: number
  origemTipo: string
  chave: string
  valorCentavos: number
  categoria: string | null
  subcategoria: string | null
  resultado: ResultadoProva
  /** `true` quando provada e a subcategoria aplicada é a esperada para a classe; `null` quando não se aplica (sem prova, conflito, sem categoria ou classe sem par instalado). */
  categoriaCoerente: boolean | null
}

type Linha = { id: number; origemTipo: string; v: number; payload: string; categoria: string | null; subcategoria: string | null }

function fatosDe(l: Linha): FatosDocumentais | null {
  const p = JSON.parse(l.payload) as Record<string, unknown>
  const s = (k: string): string | null => (typeof p[k] === 'string' ? (p[k] as string) : null)
  switch (l.origemTipo) {
    case 'posicao-ativos':
      return { origemTipo: l.origemTipo, chave: s('ativo') ?? '', nome: s('ativo') ?? '', classeDeclarada: s('setor'), tipoOpcao: s('opcao'), taxa: null }
    case 'posicao-btg':
      return { origemTipo: l.origemTipo, chave: s('codigoAtivo') ?? '', nome: s('nomeAtivo') ?? '', classeDeclarada: s('classeAtivo'), tipoOpcao: null, taxa: null }
    case 'posicao-btg-renda-fixa':
      return { origemTipo: l.origemTipo, chave: s('codigoAtivo') ?? '', nome: s('nomeAtivo') ?? '', classeDeclarada: s('classeAtivo'), tipoOpcao: null, taxa: s('taxa') }
    case 'posicao-btg-fundos':
      return { origemTipo: l.origemTipo, chave: s('nomeAtivo') ?? '', nome: s('nomeAtivo') ?? '', classeDeclarada: null, tipoOpcao: null, taxa: null }
    case 'posicao-xp':
      return { origemTipo: l.origemTipo, chave: s('nomeAtivo') ?? '', nome: s('nomeAtivo') ?? '', classeDeclarada: s('classeAtivo'), tipoOpcao: null, taxa: null }
    default:
      return null
  }
}

export async function provarClassificacaoDasPosicoes(db: Kysely<Database>): Promise<LinhaProvaPosicao[]> {
  const rows = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .leftJoin('classificacao_financeira as cf', 'cf.entidade_definitiva_id', 'ed.id')
    .where('ed.tipo', '=', 'posicao-observada')
    .where('ed.excluida_em', 'is', null)
    .where('dp.excluido_em', 'is', null)
    .select(['ed.id as id', 'ip.tipo as origemTipo', 'ed.valor_principal_centavos as v', 'ed.payload_json as payload', 'cf.categoria as categoria', 'cf.subcategoria as subcategoria'])
    .execute()

  const estrutural = await listarEstruturalBaseAtivo(db)
  const parEstrutural = new Map<ClasseProvada, string>([...estrutural.entries()].map(([classe, par]) => [classe as ClasseProvada, par.subcategoria]))

  // Opções da planilha confirmadas linha a linha pelo bloco de opções do BTG: a outra fonte CONFIRMA a classe provada, não a cria.
  const conferencia = await carregarConferenciaOpcoesBtg(db)
  const confirmadasPeloBtg = new Set(conferencia.pareamento.pares.map((p) => p.ativosId))

  const prontos: Array<{ linha: Linha; fatos: FatosDocumentais; entrada: EntradaProva }> = []
  for (const l of rows) {
    const fatos = fatosDe(l)
    const familia = familiaDaOrigem(l.origemTipo)
    if (fatos === null || familia === null) continue
    prontos.push({ linha: l, fatos, entrada: { id: l.id, familia, chaveForte: chaveForteDe(fatos.chave, l.origemTipo), propria: provarClasseDaPosicao(fatos), ...(confirmadasPeloBtg.has(l.id) ? { corroboracao: { familia: 'btg' as const, regra: 'btg:opcoes-pareada' } } : {}) } })
  }
  const consolidado = consolidarProvas(prontos.map((p) => p.entrada))

  return prontos.map(({ linha, fatos }) => {
    const resultado = consolidado.get(linha.id)!
    const categoriaCoerente = resultado.status === 'provada' && linha.categoria !== null
      ? categoriaCoerenteComClasse(resultado.classe, { categoria: linha.categoria, subcategoria: linha.subcategoria }, parEstrutural)
      : null
    return { id: linha.id, origemTipo: linha.origemTipo, chave: fatos.chave, valorCentavos: Math.abs(linha.v), categoria: linha.categoria, subcategoria: linha.subcategoria, resultado, categoriaCoerente }
  })
}

export async function obterProvaClassificacaoPatrimonial(db: Kysely<Database>): Promise<ProvaClassificacaoPatrimonialIpc> {
  const linhas = await provarClassificacaoDasPosicoes(db)
  const grupo = () => ({ posicoes: 0, ativos: new Set<string>() })
  const g = { duas: grupo(), uma: grupo(), semProva: grupo(), conflito: grupo(), divergente: grupo(), semCategoria: grupo() }
  const soma = (x: { posicoes: number; ativos: Set<string> }, l: LinhaProvaPosicao) => {
    x.posicoes += 1
    x.ativos.add(chaveForteDe(l.chave, l.origemTipo) ?? `${l.origemTipo}|${l.chave.trim().toLowerCase()}`)
  }
  for (const l of linhas) {
    if (l.categoria === null) soma(g.semCategoria, l)
    if (l.resultado.status === 'conflito') soma(g.conflito, l)
    else if (l.resultado.status === 'sem-prova') soma(g.semProva, l)
    else if (l.categoriaCoerente === false) soma(g.divergente, l)
    else soma(l.resultado.forca === 'duas-fontes' ? g.duas : g.uma, l)
  }
  const out = (x: { posicoes: number; ativos: Set<string> }) => ({ posicoes: x.posicoes, ativos: x.ativos.size })
  const { ativos: opcoesAtivos, pareamento } = await carregarConferenciaOpcoesBtg(db)
  return {
    ...(opcoesAtivos.length > 0
      ? { opcoesBtg: { posicoesAtivos: opcoesAtivos.length, pareadas: pareamento.pares.length, divergentes: pareamento.divergenciasQualitativas.length, semPar: pareamento.ativosSemPar.length } }
      : {}),
    totalPosicoes: linhas.length,
    provadaDuasFontes: out(g.duas),
    provadaUmaFonte: out(g.uma),
    semProva: out(g.semProva),
    conflito: out(g.conflito),
    categoriaDivergente: out(g.divergente),
    semCategoria: out(g.semCategoria)
  }
}
