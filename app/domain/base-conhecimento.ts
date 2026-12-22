import { createHash } from 'node:crypto'
import { decisoesDeCartaoValidas, type DecisaoDeCartao } from './regra-cartao.js'
import { normalizarPalavraChave, type EntradaRegra, type EntradaTaxonomia } from './taxonomia.js'
import { REGRAS_PADRAO } from './regras-padrao.js'
import { ehIntermediario } from './intermediarios.js'
import { SUFIXO_PLANO, qualificadorDePlano } from './chave-historico.js'
import { normalizarNomeProva } from './prova-transferencia-propria.js'
import { TAXONOMIA_PADRAO_DESPESAS } from './taxonomia-padrao.js'
import { ALERTA_APRESENTACAO_BOLETO, ALERTA_APRESENTACAO_PIX_TED, ALERTA_DECISAO_APROVADA, ALVO_NATUREZA_SEM_DESTINO, alertaNatureza, alertaOrigem, alertaValor, type NaturezaAprovavel } from './decisoes-aprovadas.js'
import type { TipoImpressaoCompra } from './impressao-compra.js'
import { ALERTA_CLASSE_COMERCIANTE, ALERTA_CONTRAPARTE_APROVADA, CLASSES_COMERCIANTE, MIN_COMPRAS_CLASSE, PUREZA_MINIMA_CLASSE, PUREZA_SUGESTAO_CLASSE } from './classes-comerciante.js'
import { PREFIXO_CREDITO_CONTA_SALARIO } from './conta-salario.js'
import { PADROES_APLICACAO_AUTOMATICA_POR_ORIGEM, PADROES_PAGAMENTO_FATURA_POR_ORIGEM, PADROES_RESGATE_TESOURO_POR_ORIGEM } from './tipo-economico-automatico.js'
import { classeEstruturalDaChave, CLASSES_ESTRUTURAIS, type ClasseEstrutural } from './classificacao-patrimonial-estrutural.js'

/**
 * Base de conhecimento inicial — domínio PURO. Transforma as referências históricas do usuário (planilhas de Despesas e de
 * Investimentos) no CONTEÚDO LÓGICO de um pacote privado: taxonomia, regras de texto com sentido, mapeamento do emissor C6 e catálogo
 * de ativos. Sem disco, sem banco, sem log.
 *
 * Duas camadas, nunca misturadas:
 * - PÚBLICA (código, Git): rótulos institucionais e padrões estruturais que não dependem de quem é o usuário (`regras-padrao.ts`
 *   `tipo-economico-automatico.ts`, `conta-salario.ts`, `opcoes.ts`). Nada daqui entra no pacote; só é usado para ANOTAR sobreposições.
 * - PRIVADA (este conteúdo, só dentro do pacote cifrado): tudo o que é do usuário.
 *
 * Princípios:
 * - Nada de histórico financeiro: só texto-chave → Categoria/Subcategoria (+ sentido). Data, conta, banco, valores, quantidade, carteira e
 *   contagem de ocorrências nunca entram. Chave que carrega data ou valor de um lançamento passado é EXCLUÍDA (não é padrão, é registro).
 * - Nada é resolvido por maioria nem renomeado: a categoria original fica registrada; equivalência automática só por grafia, com UM único
 *   candidato na taxonomia do próprio usuário. Divergência, ambiguidade, placeholder e palavra genérica viram `necessita_revisao` + conflito.
 * - Determinístico: a mesma entrada (em qualquer ordem) produz o mesmo conteúdo e o mesmo hash.
 * - Exceção controlada (M3, "mesma compra"): uma decisão sobre UMA compra entra só como impressão opaca (hash de banco + comerciante + parcela + valor +
 *   data/mês — `impressao-compra.ts`), nunca com valor, data ou banco em claro. Ela não é padrão: vale só para aquela compra (e suas parcelas).
 */

export const ESQUEMA_CONTEUDO_BASE = 1

export type SentidoBase = 'entrada' | 'saida'
export type OrigemRegraBase = 'tab-regras' | 'historico' | 'complemento' | 'classe' | 'aprovada'
export type DominioBase = 'despesas' | 'patrimonio'

export interface ParCategoria {
  categoria: string
  subcategoria: string
}

export interface EntradaRegraComSentido extends EntradaRegra {
  sentido: SentidoBase | null
  /** Impressão opaca da COMPRA (não da parcela) de que a linha vem — só para contar evidência independente; nunca entra no pacote. */
  ancora?: string | null
  /** Total de parcelas quando a linha do histórico é uma parcela. */
  plano?: number | null
}

/**
 * Equivalência APROVADA por uma pessoa: o par que o usuário usou no histórico (`de`) significa o par do Plano de Contas (`para`). Nunca é inferida: só entra
 * por decisão explícita (configuração local aprovada), e só quando `de` não existe na taxonomia e `para` existe. As equivalências AMBÍGUAS (mais de um candidato,
 * nome diferente sem prova de que é o mesmo conceito) continuam como conflito e aguardam a aprovação do usuário — o gerador não escolhe.
 */
export interface EquivalenciaAprovada {
  de: ParCategoria
  para: ParCategoria
}

/**
 * Contraparte APROVADA por uma pessoa para PIX/TED: o(s) nome(s) com que ela aparece no extrato e o destino escolhido. Vem só da configuração local privada
 * (nunca do código nem do Git). `nomes` lista as formas do mesmo nome (inteira e cortada pelo banco); `sentido` ausente = vale nos dois sentidos bancários.
 * Não é regra de finalidade: é a decisão de agrupar essa contraparte nesse destino.
 */
export interface ContraparteAprovada {
  nomes: readonly string[]
  sentido?: SentidoBase | null
  categoria: string
  subcategoria: string
  /** A decisão só vale para este valor absoluto exato (recebimento recorrente de valor fixo); ausente = qualquer valor. */
  valorCentavos?: number | null
}

/**
 * Decisão de COMERCIANTE/TEXTO aprovada por uma pessoa: trechos de texto (comerciante, rótulo bancário) e o destino. Prevalece sobre o histórico do usuário, mesmo quando
 * ele está em conflito — é a decisão consciente de quem manda. `natureza` (só `PagamentoFatura`) declara que o lançamento é pagamento de fatura de cartão: não vira despesa nova.
 */
export interface DecisaoAprovada {
  chaves: readonly string[]
  sentido?: SentidoBase | null
  categoria: string
  subcategoria: string
  natureza?: NaturezaAprovavel | null
  valorCentavos?: number | null
  /**
   * Escopo por EMISSOR (origem da linha, ex.: `lancamento-fatura-c6`): a decisão só vale nas linhas dessas origens; ausente = todas. É como se decide "Uber no cartão
   * C6" sem estender a decisão ao Uber de outro cartão.
   */
  origens?: readonly string[] | null
}

/**
 * Decisão sobre UMA COMPRA, já reduzida à impressão opaca (`impressao-compra.ts`) — nunca o valor nem a data em claro. `categoria === ''` marca uma linha da
 * planilha que o usuário NÃO classificou: conta para a multiplicidade e para o conflito, nunca decide.
 */
export interface ImpressaoCompraFonte {
  impressao: string
  tipo: TipoImpressaoCompra
  categoria: string
  subcategoria: string
}

/** Decisão de COMPRA no pacote: vale só para a compra (ou a compra parcelada) daquela impressão. `conflito` = parcelas da mesma compra com destinos diferentes. */
export interface CompraBase {
  impressao: string
  tipo: TipoImpressaoCompra
  origem: 'aprovada' | 'historico'
  alvo: ParCategoria
  estado: 'ativa' | 'conflito'
  /** Quantas linhas iguais (mesma impressão) o usuário classificou: mais linhas iguais na fatura do que isto = não aplica (não se sabe qual é qual). */
  multiplicidade: number
}

/**
 * Regra APRENDIDA no aplicativo ("lembrar", M4) exportada para o pacote: mesma identidade da regra local (origem + sentido + modo + texto) e mesma derivação de
 * padrão. Só regras ATIVAS (já confirmadas por decisão humana) são exportadas. A regra local, quando existe, sempre vence.
 */
export interface AprendidaBase {
  origemTipo: string
  sentido: SentidoBase
  modo: 'exata' | 'modelo'
  chave: string
  alvo: ParCategoria
  tipoEconomico: 'Despesa' | 'Receita' | null
}

/**
 * Categoria de APRESENTAÇÃO para PIX/TED sem finalidade conhecida: um destino para os enviados (saída bancária) e outro para os recebidos (entrada bancária).
 * É só organização visual, editável: NÃO prova receita, despesa, investimento nem transferência própria e nunca vence outra regra.
 */
export interface ApresentacaoPixTed {
  enviados?: ParCategoria | null
  recebidos?: ParCategoria | null
  /** Pagamento de boleto sem decisão específica (saída bancária). Boleto de fatura de cartão é decisão aprovada à parte, com natureza. */
  boletos?: ParCategoria | null
}

