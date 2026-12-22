import { normalizarChaveObservada } from './mapeamento-categoria-ativo.js'

/**
 * Classificação patrimonial ESTRUTURAL — domínio puro. Reconhece, por FATOS PÚBLICOS do ativo e da própria fonte, a classe de uma posição
 * convenção de código da B3 (ação ON/PN termina em 3–8; BDR termina em 32–35), bloco declarado pelo documento (BTG: "BDR", "Ações") e o indexador
 * do título do Tesouro Direto no nome. Não contém nenhum nome de categoria do usuário: a classe é só um rótulo técnico. Qual par Categoria/Subcategoria
 * cada classe recebe vem do pacote da base (`patrimonio.estrutural`), derivado e validado contra o catálogo do próprio usuário (unanimidade) — nunca
 * escrito aqui. Código terminado em 11 NÃO é classe estrutural (mistura FII, ETF e cripto): só catálogo ou decisão do usuário. Opções B3 seguem a regra
 * própria (`opcoes.ts`), mais forte e anterior.
 */
export type ClasseEstrutural =
  | 'acao-brasil'
  | 'bdr'
  | 'tesouro-selic'
  | 'tesouro-ipca'
  | 'tesouro-pre'
  // Renda fixa privada (S7): instrumento + indexador, ambos EXPLÍCITOS no nome; o par vem só da unanimidade do catálogo do usuário.
  | 'cra-pre'
  | 'cri-ipca'
  | 'deb-ipca'
  | 'lca-cdi'

export const CLASSES_ESTRUTURAIS: readonly ClasseEstrutural[] = ['acao-brasil', 'bdr', 'tesouro-selic', 'tesouro-ipca', 'tesouro-pre', 'cra-pre', 'cri-ipca', 'deb-ipca', 'lca-cdi']

type ClasseRendaFixaPrivada = Extract<ClasseEstrutural, 'cra-pre' | 'cri-ipca' | 'deb-ipca' | 'lca-cdi'>
const CLASSES_RENDA_FIXA_PRIVADA: readonly ClasseEstrutural[] = ['cra-pre', 'cri-ipca', 'deb-ipca', 'lca-cdi']

const dobrar = (texto: string) => texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * Instrumento (1ª palavra do nome) + indexador explícito. Conservadora: indexador ausente, ambíguo (IPCA e CDI juntos) ou combinação fora da tabela → `null`. Taxa sem indexador só vale
 * para CRA (pré-fixado), que é como o catálogo do usuário trata os seus CRAs de taxa fixa; o par final continua vindo da unanimidade do catálogo, não daqui.
 */
function classeRendaFixaPrivadaDaChave(chave: string): ClasseRendaFixaPrivada | null {
  const n = dobrar(chave)
  const primeira = n.split(/[^a-z0-9]+/)[0] ?? ''
  const ipca = /\bipca\b/.test(n)
  const cdi = /\bcdi\b/.test(n)
  const selic = /\bselic\b/.test(n)
  const comTaxa = /\d+(?:[.,]\d+)?\s*%/.test(n)
  if (primeira === 'cra') return !ipca && !cdi && !selic && (/\bpre\b/.test(n) || comTaxa) ? 'cra-pre' : null
  if (primeira === 'cri') return ipca && !cdi ? 'cri-ipca' : null
  if (primeira === 'deb' || primeira === 'debenture') return ipca && !cdi ? 'deb-ipca' : null
  if (primeira === 'lca') return cdi && !ipca ? 'lca-cdi' : null
  return null
}

/** O instrumento que o PRÓPRIO documento declara (Ativos: setor) confere com o da classe — evidência independente do nome. */
function instrumentoDeclaradoConfere(classe: ClasseRendaFixaPrivada, classeDeclarada: string | null): boolean {
  if (classeDeclarada === null) return false
  const d = dobrar(classeDeclarada)
  switch (classe) {
    case 'cra-pre':
      return d === 'cra'
    case 'cri-ipca':
      return d === 'cri'
    case 'deb-ipca':
      return d.startsWith('debenture')
    case 'lca-cdi':
      return d === 'lca'
  }
}