/**
 * Renomeação de categoria feita pelo usuário: o par `de` passou a se chamar `para`. É aplicada a TODAS as fontes antes de montar (o pacote nasce com os nomes novos) e viaja no
 * conteúdo para que uma instalação limpa esconda o nome antigo que o código ainda traz na taxonomia padrão.
 */
export interface AliasCategoriaBase {
  de: ParCategoria
  para: ParCategoria
}

export interface FontesBaseConhecimento {
  despesas: {
    planoDeContas: readonly EntradaTaxonomia[]
    tabRegras: readonly EntradaRegra[]
    historico: readonly EntradaRegraComSentido[]
    regrasComplementares: readonly EntradaRegra[]
    extensoesTaxonomia: readonly EntradaTaxonomia[]
    mapeamentoCategoriaEmissor: readonly EntradaRegra[]
    equivalenciasAprovadas?: readonly EquivalenciaAprovada[]
    contrapartesAprovadas?: readonly ContraparteAprovada[]
    decisoesAprovadas?: readonly DecisaoAprovada[]
    apresentacaoPixTed?: ApresentacaoPixTed | null
    /** Compras da planilha do usuário (impressões `mes`/`plano`) e compras aprovadas uma a uma (`linha`/`plano`). */
    comprasHistorico?: readonly ImpressaoCompraFonte[]
    comprasAprovadas?: readonly ImpressaoCompraFonte[]
    /** Regras aprendidas no aplicativo, exportadas pelo publicador. */
    aprendidasExportadas?: readonly AprendidaBase[]
    /** Renomeações do usuário e categorias que ele criou (destinos válidos das decisões exportadas). */
    aliases?: readonly AliasCategoriaBase[]
    categoriasUsuario?: readonly ParCategoria[]
  }
  patrimonio: {
    taxonomia: readonly EntradaTaxonomia[]
    mapeamentoAtivos: readonly EntradaRegra[]
    /** Categorias patrimoniais criadas pelo usuário. */
    categoriasUsuario?: readonly ParCategoria[]
  }
}

/**
 * - `placeholder_concorrente`: o usuário marcou "Analisar" para esta palavra-chave (ou uma que a contém/está contida nela) e o histórico
 *   traz uma classificação — as duas decisões dele coexistem; a base não escolhe.
 * - `suporte_insuficiente`: regra derivada SÓ do histórico e apoiada por menos de `MIN_APOIO_INDEPENDENTE` compras independentes (as parcelas de uma
 *   compra são UMA decisão). Uma decisão isolada do usuário não é prova de padrão: a regra fica preservada no pacote, mas não classifica sozinha — e
 *   por não ser conflito, também não bloqueia regras mais gerais (ex.: a palavra-chave explícita da TabRegras do mesmo comerciante).
 * - `intermediario`: regra derivada SÓ do histórico cujo texto é de marketplace/intermediário de pagamento. A plataforma não identifica a finalidade: a decisão do
 *   usuário fica preservada no pacote, mas não classifica sozinha (e, por não ser conflito, não bloqueia regras mais gerais).
 * - `pureza_insuficiente`: regra de CLASSE de comerciante cujo histórico do usuário tem o mesmo destino em 75–95% das compras: não decide sozinha, só vira
 *   sugestão de 1 clique (a pessoa confirma).
 * - `revisao_comprovada`: falso positivo comprovado por evidência auditada (lista explícita, versionada, passada pelo gerador).
 */
export type MotivoRevisaoBase =
  | 'placeholder'
  | 'placeholder_concorrente'
  | 'alvo_fora_da_taxonomia'
  | 'equivalencia_ambigua'
  | 'alvos_divergentes'
  | 'palavra_generica'
  | 'suporte_insuficiente'
  | 'intermediario'
  | 'pureza_insuficiente'
  | 'revisao_comprovada'

/** Falso positivo comprovado: a regra continua no pacote (decisão do usuário preservada), mas em revisão. A evidência nunca traz valor ou nome. */
export interface RevisaoComprovada {
  chave: string
  evidencia: string
}

/**
 * Falsos positivos COMPROVADOS por auditoria do corpus real (docs: auditoria de classificação, out/2026). A regra do usuário fica no
 * pacote, mas em revisão — nunca apagada nem trocada. Só a chave (termo genérico, não pessoal) e uma evidência sem valor nem nome.
 */
export const REVISOES_COMPROVADAS: readonly RevisaoComprovada[] = [
  { chave: 'azul', evidencia: 'palavra curta que casou com estabelecimento de outro ramo (posto de combustível) no corpus real' }
]

/** Alertas não bloqueiam a regra; ficam para a etapa que aplica (ex.: chave curta casa só como palavra inteira — E2). */
export type AlertaBase =
  | 'chave_curta'
  | 'sobreposicao_estrutural'
  | 'sufixo_parcela_removido'
  | 'classe_comerciante'
  | 'contraparte_aprovada'
  | 'decisao_aprovada'
  | 'apresentacao_pix_ted'
  | 'apresentacao_boleto'
  | `natureza:${string}`
  | `valor:${number}`
  | `origem:${string}`

export type EstadoRegraBase = 'ativa' | 'necessita_revisao'

export interface RegraBase {
  chave: string
  /** `null` = a fonte não comprova o sentido (TabRegras, complemento ou linha ambígua): vale para os dois. */
  sentido: SentidoBase | null
  /** Alvo efetivo: o par da taxonomia (exato ou por equivalência de grafia) — ou o par original quando não há nenhum. */
  alvo: ParCategoria
  /** Pares exatamente como o usuário os registrou (nunca reescritos). */
  alvosOriginais: ParCategoria[]
  origens: OrigemRegraBase[]
  estado: EstadoRegraBase
  motivos: MotivoRevisaoBase[]
  alertas: AlertaBase[]
}

export interface MapeamentoBase {
  chave: string
  alvo: ParCategoria
  alvosOriginais: ParCategoria[]
  estado: EstadoRegraBase
  motivos: MotivoRevisaoBase[]
}

export interface EquivalenciaBase {
  dominio: DominioBase
  de: ParCategoria
  para: ParCategoria
  /** `grafia`: mesma palavra com acento/caixa/plural diferente e UM só candidato; `aprovada`: decisão humana explícita. */
  criterio: 'grafia' | 'aprovada'
}

export type ConflitoBase =
  | { dominio: DominioBase; tipo: 'alvos_divergentes'; chave: string; alvos: Array<{ alvo: ParCategoria; sentido: SentidoBase | null }> }
  | { dominio: DominioBase; tipo: 'equivalencia_ambigua'; de: ParCategoria; candidatos: ParCategoria[] }
  | { dominio: DominioBase; tipo: 'alvo_fora_da_taxonomia'; alvo: ParCategoria; regras: number }
  | { dominio: DominioBase; tipo: 'placeholder'; alvo: ParCategoria; regras: number }
  | { dominio: DominioBase; tipo: 'palavra_generica'; chave: string }
  | { dominio: DominioBase; tipo: 'placeholder_com_classificacao'; chave: string; chavePlaceholder: string; alvos: ParCategoria[] }
  | { dominio: DominioBase; tipo: 'revisao_comprovada'; chave: string; evidencia: string }
  | { dominio: DominioBase; tipo: 'grafia_divergente'; variantes: ParCategoria[] }
  | { dominio: DominioBase; tipo: 'subcategoria_em_mais_de_uma_categoria'; subcategoria: string; categorias: string[] }
  | { dominio: DominioBase; tipo: 'estrutural_divergente'; classe: ClasseEstrutural; alvos: ParCategoria[] }

/**
 * Classe estrutural patrimonial (código B3, bloco do documento, indexador do Tesouro) → o par do USUÁRIO que ela recebe. DERIVADA do catálogo do
 * próprio usuário, só quando TODAS as entradas ativas daquela classe apontam para o mesmo par (unanimidade); divergência vira conflito e a classe
 * fica sem par (nunca por maioria). `evidencias` é só a contagem de entradas do catálogo que sustentam a classe.
 */
export interface EstruturalPatrimonialBase {
  classe: ClasseEstrutural
  alvo: ParCategoria
  evidencias: number
}

export interface ConteudoBaseConhecimento {
  esquema: typeof ESQUEMA_CONTEUDO_BASE
  despesas: { taxonomia: ParCategoria[]; regras: RegraBase[]; mapeamentoEmissor: MapeamentoBase[]; compras?: CompraBase[]; aprendidas?: AprendidaBase[]; aliases?: AliasCategoriaBase[]; categoriasUsuario?: ParCategoria[]; /** v9: decisões de cartão da fatura (quatro últimos dígitos) — conhecimento privado do usuário, só dentro do pacote protegido. */ regrasCartao?: DecisaoDeCartao[] }
  patrimonio: { taxonomia: ParCategoria[]; catalogo: MapeamentoBase[]; estrutural: EstruturalPatrimonialBase[]; categoriasUsuario?: ParCategoria[] }
  equivalencias: EquivalenciaBase[]
  conflitos: ConflitoBase[]
}

/** Só contagens (sem texto): é o que pode aparecer em terminal ou relatório. */
export interface ResumoBaseConhecimento {
  /** `regrasAguardandoEvidencia`: parte de `regrasEmRevisao` que só espera uma 2ª compra independente (nenhum conflito). */
  despesas: { taxonomia: number; regrasAtivas: number; regrasEmRevisao: number; regrasAguardandoEvidencia: number; mapeamentoEmissor: number; chavesSanitizadas: number; excluidasPorDadoHistorico: number; sufixoParcelaRemovido: number; comprasAtivas?: number; comprasEmConflito?: number; aprendidas?: number; descartadasExportadas?: number; aliases?: number; categoriasUsuario?: number }
  patrimonio: { taxonomia: number; catalogoAtivo: number; catalogoEmRevisao: number; estruturais: number }
  equivalencias: number
  conflitosPorTipo: Record<string, number>
}

export interface ResultadoMontagemBase {
  conteudo: ConteudoBaseConhecimento
  resumo: ResumoBaseConhecimento
}

// ───────────────────────── camada pública (só para anotar) ─────────────────────────

/** Prefixos institucionais já cobertos pela camada pública (código). Uma regra privada que começa por um deles recebe só um ALERTA. */
export function prefixosEstruturaisPublicos(): string[] {
  const prefixos = new Set<string>([
    ...REGRAS_PADRAO.map((r) => r.prefixo),
    PREFIXO_CREDITO_CONTA_SALARIO,
    ...Object.values(PADROES_PAGAMENTO_FATURA_POR_ORIGEM).flat(),
    ...Object.values(PADROES_RESGATE_TESOURO_POR_ORIGEM).flat(),
    ...Object.values(PADROES_APLICACAO_AUTOMATICA_POR_ORIGEM).flat()
  ])
  return [...prefixos].sort()
}

// ───────────────────────── normalizações ─────────────────────────

const PLACEHOLDERS = new Set(['analisar'])
const ehPlaceholder = (p: ParCategoria) => PLACEHOLDERS.has(p.categoria.trim().toLowerCase()) || PLACEHOLDERS.has(p.subcategoria.trim().toLowerCase())

/** Sufixo de parcela do histórico ("X 02/06"): o documento separa a parcela da descrição, então a chave útil é "X". */
const SUFIXO_PARCELA = /\s+\d{1,2}\/\d{1,2}$/

/** Data, valor monetário ou dia + mês por extenso numa chave: é dado de um lançamento passado, não parte do padrão. */
const DADO_HISTORICO = [/(?:r\$\s*)?-?\d{1,3}(?:\.\d{3})+,\d{2}(?!\d)/, /(?:r\$\s*)?-?\d+,\d{2}(?!\d)/, /(?<!\d)\d{1,2}\/\d{1,2}(?:\/\d{2,4})?(?!\d)/, /(?<!\d)\d{1,2}\s+(?:jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)\b/, /\b\d{4}-\d{2}-\d{2}\b/]
export const contemDadoHistorico = (texto: string) => DADO_HISTORICO.some((r) => r.test(texto.toLowerCase()))

/**
 * Remove da chave SÓ os fragmentos de data/valor (minimização), preservando a parte descritiva — "08 set uber* trip 10,76" → "uber* trip".
 * Descartar a linha inteira apagaria a evidência de divergência que ela carrega (uma regra curta ficaria ativa sem a contraprova do próprio
 * histórico do usuário). Determinístico; o resultado volta a ser normalizado.
 */
export function removerDadoHistorico(chave: string): string {
  const padroes = DADO_HISTORICO.map((r) => new RegExp(r.source, 'g'))
  let t = chave.toLowerCase()
  for (const r of padroes) t = t.replace(r, ' ')
  return normalizarPalavraChave(t.replace(/(^|\s)[-–:;,.]+(?=\s|$)/g, ' '))
}

/** Palavras de operação bancária: uma chave feita SÓ delas não identifica ninguém (ex.: "pagamento de boleto"). */
const VOCABULARIO_OPERACAO = new Set([
  'pagamento', 'pagto', 'pgto', 'de', 'do', 'da', 'dos', 'das', 'em', 'para', 'por', 'boleto', 'boletos', 'outros', 'outras', 'banco', 'bancos',
  'pix', 'enviado', 'enviada', 'recebido', 'recebida', 'agendado', 'agendada', 'devolvido', 'ted', 'doc', 'tef', 'transferencia', 'transferência',
  'transf', 'compra', 'compras', 'cartao', 'cartão', 'debito', 'débito', 'deb', 'credito', 'crédito', 'mc', 'visa', 'canais', 'internet', 'conta'
])
export function ehPalavraGenerica(chave: string): boolean {
  if (chave.length <= 2 || /^\d+$/.test(chave)) return true
  const tokens = chave.split(/[^\p{L}\p{N}]+/u).filter((t) => t !== '')
  return tokens.length > 0 && tokens.every((t) => VOCABULARIO_OPERACAO.has(t))
}

export const TAMANHO_CHAVE_CURTA = 4

const ESCAPAR_REGEX = /[.*+?^${}()|[\]\\]/g

/** Substring simples; chave curta exige fronteira (nem letra nem dígito) dos dois lados. */
export function chaveCasaNoTexto(textoNormalizado: string, chave: string): boolean {
  if (chave.length === 0) return false
  if (chave.length > TAMANHO_CHAVE_CURTA) return textoNormalizado.includes(chave)
  const escapada = chave.replace(ESCAPAR_REGEX, '\\$&')
  return new RegExp('(?<![\\p{L}\\p{N}])' + escapada + '(?![\\p{L}\\p{N}])', 'u').test(textoNormalizado)
}

/** Compras independentes que o histórico precisa trazer, com o mesmo alvo, para uma regra derivada SÓ dele decidir sozinha. */
export const MIN_APOIO_INDEPENDENTE = 2