const codigo = (chave: string) => normalizarChaveObservada(chave).toUpperCase().replace(/\s+/g, '')

/** Só nome/código (sem o contexto do documento): usada pelo gerador da base para validar a classe contra o catálogo do usuário. */
export function classeEstruturalDaChave(chave: string): ClasseEstrutural | null {
  // Títulos do Tesouro pelo nome do instrumento: LFT = Selic, NTN-B = IPCA+, NTN-F = prefixado (definição do título, não inferência).
  if (/^\s*lft\b/i.test(chave)) return 'tesouro-selic'
  if (/^\s*ntn-?b\b/i.test(chave)) return 'tesouro-ipca'
  if (/^\s*ntn-?f\b/i.test(chave)) return 'tesouro-pre'
  const privada = classeRendaFixaPrivadaDaChave(chave)
  if (privada !== null) return privada
  if (/TESOURO/i.test(chave)) {
    if (/IPCA/i.test(chave)) return 'tesouro-ipca'
    if (/SELIC/i.test(chave)) return 'tesouro-selic'
    if (/PR[EÉ][\s-]?FIXAD|PREFIXAD/i.test(chave)) return 'tesouro-pre'
    return null
  }
  const c = codigo(chave)
  if (/^[A-Z]{4}3[2-5]$/.test(c)) return 'bdr'
  if (/^[A-Z]{4}[3-8]$/.test(c)) return 'acao-brasil'
  return null
}

export interface ContextoPosicaoEstrutural {
  /** `item_proposto.tipo` de origem da posição. */
  origemTipo: string
  /** Classe/bloco que o PRÓPRIO documento declara (BTG: bloco; Ativos: setor; XP: classe) — evidência, nunca inferida. */
  classeDeclarada: string | null
  /** Chave observada (código do ativo ou nome, como o documento traz). */
  chave: string
}

/**
 * A classe estrutural de uma posição, usando também o que o documento declara. Conservadora por desenho: na dúvida, `null` (fica para o catálogo,
 * a regra aprendida ou o usuário).
 */
export function classeEstruturalDaPosicao(ctx: ContextoPosicaoEstrutural): ClasseEstrutural | null {
  const porChave = classeEstruturalDaChave(ctx.chave)
  if (porChave !== null && porChave.startsWith('tesouro-')) return porChave
  switch (ctx.origemTipo) {
    case 'posicao-btg':
      if (ctx.classeDeclarada === 'BDR') return 'bdr'
      if (ctx.classeDeclarada === 'Ações' && porChave === 'acao-brasil') return 'acao-brasil'
      return null
    case 'posicao-ativos':
      if (porChave === 'bdr' || porChave === 'acao-brasil') return porChave
      // Renda fixa privada: nome (instrumento + indexador) E setor declarado pelo documento precisam concordar.
      if (porChave !== null && CLASSES_RENDA_FIXA_PRIVADA.includes(porChave) && instrumentoDeclaradoConfere(porChave as ClasseRendaFixaPrivada, ctx.classeDeclarada)) return porChave
      return null
    default:
      return null
  }
}

/**
 * D2 (aprovada pós-, opção b RESTRITA) — par da TAXONOMIA PADRÃO do produto (`taxonomia-padrao.ts`) para uma posição, usado SOMENTE quando nenhuma versão da
 * base de conhecimento está ativa ("Ativar depois", código ainda não informado). Com a base ativa, quem decide é o catálogo/classe da base (o par do usuário); uma
 * classe que a base não valida fica sem classificação — o padrão nunca preenche lacuna da taxonomia do usuário. Duas evidências, ambas conservadoras
 * 1. a classe estrutural já reconhecida por fatos públicos (`classeEstruturalDaPosicao`), cujo par padrão é a definição do instrumento;
 * 2. o INSTRUMENTO que o próprio documento declara, por igualdade exata a uma lista fechada (só rótulos observados no corpus real). Segmento de FII só vale com o
 *    código de fundo listado (4 letras + 11), porque o mesmo campo traz setor econômico para ações.
 * Nada aqui é nome de categoria do usuário.
 */
export interface ParPadraoPosicao {
  categoria: string
  subcategoria: string
  /** Proveniência gravada na classificação (`regra_padrao_chave`): qual evidência decidiu, sem dado do usuário. */
  chave: string
}

export const VERSAO_PAR_PADRAO_PATRIMONIAL = 1
const RF = 'Renda Fixa'
const RV = 'Renda Variável'

export const PAR_PADRAO_DA_CLASSE: Readonly<Record<ClasseEstrutural, { categoria: string; subcategoria: string }>> = {
  'acao-brasil': { categoria: RV, subcategoria: 'Ações Brasil' },
  bdr: { categoria: RV, subcategoria: 'Ações Internacionais' },
  'tesouro-selic': { categoria: RF, subcategoria: 'Tesouro Direto' },
  'tesouro-ipca': { categoria: RF, subcategoria: 'Tesouro Direto' },
  'tesouro-pre': { categoria: RF, subcategoria: 'Tesouro Direto' },
  'cra-pre': { categoria: RF, subcategoria: 'Crédito Privado' },
  'cri-ipca': { categoria: RF, subcategoria: 'Crédito Privado' },
  'deb-ipca': { categoria: RF, subcategoria: 'Crédito Privado' },
  'lca-cdi': { categoria: RF, subcategoria: 'Títulos Bancários' }
}

/** Instrumento declarado pelo documento → par padrão. Chave = rótulo exato (dobrado: sem acento, minúsculas). */
const INSTRUMENTO_DECLARADO: Readonly<Record<string, Readonly<Record<string, { categoria: string; subcategoria: string }>>>> = {
  'posicao-ativos': {
    'tesouro direto': { categoria: RF, subcategoria: 'Tesouro Direto' },
    'debenture incentivada': { categoria: RF, subcategoria: 'Crédito Privado' },
    cra: { categoria: RF, subcategoria: 'Crédito Privado' },
    cri: { categoria: RF, subcategoria: 'Crédito Privado' },
    lca: { categoria: RF, subcategoria: 'Títulos Bancários' }
  },
  'posicao-btg-renda-fixa': {
    debenture: { categoria: RF, subcategoria: 'Crédito Privado' },
    lca: { categoria: RF, subcategoria: 'Títulos Bancários' }
  }
}
/** Segmentos que só existem para fundo imobiliário (nunca setor econômico de ação), e só com código de fundo listado. */
const SEGMENTO_FII_ATIVOS: ReadonlySet<string> = new Set(['papeis', 'lajes corporativas', 'shoppings', 'imoveis industriais e logisticos'])

export function parPadraoDaPosicao(ctx: ContextoPosicaoEstrutural): ParPadraoPosicao | null {
  const classe = classeEstruturalDaPosicao(ctx)
  if (classe !== null) return { ...PAR_PADRAO_DA_CLASSE[classe], chave: `patrimonio-padrao:classe:${classe}` }
  if (ctx.classeDeclarada === null) return null
  const declarada = dobrar(ctx.classeDeclarada)
  const instrumento = INSTRUMENTO_DECLARADO[ctx.origemTipo]?.[declarada]
  if (instrumento !== undefined) return { ...instrumento, chave: `patrimonio-padrao:declarada:${ctx.origemTipo}:${declarada}` }
  if (ctx.origemTipo === 'posicao-ativos' && SEGMENTO_FII_ATIVOS.has(declarada) && /^[A-Z]{4}11$/.test(codigo(ctx.chave))) {
    return { categoria: RV, subcategoria: 'Fundos Imobiliários', chave: `patrimonio-padrao:declarada:segmento-fii` }
  }
  return null
}