/** Forma gráfica: sem acento, sem caixa, hífen/barra como espaço, espaços colapsados e plural simples ("s" final de palavra ≥ 4 letras). */
export function formaGrafica(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[-_/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map((p) => (p.length >= 4 && p.endsWith('s') ? p.slice(0, -1) : p))
    .join(' ')
}

const chavePar = (p: ParCategoria) => `${p.categoria}\u0000${p.subcategoria}`
const chaveForma = (p: ParCategoria) => `${formaGrafica(p.categoria)}\u0000${formaGrafica(p.subcategoria)}`
const limparPar = (p: ParCategoria): ParCategoria => ({ categoria: p.categoria.trim(), subcategoria: p.subcategoria.trim() })
const compararPar = (a: ParCategoria, b: ParCategoria) => a.categoria.localeCompare(b.categoria) || a.subcategoria.localeCompare(b.subcategoria)
const compararTexto = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const unicosOrdenados = <T>(itens: readonly T[], chave: (t: T) => string, comparar: (a: T, b: T) => number): T[] => {
  const mapa = new Map<string, T>()
  for (const i of itens) if (!mapa.has(chave(i))) mapa.set(chave(i), i)
  return [...mapa.values()].sort(comparar)
}

function taxonomiaUnica(entradas: readonly EntradaTaxonomia[]): ParCategoria[] {
  return unicosOrdenados(
    entradas.map(limparPar).filter((p) => p.categoria !== '' && p.subcategoria !== ''),
    chavePar,
    compararPar
  )
}

/** Conflitos da PRÓPRIA taxonomia: variantes de grafia do mesmo par e subcategoria repetida em categorias diferentes. */
function conflitosDaTaxonomia(dominio: DominioBase, taxonomia: readonly ParCategoria[]): ConflitoBase[] {
  const conflitos: ConflitoBase[] = []
  const porForma = new Map<string, ParCategoria[]>()
  for (const p of taxonomia) porForma.set(chaveForma(p), [...(porForma.get(chaveForma(p)) ?? []), p])
  for (const variantes of porForma.values()) if (variantes.length > 1) conflitos.push({ dominio, tipo: 'grafia_divergente', variantes: [...variantes].sort(compararPar) })
  // Mesma subcategoria (pela forma gráfica) sob categorias de forma DIFERENTE — ex.: "Fundo de Previdência" em Renda Fixa e em Renda Variável.
  const porSub = new Map<string, { subcategoria: string; categorias: Map<string, string> }>()
  for (const p of taxonomia) {
    const f = formaGrafica(p.subcategoria)
    const atual = porSub.get(f) ?? { subcategoria: p.subcategoria, categorias: new Map<string, string>() }
    if (!atual.categorias.has(formaGrafica(p.categoria))) atual.categorias.set(formaGrafica(p.categoria), p.categoria)
    porSub.set(f, atual)
  }
  for (const { subcategoria, categorias } of porSub.values()) {
    if (categorias.size < 2) continue
    conflitos.push({ dominio, tipo: 'subcategoria_em_mais_de_uma_categoria', subcategoria, categorias: [...categorias.values()].sort(compararTexto) })
  }
  return conflitos
}

type Resolucao = { alvo: ParCategoria; motivo: MotivoRevisaoBase | null; equivalencia: EquivalenciaBase | null; candidatos?: ParCategoria[] }

/** Alvo exato na taxonomia; senão equivalência de grafia com UM candidato; senão revisão. Nunca escolhe entre candidatos. */
function resolverAlvo(dominio: DominioBase, original: ParCategoria, taxonomia: readonly ParCategoria[], porPar: ReadonlySet<string>): Resolucao {
  if (ehPlaceholder(original)) return { alvo: original, motivo: 'placeholder', equivalencia: null }
  if (porPar.has(chavePar(original))) return { alvo: original, motivo: null, equivalencia: null }
  const candidatos = taxonomia.filter((t) => chaveForma(t) === chaveForma(original))
  if (candidatos.length === 1) return { alvo: candidatos[0]!, motivo: null, equivalencia: { dominio, de: original, para: candidatos[0]!, criterio: 'grafia' } }
  if (candidatos.length > 1) return { alvo: original, motivo: 'equivalencia_ambigua', equivalencia: null, candidatos }
  return { alvo: original, motivo: 'alvo_fora_da_taxonomia', equivalencia: null }
}

interface EntradaPreparada {
  chave: string
  sentido: SentidoBase | null
  origem: OrigemRegraBase
  /** Âncora de independência (ver `EntradaRegraComSentido.ancora`); `null` = cada linha conta como observação própria. */
  ancora: string | null
  plano: number | null
  original: ParCategoria
  resolucao: Resolucao
  alertas: AlertaBase[]
}

const compativeis = (a: SentidoBase | null, b: SentidoBase | null) => a === null || b === null || a === b

/**
 * Agrupa entradas por (chave, sentido, alvo efetivo) e marca divergência: duas entradas da MESMA chave, com sentidos compatíveis e alvos
 * diferentes, são conflito — inclusive quando uma delas está fora da taxonomia (é evidência real do usuário). Placeholder não conta como alvo.
 * Sentidos opostos com alvos diferentes NÃO são conflito: é o caso da compra parcelada × estorno da mesma loja.
 */
function agruparRegras(dominio: DominioBase, entradas: readonly EntradaPreparada[], revisoes: readonly RevisaoComprovada[] = []): { regras: RegraBase[]; conflitos: ConflitoBase[] } {
  const porChave = new Map<string, EntradaPreparada[]>()
  for (const e of entradas) porChave.set(e.chave, [...(porChave.get(e.chave) ?? []), e])
  // "Analisar" é dúvida explícita do usuário: vale para a própria chave e para chaves que a contêm ou estão contidas nela (só estas poucas
  // chaves de placeholder entram na comparação por contenção — nunca todas as chaves entre si).
  const chavesPlaceholder = [...new Set(entradas.filter((e) => e.resolucao.motivo === 'placeholder').map((e) => e.chave))]
  const placeholderDe = (chave: string) => chavesPlaceholder.find((p) => p === chave || chave.includes(p) || p.includes(chave))
  const revisaoDe = new Map(revisoes.map((r) => [normalizarPalavraChave(r.chave), r]))

  const regras: RegraBase[] = []
  const conflitos: ConflitoBase[] = []
  for (const [chave, grupo] of porChave) {
    const placeholder = placeholderDe(chave)
    const revisao = revisaoDe.get(chave)
    if (revisao) conflitos.push({ dominio, tipo: 'revisao_comprovada', chave, evidencia: revisao.evidencia })
    if (placeholder !== undefined) {
      const alvos = unicosOrdenados(grupo.filter((e) => e.resolucao.motivo !== 'placeholder').map((e) => e.resolucao.alvo), chavePar, compararPar)
      if (alvos.length > 0) conflitos.push({ dominio, tipo: 'placeholder_com_classificacao', chave, chavePlaceholder: placeholder, alvos })
    }
    const reais = grupo.filter((e) => e.resolucao.motivo !== 'placeholder')
    const divergentes = new Set<EntradaPreparada>()
    for (let i = 0; i < reais.length; i++) {
      for (let j = i + 1; j < reais.length; j++) {
        const a = reais[i]!, b = reais[j]!
        if (chavePar(a.resolucao.alvo) !== chavePar(b.resolucao.alvo) && compativeis(a.sentido, b.sentido)) {
          divergentes.add(a)
          divergentes.add(b)
        }
      }
    }
    if (divergentes.size > 0) {
      const alvos = unicosOrdenados(
        [...divergentes].map((e) => ({ alvo: e.resolucao.alvo, sentido: e.sentido })),
        (x) => `${chavePar(x.alvo)}\u0000${x.sentido ?? ''}`,
        (x, y) => compararPar(x.alvo, y.alvo) || compararTexto(x.sentido ?? '', y.sentido ?? '')
      )
      conflitos.push({ dominio, tipo: 'alvos_divergentes', chave, alvos })
    }

    const porRegra = new Map<string, EntradaPreparada[]>()
    for (const e of grupo) {
      const k = `${e.sentido ?? ''}\u0000${chavePar(e.resolucao.alvo)}`
      porRegra.set(k, [...(porRegra.get(k) ?? []), e])
    }
    for (const membros of porRegra.values()) {
      const primeiro = membros[0]!
      const motivos = new Set<MotivoRevisaoBase>()
      for (const m of membros) if (m.resolucao.motivo) motivos.add(m.resolucao.motivo)
      if (membros.some((m) => divergentes.has(m))) motivos.add('alvos_divergentes')
      if (ehPalavraGenerica(chave.replace(SUFIXO_PLANO, ''))) motivos.add('palavra_generica')
      // Evidência independente: só o histórico (decisão por linha) precisa dela; TabRegras e complemento são regras explícitas do usuário.
      if (membros.every((m) => m.origem === 'historico') && ehIntermediario(chave)) motivos.add('intermediario')
      // Regra de PLANO ("loja @6x", F3): vale só para a continuidade de uma compra parcelada com o mesmo total de parcelas — uma compra basta, o plano já a identifica.
      if (!SUFIXO_PLANO.test(chave) && membros.every((m) => m.origem === 'historico') && new Set(membros.map((m, i) => m.ancora ?? `linha:${i}`)).size < MIN_APOIO_INDEPENDENTE) motivos.add('suporte_insuficiente')
      if (placeholder !== undefined && !motivos.has('placeholder')) motivos.add('placeholder_concorrente')
      if (revisao) motivos.add('revisao_comprovada')
      const listaMotivos = [...motivos].sort(compararTexto)
      regras.push({
        chave,
        sentido: primeiro.sentido,
        alvo: primeiro.resolucao.alvo,
        alvosOriginais: unicosOrdenados(membros.map((m) => m.original), chavePar, compararPar),
        origens: [...new Set(membros.map((m) => m.origem))].sort(compararTexto),
        estado: listaMotivos.length === 0 ? 'ativa' : 'necessita_revisao',
        motivos: listaMotivos,
        alertas: [...new Set(membros.flatMap((m) => m.alertas))].sort(compararTexto)
      })
    }
  }
  regras.sort((a, b) => compararTexto(a.chave, b.chave) || compararTexto(a.sentido ?? '', b.sentido ?? '') || compararPar(a.alvo, b.alvo))
  return { regras, conflitos }
}

function paraMapeamentos(dominio: DominioBase, entradas: readonly EntradaPreparada[]): { mapeamentos: MapeamentoBase[]; conflitos: ConflitoBase[] } {
  const { regras, conflitos } = agruparRegras(dominio, entradas)
  return {
    mapeamentos: regras.map((r) => ({ chave: r.chave, alvo: r.alvo, alvosOriginais: r.alvosOriginais, estado: r.estado, motivos: r.motivos })),
    conflitos
  }
}

function conflitosAgregados(dominio: DominioBase, preparadas: readonly EntradaPreparada[], regras: readonly { chave: string; motivos: readonly MotivoRevisaoBase[] }[]): ConflitoBase[] {
  const conflitos: ConflitoBase[] = []
  const contar = (motivo: MotivoRevisaoBase) => {
    const porPar = new Map<string, { alvo: ParCategoria; n: number }>()
    for (const p of preparadas) if (p.resolucao.motivo === motivo) {
      const atual = porPar.get(chavePar(p.original)) ?? { alvo: p.original, n: 0 }
      atual.n += 1
      porPar.set(chavePar(p.original), atual)
    }
    return [...porPar.values()]
  }
  for (const { alvo, n } of contar('alvo_fora_da_taxonomia')) conflitos.push({ dominio, tipo: 'alvo_fora_da_taxonomia', alvo, regras: n })
  for (const { alvo, n } of contar('placeholder')) conflitos.push({ dominio, tipo: 'placeholder', alvo, regras: n })
  const ambiguas = new Map<string, ConflitoBase>()
  for (const p of preparadas) if (p.resolucao.motivo === 'equivalencia_ambigua' && !ambiguas.has(chavePar(p.original))) {
    ambiguas.set(chavePar(p.original), { dominio, tipo: 'equivalencia_ambigua', de: p.original, candidatos: [...(p.resolucao.candidatos ?? [])].sort(compararPar) })
  }
  conflitos.push(...ambiguas.values())
  for (const chave of new Set(regras.filter((r) => r.motivos.includes('palavra_generica')).map((r) => r.chave))) conflitos.push({ dominio, tipo: 'palavra_generica', chave })
  return conflitos
}

/**
 * Classes estruturais com par validado pelo catálogo do usuário: para cada classe (por nome/código da CHAVE do catálogo), o conjunto de pares das
 * entradas ATIVAS que a ela pertencem. Um único par → classe estrutural; mais de um → conflito (sem par); nenhuma entrada → sem evidência (sem par).
 */
export function derivarEstruturalPatrimonial(catalogo: readonly MapeamentoBase[]): { estrutural: EstruturalPatrimonialBase[]; conflitos: ConflitoBase[] } {
  const estrutural: EstruturalPatrimonialBase[] = []
  const conflitos: ConflitoBase[] = []
  for (const classe of CLASSES_ESTRUTURAIS) {
    const pares = new Map<string, { alvo: ParCategoria; n: number }>()
    for (const m of catalogo) {
      if (m.estado !== 'ativa' || classeEstruturalDaChave(m.chave) !== classe) continue
      const k = chavePar(m.alvo)
      const atual = pares.get(k) ?? { alvo: m.alvo, n: 0 }
      atual.n += 1
      pares.set(k, atual)
    }
    if (pares.size === 1) {
      const [unico] = [...pares.values()]
      estrutural.push({ classe, alvo: unico!.alvo, evidencias: unico!.n })
    } else if (pares.size > 1) {
      conflitos.push({ dominio: 'patrimonio', tipo: 'estrutural_divergente', classe, alvos: [...pares.values()].map((p) => p.alvo).sort(compararPar) })
    }
  }
  return { estrutural, conflitos }
}

/**
 * Regras de CLASSE de comerciante, derivadas do histórico do usuário. Para cada classe: compras independentes de SAÍDA (âncora + chave) cujo texto casa algum
 * termo da classe; o destino é o par mais frequente e só vale com >= MIN_COMPRAS_CLASSE compras e >= PUREZA_MINIMA_CLASSE no mesmo destino, existente na taxonomia.
 * Intermediários e chaves genéricas não contam. Nunca duplica uma regra idêntica (mesma chave, sentido e alvo) já existente.
 */
function regrasDeClasse(preparadas: readonly EntradaPreparada[], existentes: readonly RegraBase[]): RegraBase[] {
  const novas: RegraBase[] = []
  for (const classe of CLASSES_COMERCIANTE) {
    const compras = new Map<string, EntradaPreparada>()
    preparadas.forEach((e, i) => {
      if (e.origem !== 'historico' || e.sentido !== 'saida' || e.resolucao.motivo !== null || ehIntermediario(e.chave)) return
      if (!classe.termos.some((t) => chaveCasaNoTexto(e.chave, normalizarPalavraChave(t)))) return
      compras.set((e.ancora ?? 'linha:' + i) + '\u0000' + e.chave, e)
    })
    const porAlvo = new Map<string, { n: number; alvo: ParCategoria; originais: ParCategoria[] }>()
    for (const e of compras.values()) {
      const k = chavePar(e.resolucao.alvo)
      const atual = porAlvo.get(k) ?? { n: 0, alvo: e.resolucao.alvo, originais: [] }
      atual.n += 1
      atual.originais.push(e.original)
      porAlvo.set(k, atual)
    }
    const melhor = [...porAlvo.values()].sort((a, b) => b.n - a.n || compararPar(a.alvo, b.alvo))[0]
    if (melhor === undefined || compras.size < MIN_COMPRAS_CLASSE || melhor.n / compras.size < PUREZA_SUGESTAO_CLASSE) continue
    const decide = melhor.n / compras.size >= PUREZA_MINIMA_CLASSE
    for (const termo of classe.termos) {
      const chave = normalizarPalavraChave(termo)
      if (existentes.some((r) => r.chave === chave && r.sentido === 'saida' && chavePar(r.alvo) === chavePar(melhor.alvo))) continue
      novas.push({
        chave,
        sentido: 'saida',
        alvo: melhor.alvo,
        alvosOriginais: unicosOrdenados(melhor.originais, chavePar, compararPar),
        origens: ['classe'],
        estado: decide ? 'ativa' : 'necessita_revisao',
        motivos: decide ? [] : ['pureza_insuficiente'],
        alertas: chave.length <= TAMANHO_CHAVE_CURTA ? ['chave_curta', ALERTA_CLASSE_COMERCIANTE] : [ALERTA_CLASSE_COMERCIANTE]
      })
    }
  }
  return novas
}

/**
 * Contrapartes aprovadas: uma regra por (nome, sentido). A chave é o NOME normalizado (sem acento/caixa), nunca um trecho de texto: o casador compara por igualdade
 * (ver `nomeCasaContraparteAprovada`). Destino fora da taxonomia ou duas aprovações divergentes para o mesmo nome e sentido ficam em revisão — nada é decidido em silêncio.
 */
function regrasDeContrapartesAprovadas(aprovadas: readonly ContraparteAprovada[], taxonomia: readonly ParCategoria[], pares: ReadonlySet<string>): RegraBase[] {
  const regras: RegraBase[] = []
  for (const a of aprovadas) {
    const original = limparPar(a)
    if (original.categoria === '' || original.subcategoria === '') continue
    const resolucao = resolverAlvo('despesas', original, taxonomia, pares)
    for (const nome of a.nomes) {
      const chave = normalizarNomeProva(nome)
      if (chave === '') continue
      regras.push({
        chave,
        sentido: a.sentido ?? null,
        alvo: resolucao.alvo,
        alvosOriginais: [original],
        origens: ['aprovada'],
        estado: resolucao.motivo === null ? 'ativa' : 'necessita_revisao',
        motivos: resolucao.motivo === null ? [] : [resolucao.motivo],
        alertas: (a.valorCentavos != null ? [ALERTA_CONTRAPARTE_APROVADA, alertaValor(a.valorCentavos)] : [ALERTA_CONTRAPARTE_APROVADA]) as AlertaBase[]
      })
    }
  }
  // duas aprovações para o mesmo nome (e sentidos que se sobrepõem) com destinos diferentes: nenhuma decide
  for (const r of regras) {
    if (regras.some((o) => o !== r && o.chave === r.chave && (o.sentido === r.sentido || o.sentido === null || r.sentido === null) && chavePar(o.alvo) !== chavePar(r.alvo))) {
      r.estado = 'necessita_revisao'
      if (!r.motivos.includes('alvos_divergentes')) r.motivos = [...r.motivos, 'alvos_divergentes'].sort(compararTexto) as MotivoRevisaoBase[]
    }
  }
  return regras
}

/**
 * Decisões aprovadas de comerciante/texto: uma regra por (trecho, sentido). Trecho com data/valor de lançamento passado é descartado (não é padrão). Destino fora da taxonomia ou
 * duas aprovações divergentes e SEM relação de especificidade (uma contida na outra) para o mesmo trecho ficam em revisão.
 */
function regrasDeDecisoesAprovadas(aprovadas: readonly DecisaoAprovada[], taxonomia: readonly ParCategoria[], pares: ReadonlySet<string>): RegraBase[] {
  const regras: RegraBase[] = []
  for (const a of aprovadas) {
    // Transferência entre contas próprias: decisão só de natureza. Sem categoria, sem validação contra a taxonomia — e SEM efeito se faltar a direção ou o valor exato (nunca vale para "tudo deste nome").
    if (a.natureza === 'TransferenciaInterna') {
      if (a.sentido == null || a.valorCentavos == null || a.valorCentavos <= 0) continue
      for (const bruto of a.chaves) {
        const chave = normalizarPalavraChave(bruto)
        if (chave === '' || contemDadoHistorico(chave)) continue
        regras.push({
          chave,
          sentido: a.sentido,
          alvo: ALVO_NATUREZA_SEM_DESTINO,
          alvosOriginais: [ALVO_NATUREZA_SEM_DESTINO],
          origens: ['aprovada'],
          estado: 'ativa',
          motivos: [],
          alertas: [ALERTA_DECISAO_APROVADA, alertaNatureza('TransferenciaInterna'), alertaValor(a.valorCentavos)] as AlertaBase[]
        })
      }
      continue
    }
    const original = limparPar(a)
    if (original.categoria === '' || original.subcategoria === '') continue
    const resolucao = resolverAlvo('despesas', original, taxonomia, pares)
    for (const bruto of a.chaves) {
      const chave = normalizarPalavraChave(bruto)
      if (chave === '' || contemDadoHistorico(chave)) continue
      const alertas: string[] = [ALERTA_DECISAO_APROVADA]
      if (a.natureza) alertas.push(alertaNatureza(a.natureza))
      if (a.valorCentavos != null) alertas.push(alertaValor(a.valorCentavos))
      for (const o of [...new Set(a.origens ?? [])].sort()) alertas.push(alertaOrigem(o))
      if (chave.length <= TAMANHO_CHAVE_CURTA) alertas.push('chave_curta')
      regras.push({
        chave,
        sentido: a.sentido ?? null,
        alvo: resolucao.alvo,
        alvosOriginais: [original],
        origens: ['aprovada'],
        estado: resolucao.motivo === null ? 'ativa' : 'necessita_revisao',
        motivos: resolucao.motivo === null ? [] : [resolucao.motivo],
        alertas: alertas as AlertaBase[]
      })
    }
  }
  // mesma chave e sentidos sobrepostos com destinos diferentes: nenhuma decide (a especificidade entre chaves DIFERENTES é resolvida pelo casador)
  for (const r of regras) {
    if (regras.some((o) => o !== r && o.chave === r.chave && (o.sentido === r.sentido || o.sentido === null || r.sentido === null) && chavePar(o.alvo) !== chavePar(r.alvo))) {
      r.estado = 'necessita_revisao'
      if (!r.motivos.includes('alvos_divergentes')) r.motivos = [...r.motivos, 'alvos_divergentes'].sort(compararTexto) as MotivoRevisaoBase[]
    }
  }
  return regras
}

/** Apresentação de PIX/TED sem finalidade conhecida: uma regra para os enviados (saída) e uma para os recebidos (entrada), sempre o último recurso. */
function regrasDeApresentacaoPixTed(apresentacao: ApresentacaoPixTed | null | undefined, taxonomia: readonly ParCategoria[], pares: ReadonlySet<string>): RegraBase[] {
  if (!apresentacao) return []
  const regras: RegraBase[] = []
  for (const [chave, sentido, destino, alerta] of [
    ['apresentacao pix e ted enviados', 'saida', apresentacao.enviados, ALERTA_APRESENTACAO_PIX_TED],
    ['apresentacao pix e ted recebidos', 'entrada', apresentacao.recebidos, ALERTA_APRESENTACAO_PIX_TED],
    ['apresentacao boletos pagos', 'saida', apresentacao.boletos, ALERTA_APRESENTACAO_BOLETO]
  ] as const) {
    if (!destino) continue
    const original = limparPar(destino)
    if (original.categoria === '' || original.subcategoria === '') continue
    const resolucao = resolverAlvo('despesas', original, taxonomia, pares)
    regras.push({
      chave,
      sentido,
      alvo: resolucao.alvo,
      alvosOriginais: [original],
      origens: ['aprovada'],
      estado: resolucao.motivo === null ? 'ativa' : 'necessita_revisao',
      motivos: resolucao.motivo === null ? [] : [resolucao.motivo],
      alertas: [alerta]
    })
  }
  return regras
}

// ───────────────────────── montagem ─────────────────────────

/**
 * Decisões de COMPRA. Regras, nesta ordem de força
 * - APROVADAS uma a uma (`linha`/`plano`): decisão explícita da pessoa. Duas aprovações da mesma impressão com destinos diferentes = conflito (nunca escolhe).
 * - PLANILHA, impressão `mes` (a mesma linha da fatura): só quando TODAS as linhas da planilha com essa impressão foram classificadas e com o MESMO destino; a
 *   multiplicidade é quantas são. Uma linha sem categoria ou um destino divergente descarta a impressão (não se sabe qual linha é qual).
 * - PLANILHA, impressão `plano` (a compra parcelada inteira): as parcelas classificadas com o mesmo destino → ativa; destinos diferentes (ou um destino que não existe
 *   na taxonomia) → CONFLITO, que também impede a impressão `mes` de qualquer parcela dessa compra de decidir sozinha.
 */
function comprasDaBase(historico: readonly ImpressaoCompraFonte[], aprovadas: readonly ImpressaoCompraFonte[], alvoValido: (categoria: string, subcategoria: string) => ParCategoria | null, descartes: { n: number }): CompraBase[] {
  const compras: CompraBase[] = []
  const agrupar = (fontes: readonly ImpressaoCompraFonte[]) => {
    const g = new Map<string, ImpressaoCompraFonte[]>()
    for (const f of fontes) {
      const k = `${f.tipo}\u0000${f.impressao}`
      g.set(k, [...(g.get(k) ?? []), f])
    }
    return [...g.values()]
  }
  const distintos = (alvos: readonly ParCategoria[]) => [...new Map(alvos.map((a) => [chavePar(a), a])).values()]

  for (const grupo of agrupar(aprovadas.filter((f) => f.tipo === 'linha' || f.tipo === 'plano'))) {
    const alvos = grupo.map((f) => alvoValido(f.categoria, f.subcategoria))
    if (alvos.some((a) => a === null)) {
      descartes.n += grupo.length // decisão aprovada/exportada cujo destino não existe em lugar nenhum: nunca some em silêncio
      continue
    }
    const unicos = distintos(alvos as ParCategoria[])
    compras.push({ impressao: grupo[0]!.impressao, tipo: grupo[0]!.tipo, origem: 'aprovada', alvo: unicos[0]!, estado: unicos.length === 1 ? 'ativa' : 'conflito', multiplicidade: grupo.length })
  }
  for (const grupo of agrupar(historico.filter((f) => f.tipo === 'mes'))) {
    if (grupo.some((f) => f.categoria.trim() === '' || f.subcategoria.trim() === '')) continue
    const alvos = grupo.map((f) => alvoValido(f.categoria, f.subcategoria))
    if (alvos.some((a) => a === null)) continue
    const unicos = distintos(alvos as ParCategoria[])
    if (unicos.length !== 1) continue
    compras.push({ impressao: grupo[0]!.impressao, tipo: 'mes', origem: 'historico', alvo: unicos[0]!, estado: 'ativa', multiplicidade: grupo.length })
  }
  for (const grupo of agrupar(historico.filter((f) => f.tipo === 'plano'))) {
    const classificadas = grupo.filter((f) => f.categoria.trim() !== '' && f.subcategoria.trim() !== '')
    if (classificadas.length === 0) continue
    const alvos = classificadas.map((f) => alvoValido(f.categoria, f.subcategoria))
    const validos = alvos.filter((a): a is ParCategoria => a !== null)
    const unicos = distintos(validos)
    const conflito = unicos.length !== 1 || validos.length !== alvos.length
    compras.push({ impressao: grupo[0]!.impressao, tipo: 'plano', origem: 'historico', alvo: unicos[0] ?? limparPar(classificadas[0]!), estado: conflito ? 'conflito' : 'ativa', multiplicidade: classificadas.length })
  }
  return compras.sort((a, b) => compararTexto(a.tipo, b.tipo) || compararTexto(a.origem, b.origem) || compararTexto(a.impressao, b.impressao))
}

/** Regras aprendidas exportadas: destino resolvido como o das decisões aprovadas; repetidas colapsam; mesma identidade com destinos diferentes = descartada (nunca escolhe). */
function aprendidasDaBase(exportadas: readonly AprendidaBase[], alvoValido: (categoria: string, subcategoria: string) => ParCategoria | null, descartes: { n: number }): AprendidaBase[] {
  const porIdentidade = new Map<string, AprendidaBase[]>()
  for (const e of exportadas) {
    const chave = e.chave.trim()
    const alvo = alvoValido(e.alvo.categoria, e.alvo.subcategoria)
    if (chave === '' || alvo === null || (e.sentido !== 'entrada' && e.sentido !== 'saida') || (e.modo !== 'exata' && e.modo !== 'modelo')) {
      descartes.n += 1
      continue
    }
    const k = [e.origemTipo, e.sentido, e.modo, chave].join('\u0000')
    porIdentidade.set(k, [...(porIdentidade.get(k) ?? []), { origemTipo: e.origemTipo, sentido: e.sentido, modo: e.modo, chave, alvo, tipoEconomico: e.tipoEconomico ?? null }])
  }
  const saida: AprendidaBase[] = []
  for (const grupo of porIdentidade.values()) {
    if (new Set(grupo.map((g) => `${chavePar(g.alvo)}\u0000${g.tipoEconomico ?? ''}`)).size === 1) saida.push(grupo[0]!)
    else descartes.n += grupo.length // mesma identidade com destinos diferentes: nunca escolhe, mas conta
  }
  return saida.sort((a, b) => compararTexto(a.origemTipo, b.origemTipo) || compararTexto(a.sentido, b.sentido) || compararTexto(a.modo, b.modo) || compararTexto(a.chave, b.chave))
}

/** Aliases válidos, normalizados e ordenados (par inválido ou igual a si mesmo é ignorado). */
function aliasesValidos(aliases: readonly AliasCategoriaBase[] | undefined): AliasCategoriaBase[] {
  const mapa = new Map<string, AliasCategoriaBase>()
  for (const a of aliases ?? []) {
    const de = limparPar(a.de)
    const para = limparPar(a.para)
    if (de.categoria === '' || de.subcategoria === '' || para.categoria === '' || para.subcategoria === '' || chavePar(de) === chavePar(para)) continue
    mapa.set(chavePar(de), { de, para })
  }
  return [...mapa.values()].sort((x, y) => compararPar(x.de, y.de))
}

/** O nome novo substitui o antigo em TODAS as fontes de despesas; o resto do montador só enxerga os nomes vigentes. */
function aplicarAliasesNasFontes(fontes: FontesBaseConhecimento, aliases: readonly AliasCategoriaBase[]): FontesBaseConhecimento {
  if (aliases.length === 0) return fontes
  const mapa = new Map(aliases.map((a) => [chavePar(a.de), a.para] as const))
  const ap = <T extends ParCategoria>(e: T): T => {
    const n = mapa.get(chavePar(limparPar(e)))
    return n ? { ...e, categoria: n.categoria, subcategoria: n.subcategoria } : e
  }
  const d = fontes.despesas
  const par = (p: ParCategoria | null | undefined) => (p ? ap(p) : p)
  return {
    ...fontes,
    despesas: {
      ...d,
      planoDeContas: d.planoDeContas.map(ap),
      tabRegras: d.tabRegras.map(ap),
      historico: d.historico.map(ap),
      regrasComplementares: d.regrasComplementares.map(ap),
      extensoesTaxonomia: d.extensoesTaxonomia.map(ap),
      mapeamentoCategoriaEmissor: d.mapeamentoCategoriaEmissor.map(ap),
      ...(d.equivalenciasAprovadas ? { equivalenciasAprovadas: d.equivalenciasAprovadas.map((e) => ({ de: e.de, para: ap(e.para) })) } : {}),
      ...(d.contrapartesAprovadas ? { contrapartesAprovadas: d.contrapartesAprovadas.map(ap) } : {}),
      ...(d.decisoesAprovadas ? { decisoesAprovadas: d.decisoesAprovadas.map(ap) } : {}),
      ...(d.apresentacaoPixTed ? { apresentacaoPixTed: { enviados: par(d.apresentacaoPixTed.enviados), recebidos: par(d.apresentacaoPixTed.recebidos), boletos: par(d.apresentacaoPixTed.boletos) } } : {}),
      ...(d.comprasHistorico ? { comprasHistorico: d.comprasHistorico.map(ap) } : {}),
      ...(d.comprasAprovadas ? { comprasAprovadas: d.comprasAprovadas.map(ap) } : {}),
      ...(d.aprendidasExportadas ? { aprendidasExportadas: d.aprendidasExportadas.map((a) => ({ ...a, alvo: ap(a.alvo) })) } : {}),
      ...(d.categoriasUsuario ? { categoriasUsuario: d.categoriasUsuario.map(ap) } : {})
    }
  }
}

export function montarBaseConhecimento(fontesOriginais: FontesBaseConhecimento, opcoes: { revisoesComprovadas?: readonly RevisaoComprovada[] } = {}): ResultadoMontagemBase {
  const aliases = aliasesValidos(fontesOriginais.despesas.aliases)
  const fontes = aplicarAliasesNasFontes(fontesOriginais, aliases)
  const descartesExportadas = { n: 0 }
  const prefixos = prefixosEstruturaisPublicos()
  let excluidasPorDadoHistorico = 0
  let chavesSanitizadas = 0
  let sufixoParcelaRemovido = 0

  // Despesas: a taxonomia de referência é o Plano de Contas + extensões locais do usuário (nunca a taxonomia genérica do produto).
  const taxonomiaDespesas = taxonomiaUnica([...fontes.despesas.planoDeContas, ...fontes.despesas.extensoesTaxonomia])
  const paresDespesas = new Set(taxonomiaDespesas.map(chavePar))
  const equivalencias = new Map<string, EquivalenciaBase>()

  const aprovadas = new Map((fontes.despesas.equivalenciasAprovadas ?? []).map((a) => [chavePar(limparPar(a.de)), limparPar(a.para)] as const))
  const preparar = (dominio: DominioBase, e: EntradaRegra, origem: OrigemRegraBase, sentido: SentidoBase | null, taxonomia: readonly ParCategoria[], pares: ReadonlySet<string>, normalizarChave: (s: string) => string): EntradaPreparada | null => {
    const alertas: AlertaBase[] = []
    let chave = normalizarChave(e.palavraChave)
    if (origem === 'historico' && SUFIXO_PARCELA.test(chave)) {
      chave = chave.replace(SUFIXO_PARCELA, '')
      alertas.push('sufixo_parcela_removido')
      sufixoParcelaRemovido += 1
    }
    if (chave === '') return null
    // Só nas regras de TEXTO de despesas: num nome de ativo, um vencimento faz parte da identidade do título (não é lançamento passado).
    if (dominio === 'despesas' && contemDadoHistorico(chave)) {
      chave = removerDadoHistorico(chave)
      chavesSanitizadas += 1
      if (chave === '' || contemDadoHistorico(chave)) {
        excluidasPorDadoHistorico += 1
        return null
      }
    }
    if (chave.length <= TAMANHO_CHAVE_CURTA) alertas.push('chave_curta')
    if (dominio === 'despesas' && prefixos.some((p) => chave.startsWith(p))) alertas.push('sobreposicao_estrutural')
    const original = limparPar(e)
    if (original.categoria === '' || original.subcategoria === '') return null
    const aprovado = dominio === 'despesas' && !pares.has(chavePar(original)) ? aprovadas.get(chavePar(original)) : undefined
    const resolucao: Resolucao =
      aprovado !== undefined && pares.has(chavePar(aprovado))
        ? { alvo: aprovado, motivo: null, equivalencia: { dominio, de: original, para: aprovado, criterio: 'aprovada' } }
        : resolverAlvo(dominio, original, taxonomia, pares)
    if (resolucao.equivalencia) equivalencias.set(`${dominio}\u0000${chavePar(resolucao.equivalencia.de)}`, resolucao.equivalencia)
    return { chave, sentido, origem, ancora: (e as { ancora?: string | null }).ancora ?? null, plano: (e as { plano?: number | null }).plano ?? null, original, resolucao, alertas }
  }

  const preparadasDespesas = [
    ...fontes.despesas.tabRegras.map((e) => preparar('despesas', e, 'tab-regras', null, taxonomiaDespesas, paresDespesas, normalizarPalavraChave)),
    ...fontes.despesas.historico.map((e) => preparar('despesas', e, 'historico', e.sentido, taxonomiaDespesas, paresDespesas, normalizarPalavraChave)),
    ...fontes.despesas.regrasComplementares.map((e) => preparar('despesas', e, 'complemento', null, taxonomiaDespesas, paresDespesas, normalizarPalavraChave))
  ].filter((e): e is EntradaPreparada => e !== null)
  // Continuidade de compra parcelada: cada parcela de SAÍDA do histórico também gera uma regra qualificada pelo plano ("loja @6x"). Intermediários e
  // palavras genéricas ficam de fora (o texto não identifica a compra). Compras diferentes do mesmo comerciante e plano com alvos diferentes viram conflito.
  const planos = preparadasDespesas
    .filter((e) => e.origem === 'historico' && e.plano !== null && e.sentido === 'saida' && !ehIntermediario(e.chave) && !ehPalavraGenerica(e.chave))
    .map((e) => ({ ...e, chave: e.chave + qualificadorDePlano(e.plano!), alertas: e.alertas.filter((a) => a !== 'chave_curta') }))
  const regrasDespesas = agruparRegras('despesas', [...preparadasDespesas, ...planos], opcoes.revisoesComprovadas ?? [])
  regrasDespesas.regras.push(...regrasDeClasse(preparadasDespesas, regrasDespesas.regras))
  // Uma decisão APROVADA por uma pessoa pode apontar para o Plano de Contas, para uma extensão do usuário OU para um par da taxonomia padrão do produto (que o editor já oferece).
  const taxonomiaAprovacoes = taxonomiaUnica([...taxonomiaDespesas, ...TAXONOMIA_PADRAO_DESPESAS, ...(fontes.despesas.categoriasUsuario ?? [])])
  const paresAprovacoes = new Set(taxonomiaAprovacoes.map(chavePar))
  regrasDespesas.regras.push(...regrasDeContrapartesAprovadas(fontes.despesas.contrapartesAprovadas ?? [], taxonomiaAprovacoes, paresAprovacoes))
  regrasDespesas.regras.push(...regrasDeDecisoesAprovadas(fontes.despesas.decisoesAprovadas ?? [], taxonomiaAprovacoes, paresAprovacoes))
  regrasDespesas.regras.push(...regrasDeApresentacaoPixTed(fontes.despesas.apresentacaoPixTed, taxonomiaAprovacoes, paresAprovacoes))
  regrasDespesas.regras.sort((a, b) => compararTexto(a.chave, b.chave) || compararTexto(a.sentido ?? '', b.sentido ?? '') || compararPar(a.alvo, b.alvo))
  // Decisões de COMPRA (impressões) e regras aprendidas exportadas. O destino passa pela mesma resolução das decisões aprovadas (taxonomia do usuário + padrão
  // equivalência aprovada ou de grafia); destino que não resolve nunca entra como decisão.
  const alvoValido = (categoria: string, subcategoria: string): ParCategoria | null => {
    const original = limparPar({ categoria, subcategoria })
    if (original.categoria === '' || original.subcategoria === '') return null
    const aprovado = !paresAprovacoes.has(chavePar(original)) ? aprovadas.get(chavePar(original)) : undefined
    if (aprovado !== undefined && paresAprovacoes.has(chavePar(aprovado))) return aprovado
    const r = resolverAlvo('despesas', original, taxonomiaAprovacoes, paresAprovacoes)
    return r.motivo === null ? r.alvo : null
  }
  const compras = comprasDaBase(fontes.despesas.comprasHistorico ?? [], fontes.despesas.comprasAprovadas ?? [], alvoValido, descartesExportadas)
  const aprendidas = aprendidasDaBase(fontes.despesas.aprendidasExportadas ?? [], alvoValido, descartesExportadas)
  const categoriasUsuario = taxonomiaUnica(fontes.despesas.categoriasUsuario ?? [])
  const categoriasUsuarioPatrimonio = taxonomiaUnica(fontes.patrimonio.categoriasUsuario ?? [])

  // Emissor C6: chave por IGUALDADE (trim + minúsculas), a mesma de `resolverCategoriaEmissor`.
  const preparadasEmissor = fontes.despesas.mapeamentoCategoriaEmissor
    .map((e) => preparar('despesas', e, 'complemento', null, taxonomiaDespesas, paresDespesas, (s) => s.trim().toLowerCase()))
    .filter((e): e is EntradaPreparada => e !== null)
  const emissor = paraMapeamentos('despesas', preparadasEmissor)

  // Patrimônio: não existe "plano" canônico além da própria planilha — variantes de grafia ficam como conflito, nunca unificadas aqui.
  const taxonomiaPatrimonio = taxonomiaUnica(fontes.patrimonio.taxonomia)
  const paresPatrimonio = new Set(taxonomiaPatrimonio.map(chavePar))
  const preparadasCatalogo = fontes.patrimonio.mapeamentoAtivos
    .map((e) => preparar('patrimonio', e, 'complemento', null, taxonomiaPatrimonio, paresPatrimonio, normalizarPalavraChave))
    .filter((e): e is EntradaPreparada => e !== null)
  const catalogo = paraMapeamentos('patrimonio', preparadasCatalogo)
  const estruturalPatrimonial = derivarEstruturalPatrimonial(catalogo.mapeamentos)

  const conflitos = [
    ...conflitosDaTaxonomia('despesas', taxonomiaDespesas),
    ...conflitosDaTaxonomia('patrimonio', taxonomiaPatrimonio),
    ...regrasDespesas.conflitos,
    ...conflitosAgregados('despesas', preparadasDespesas, regrasDespesas.regras),
    ...emissor.conflitos,
    ...catalogo.conflitos,
    ...conflitosAgregados('patrimonio', preparadasCatalogo, catalogo.mapeamentos),
    ...estruturalPatrimonial.conflitos
  ]
  const conflitosOrdenados = unicosOrdenados(conflitos, (c) => serializarCanonico(c), (a, b) => compararTexto(a.dominio, b.dominio) || compararTexto(a.tipo, b.tipo) || compararTexto(serializarCanonico(a), serializarCanonico(b)))

  const conteudo: ConteudoBaseConhecimento = {
    esquema: ESQUEMA_CONTEUDO_BASE,
    despesas: {
      taxonomia: taxonomiaDespesas,
      regras: regrasDespesas.regras,
      mapeamentoEmissor: emissor.mapeamentos,
      compras,
      aprendidas,
      ...(aliases.length > 0 ? { aliases } : {}),
      ...(categoriasUsuario.length > 0 ? { categoriasUsuario } : {})
    },
    patrimonio: { taxonomia: taxonomiaPatrimonio, catalogo: catalogo.mapeamentos, estrutural: estruturalPatrimonial.estrutural, ...(categoriasUsuarioPatrimonio.length > 0 ? { categoriasUsuario: categoriasUsuarioPatrimonio } : {}) },
    equivalencias: [...equivalencias.values()].sort((a, b) => compararTexto(a.dominio, b.dominio) || compararPar(a.de, b.de)),
    conflitos: conflitosOrdenados
  }
  validarConteudoBase(conteudo)

  const conflitosPorTipo: Record<string, number> = {}
  for (const c of conteudo.conflitos) conflitosPorTipo[`${c.dominio}:${c.tipo}`] = (conflitosPorTipo[`${c.dominio}:${c.tipo}`] ?? 0) + 1
  return {
    conteudo,
    resumo: {
      despesas: {
        taxonomia: conteudo.despesas.taxonomia.length,
        regrasAtivas: conteudo.despesas.regras.filter((r) => r.estado === 'ativa').length,
        regrasEmRevisao: conteudo.despesas.regras.filter((r) => r.estado !== 'ativa').length,
        regrasAguardandoEvidencia: conteudo.despesas.regras.filter((r) => r.estado !== 'ativa' && r.motivos.length === 1 && r.motivos[0] === 'suporte_insuficiente').length,
        mapeamentoEmissor: conteudo.despesas.mapeamentoEmissor.length,
        chavesSanitizadas,
        excluidasPorDadoHistorico,
        sufixoParcelaRemovido,
        comprasAtivas: compras.filter((c) => c.estado === 'ativa').length,
        comprasEmConflito: compras.filter((c) => c.estado === 'conflito').length,
        aprendidas: aprendidas.length,
        descartadasExportadas: descartesExportadas.n,
        aliases: aliases.length,
        categoriasUsuario: categoriasUsuario.length
      },
      patrimonio: {
        taxonomia: conteudo.patrimonio.taxonomia.length,
        catalogoAtivo: conteudo.patrimonio.catalogo.filter((m) => m.estado === 'ativa').length,
        catalogoEmRevisao: conteudo.patrimonio.catalogo.filter((m) => m.estado !== 'ativa').length,
        estruturais: conteudo.patrimonio.estrutural.length
      },
      equivalencias: conteudo.equivalencias.length,
      conflitosPorTipo
    }
  }
}

// ───────────────────────── serialização canônica e validação ─────────────────────────

/** JSON com chaves de objeto ordenadas (recursivo); a ordem dos arrays é a do conteúdo, que já é determinística. */
export function serializarCanonico(valor: unknown): string {
  if (valor === null || typeof valor !== 'object') return JSON.stringify(valor)
  if (Array.isArray(valor)) return `[${valor.map(serializarCanonico).join(',')}]`
  const obj = valor as Record<string, unknown>
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${serializarCanonico(obj[k])}`)
    .join(',')}}`
}

export function hashConteudoBase(conteudo: ConteudoBaseConhecimento): string {
  return createHash('sha256').update(serializarCanonico(conteudo), 'utf8').digest('hex')
}

export class ConteudoBaseInvalidoError extends Error {
  constructor(readonly codigo: 'esquema' | 'dado-historico' | 'campo-proibido') {
    super(codigo)
    this.name = 'ConteudoBaseInvalidoError'
  }
}

/** Nomes de campo que denunciariam histórico financeiro ou posse — nunca podem existir no conteúdo. */
const CAMPOS_PROIBIDOS = new Set(['valor', 'valores', 'data', 'datas', 'conta', 'agencia', 'banco', 'carteira', 'quantidade', 'saldo', 'preco', 'ocorrencias', 'titular', 'cpf'])

/**
 * Guarda final antes de selar: esquema conhecido, nenhum campo proibido em nenhum nível, e nenhuma chave de texto de DESPESAS (regras,
 * emissor e conflitos de despesas) com data ou valor — as chaves com dado histórico já são excluídas na montagem; isto garante que nenhum
 * caminho novo as reintroduza. Lança só com um CÓDIGO, nunca com o conteúdo.
 */
export function validarConteudoBase(conteudo: ConteudoBaseConhecimento): void {
  if (conteudo === null || typeof conteudo !== 'object' || conteudo.esquema !== ESQUEMA_CONTEUDO_BASE) throw new ConteudoBaseInvalidoError('esquema')
  const camposPermitidos = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(camposPermitidos)
    if (v !== null && typeof v === 'object') {
      for (const [k, filho] of Object.entries(v)) {
        if (CAMPOS_PROIBIDOS.has(k.toLowerCase())) throw new ConteudoBaseInvalidoError('campo-proibido')
        camposPermitidos(filho)
      }
    }
  }
  camposPermitidos(conteudo)
  // regras de cartão: ou todas no contrato, ou o pacote não é selado nem aberto (nunca se descarta decisão em silêncio)
  if (conteudo.despesas.regrasCartao !== undefined && decisoesDeCartaoValidas(conteudo.despesas.regrasCartao).length !== conteudo.despesas.regrasCartao.length) throw new ConteudoBaseInvalidoError('esquema')
  const chavesDespesas = [
    ...conteudo.despesas.regras.map((r) => r.chave),
    ...conteudo.despesas.mapeamentoEmissor.map((m) => m.chave),
    ...conteudo.conflitos.filter((c) => c.dominio === 'despesas' && 'chave' in c).map((c) => (c as { chave: string }).chave)
  ]
  if (chavesDespesas.some(contemDadoHistorico)) throw new ConteudoBaseInvalidoError('dado-historico')
}
