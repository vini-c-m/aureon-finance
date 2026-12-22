import { normalizarPalavraChave } from './taxonomia.js'
import { chaveCasaNoTexto, ehPalavraGenerica, type MotivoRevisaoBase } from './base-conhecimento.js'
import { evidenciaSuficiente, type RegraParaEvidencia } from './evidencia-correspondencia.js'
import type { RegraAtiva } from './regra-categorizacao.js'
import { LARGURA_CORTE_SANTANDER, MINIMO_PREFIXO_PROVA, normalizarNomeProva } from './prova-transferencia-propria.js'
import { ehTextoBoleto, ehTextoPixTed, type NaturezaAprovavel } from './decisoes-aprovadas.js'

/**
 * Correspondência SELETIVA (E2 — base de conhecimento). Mesmo princípio de `encontrarCorrespondencia` (texto observado contra
 * palavras-chave, sem fuzzy, nunca escolhe entre alvos de mesma força), com quatro acréscimos aprovados, todos determinísticos:
 *
 * 1. SENTIDO: uma regra que declara o sentido (entrada/saída) só vale no mesmo sentido da transação — é o que separa a compra
 *    parcelada "X" (saída) do estorno "X" (entrada) da mesma loja. Regra sem sentido declarado vale nos dois.
 * 2. CHAVE CURTA (até `TAMANHO_CHAVE_CURTA` caracteres) só casa como palavra inteira: "uber" casa "UBER* TRIP", nunca "...UBERABA".
 * 3. ESPECÍFICA PREVALECE: entre regras ativas de alvos diferentes, a de chave mais longa vence SE contiver todas as outras que casaram
 *    (decisão mais específica do mesmo usuário). Qualquer outra divergência segue sendo conflito. NÃO vale em texto de TRANSFERÊNCIA
 *    (PIX/TED/boleto…, `especificaPrevalece: false`): "mesma pessoa não implica mesma finalidade" — uma contraparte com duas finalidades
 *    no próprio histórico do usuário fica para decisão, nunca para o tamanho da chave.
 * 4. BLOQUEIO SELETIVO: uma regra EM REVISÃO que casa com o mesmo texto bloqueia a escolhida só quando há conflito comprovado
 *    (`bloqueiaPorConflitoComprovado`). Revisão por palavra genérica, por revisão comprovada ou por alvo fora da taxonomia NUNCA bloqueia.
 *
 * Puro: sem banco, sem log. Decisão manual e regra aprendida não passam por aqui (têm precedência no motor).
 */

export type SentidoRegra = 'entrada' | 'saida'

/** De onde veio a regra: referência importada (`regra_categorizacao`) ou base de conhecimento (`base_regra`) — a proveniência é gravada na classificação. */
export type OrigemRegra = 'importada' | 'base'

export interface RegraCandidata extends RegraAtiva {
  /** `null`/ausente = a regra vale nos dois sentidos. */
  sentido?: SentidoRegra | null
  origem?: OrigemRegra
  /**
   * Contraparte APROVADA por uma pessoa: `chaveNormalizada` é o NOME da contraparte (não um trecho de texto). Casa só por IGUALDADE com o nome observado — ou, quando o
   * nome aprovado tem a largura do corte do banco (25), pelo prefixo (o banco pode ter cortado o nome real). Nunca por trecho: "fulano da silva" não casa "fulano da silva neto".
   * Decisão explícita da pessoa: prevalece sobre regra de histórico, de classe e de aprendizado; só perde para decisão manual.
   */
  contraparteAprovada?: boolean
  /**
   * Decisão de COMERCIANTE/TEXTO aprovada por uma pessoa: casa por trecho/palavra como as demais, mas prevalece sobre histórico (inclusive em conflito), classe e apresentação.
   * Entre aprovadas vence a chave mais longa que contém as outras; destinos diferentes sem essa relação são conflito (nunca escolhe).
   */
  decisaoAprovada?: boolean
  /** Natureza econômica declarada pela decisão aprovada (hoje só `PagamentoFatura`: boleto de fatura de cartão não é despesa nova). Não cria resultado financeiro. */
  natureza?: NaturezaAprovavel | null
  /** A regra só vale para este valor absoluto exato (recebimento recorrente de valor fixo). `null`/ausente = qualquer valor. */
  valorExatoCentavos?: number | null
  /** Escopo por emissor: a decisão aprovada só vale nestas origens de linha (ex.: `lancamento-fatura-c6`). `null`/ausente = qualquer origem. */
  origens?: readonly string[] | null
  /** Categoria de APRESENTAÇÃO para PIX/TED sem finalidade conhecida (último recurso). Não prova receita, despesa, investimento nem transferência própria. */
  apresentacaoPixTed?: boolean
  /** Categoria de APRESENTAÇÃO para pagamento de boleto sem decisão específica (último recurso). Não prova a finalidade do boleto. */
  apresentacaoBoleto?: boolean
  /** Regra de CLASSE de comerciante: prioridade INFERIOR — só decide quando nenhuma regra explícita/de histórico casa o texto e nenhuma em revisão discorda. */
  classe?: boolean
}

export interface RegraEmRevisaoCandidata {
  id: number
  chaveNormalizada: string
  categoria: string
  subcategoria: string
  sentido?: SentidoRegra | null
  motivos: readonly MotivoRevisaoBase[]
  origem?: OrigemRegra
  /** Contraparte aprovada que ficou em revisão (ex.: destino fora da taxonomia): nunca participa do casamento por trecho. */
  contraparteAprovada?: boolean
  /** Decisão aprovada / apresentação PIX-TED em revisão: nunca bloqueia nem participa do casamento comum. */
  decisaoAprovada?: boolean
  apresentacaoPixTed?: boolean
  apresentacaoBoleto?: boolean
}

export type ResultadoCorrespondenciaSeletiva =
  | { tipo: 'sem_correspondencia' }
  | { tipo: 'correspondencia_unica'; categoria: string; subcategoria: string; regraId: number; regraVersao: number; origem: OrigemRegra; natureza?: NaturezaAprovavel | null; aprovada?: true; /** A decisão aprovada vale só para ESTE valor (F6: um crédito de fatura só herda a categoria de uma decisão de valor exato). */ valorExato?: true }
  | {
      tipo: 'conflito'
      motivo: 'ativas_divergentes' | 'revisao_bloqueia'
      candidatos: ReadonlyArray<{ categoria: string; subcategoria: string; regraId: number }>
    }

export { chaveCasaNoTexto }

/** Contraparte nomeada observada no lançamento (já extraída pelo molde da origem). */
export interface ContraparteObservada {
  direcao: 'enviado' | 'recebido'
  nome: string
  /** O próprio documento pode ter cortado o nome (largura fixa comprovada do formato: extrato Santander 25, detalhe do BB). Sem isso, o nome observado é o inteiro. */
  podeEstarCortado?: boolean
}

/**
 * Igualdade do nome (sem acento/caixa). R3: prefixo só quando o DOCUMENTO observado realmente cortou o nome; aí o nome aprovado (inteiro ou também cortado)
 * precisa começar pelo observado, com pelo menos `MINIMO_PREFIXO_PROVA` caracteres. Um nome observado INTEIRO mais longo que um aprovado cortado pode ser outra pessoa
 * (homônimo com sobrenome a mais): não casa — fica para decisão humana.
 */
export function nomeCasaContraparteAprovada(observado: string, aprovado: string, observadoPodeEstarCortado = false): boolean {
  const o = normalizarNomeProva(observado)
  const a = normalizarNomeProva(aprovado)
  if (o === '' || a === '') return false
  if (o === a) return true
  return observadoPodeEstarCortado && o.length >= MINIMO_PREFIXO_PROVA && a.startsWith(o)
}

/** O nome observado chegou à largura do corte do formato que corta (extrato Santander) — sinal do próprio documento de que pode estar cortado. */
export function nomeNaLarguraDoCorteSantander(nome: string): boolean {
  return normalizarNomeProva(nome).length >= LARGURA_CORTE_SANTANDER
}

type Alvo = { categoria: string; subcategoria: string }
const mesmoAlvo = (a: Alvo, b: Alvo) => a.categoria === b.categoria && a.subcategoria === b.subcategoria
const valeNoSentido = (regra: { sentido?: SentidoRegra | null }, sentido: SentidoRegra | null) => !regra.sentido || sentido === null || regra.sentido === sentido
const contemMaisLonga = (maior: string, menor: string) => maior.length > menor.length && maior.includes(menor)

/**
 * Quando uma regra em revisão bloqueia a classificação escolhida. Conflito COMPROVADO = o histórico do próprio usuário traz outra decisão
 * igualmente específica, para o mesmo texto (ou uma dúvida explícita dele, "Analisar"):
 * - nunca bloqueia: mesmo alvo; regra revisada menos específica (contida na escolhida); palavra genérica; revisão comprovada;
 * - bloqueia: placeholder ("Analisar") ou placeholder concorrente; ou divergência de alvos cujo alvo existe na taxonomia (sem
 *   `alvo_fora_da_taxonomia` nem `equivalencia_ambigua`, que são problema de nomenclatura, não prova de conflito).
 */
export function bloqueiaPorConflitoComprovado(revisao: RegraEmRevisaoCandidata, escolhida: Alvo & { chaveNormalizada: string }): boolean {
  if (mesmoAlvo(revisao, escolhida)) return false
  if (contemMaisLonga(escolhida.chaveNormalizada, revisao.chaveNormalizada)) return false
  const m = revisao.motivos
  if (m.includes('palavra_generica') || m.includes('revisao_comprovada')) return false
  // Histórico de plataforma de intermediação (destinos variam por natureza) não é conflito COMPROVADO: F1 (885deb7) o preserva em revisão "sem bloquear regras mais gerais" — nem
  // quando o mesmo texto também aparece com destinos diferentes, porque a divergência é da própria natureza do intermediário.
  if (m.includes('intermediario')) return false
  if (m.includes('placeholder') || m.includes('placeholder_concorrente')) return true
  return m.includes('alvos_divergentes') && !m.includes('alvo_fora_da_taxonomia') && !m.includes('equivalencia_ambigua')
}

export interface OpcoesCorrespondencia {
  especificaPrevalece: boolean
  usarClasses?: boolean
  contraparte?: ContraparteObservada | null
  /** Valor absoluto da transação em centavos (só para regras com valor exato). */
  valorCentavosAbs?: number | null
  /** A categoria pode ser aplicada AUTOMATICAMENTE neste sentido (ex.: F15 — despesa num crédito não é automática)? Quando a regra encontrada não pode, a apresentação assume. */
  categoriaPermitida?: (categoria: string) => boolean
  /** Origem da linha (item proposto): escopo por emissor das decisões aprovadas e reconhecimento do nome cortado pelo Itaú. */
  origemTipo?: string | null
  /** A decisão AUTOMÁTICA exige evidência suficiente do texto; uma coincidência frágil vira `sem_correspondencia` (revisão). Sugestões à pessoa não usam. */
  exigirEvidencia?: boolean
  /** O destino tira a compra das despesas (investimento/aporte) — exige evidência mais forte. */
  ehInvestimento?: (categoria: string, subcategoria: string) => boolean
}

/** Mínimo de letras/dígitos para comparar sem pontuação ou reconhecer um nome cortado: abaixo disso o texto não identifica um comerciante. */
export const MIN_COMPACTO_DECISAO = 8
export const MIN_PREFIXO_CORTADO = 10

const compacto = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * A decisão aprovada também casa quando o texto difere só em pontuação/espaços ("LOJA COM* FULANO" × "loja.com* fulano"). Igualdade de letras e dígitos, sem
 * semelhança: a chave compacta precisa estar INTEIRA dentro do texto compacto e ter pelo menos `MIN_COMPACTO_DECISAO` caracteres.
 */
export function chaveAprovadaCasaCompacta(textoNormalizado: string, chave: string): boolean {
  const k = compacto(chave)
  return k.length >= MIN_COMPACTO_DECISAO && compacto(textoNormalizado).includes(k)
}

/**
 * A fatura Itaú corta o nome do comerciante e acrescenta "-CT" e a cidade/parcela ("MUNDO DO CAB-CT RE01/03"). O trecho antes de "-CT" é o começo do nome real.
 * Devolve esse começo (compacto) só quando tem pelo menos `MIN_PREFIXO_CORTADO` letras/dígitos; senão `null` (curto demais para identificar alguém).
 */
export function prefixoCortadoItau(textoNormalizado: string): string | null {
  const m = /^(.*?)\s*-ct\b/.exec(textoNormalizado)
  if (!m) return null
  const p = compacto(m[1]!)
  return p.length >= MIN_PREFIXO_CORTADO ? p : null
}

/**
 * Casador completo, em CAMADAS (da mais forte à mais fraca): contraparte aprovada (nome exato) → decisão aprovada (texto) → regras comuns (histórico/importadas/aprendidas
 * no motor) → classe de comerciante → apresentação de PIX/TED. A apresentação é só o último recurso: nunca vence nada, nunca prova natureza.
 */
export function encontrarCorrespondenciaSeletiva(
  textoObservado: string,
  sentido: SentidoRegra | null,
  regrasAtivas: readonly RegraCandidata[],
  regrasEmRevisao: readonly RegraEmRevisaoCandidata[] = [],
  opcoes: OpcoesCorrespondencia = { especificaPrevalece: true }
): ResultadoCorrespondenciaSeletiva {
  const ehApresentacao = (r: { apresentacaoPixTed?: boolean; apresentacaoBoleto?: boolean }) => r.apresentacaoPixTed === true || r.apresentacaoBoleto === true
  const encontrada = encontrarCorrespondenciaPrincipal(textoObservado, sentido, regrasAtivas.filter((r) => !ehApresentacao(r)), regrasEmRevisao.filter((r) => !ehApresentacao(r)), opcoes)
  const principal: ResultadoCorrespondenciaSeletiva = opcoes.exigirEvidencia === true && !temEvidencia(encontrada, textoObservado, sentido, regrasAtivas, regrasEmRevisao, opcoes) ? { tipo: 'sem_correspondencia' } : encontrada
  // Conflito entre regras do usuário é INFORMAÇÃO (há mais de uma finalidade em disputa): a apresentação genérica nunca o encobre nem rebaixa a classificação — fica para decisão.
  if (principal.tipo === 'conflito') return principal
  // a regra do usuário é aplicável quando existe E a categoria pode ser automática neste sentido; senão a apresentação (se houver) assume e a regra segue valendo para o resto
  // transferência entre contas próprias aprovada declara só a natureza (sem categoria): não há categoria a "permitir" ou barrar pelo sentido — direção e valor já foram exigidos pela própria regra
  if (principal.tipo === 'correspondencia_unica' && (principal.natureza === 'TransferenciaInterna' || (opcoes.categoriaPermitida?.(principal.categoria) ?? true))) return principal
  const texto = normalizarPalavraChave(textoObservado)
  const tipoApresentacao = ehTextoPixTed(texto) ? 'pix' : ehTextoBoleto(texto) ? 'boleto' : null
  if (tipoApresentacao === null) return principal
  const apresentacao = regrasAtivas.filter((r) => (tipoApresentacao === 'pix' ? r.apresentacaoPixTed === true : r.apresentacaoBoleto === true) && valeNoSentido(r, sentido))
  // sem sentido da transação não há como escolher entre "enviados" e "recebidos": nada é presumido
  if (sentido === null || apresentacao.length !== 1) return principal
  const r = apresentacao[0]!
  return { tipo: 'correspondencia_unica', categoria: r.categoria, subcategoria: r.subcategoria, regraId: r.id, regraVersao: r.versao, origem: r.origem ?? 'importada' }
}

/**
 * O resultado único só vale se ALGUMA regra do mesmo destino, na mesma camada, tiver evidência suficiente. Conflito passa intacto: nunca se resolve um conflito
 * descartando a regra frágil. Contraparte aprovada (nome exato) e nome cortado do Itaú (M2, prefixo próprio) já têm prova mais forte; decisão aprovada só é reavaliada quando
 * o destino é investimento.
 */
function temEvidencia(
  r: ResultadoCorrespondenciaSeletiva,
  textoObservado: string,
  sentido: SentidoRegra | null,
  ativas: readonly RegraCandidata[],
  emRevisao: readonly RegraEmRevisaoCandidata[],
  opcoes: OpcoesCorrespondencia
): boolean {
  if (r.tipo !== 'correspondencia_unica') return true
  const investimento = opcoes.ehInvestimento?.(r.categoria, r.subcategoria) ?? false
  const escolhida = ativas.find((x) => x.id === r.regraId && (x.origem ?? 'importada') === r.origem)
  if (escolhida === undefined || escolhida.contraparteAprovada === true) return true
  const aprovada = r.aprovada === true
  if (aprovada && !investimento) return true
  const texto = normalizarPalavraChave(textoObservado)
  const casa = (chave: string) => chaveCasaNoTexto(texto, chave) || (aprovada && chaveAprovadaCasaCompacta(texto, chave))
  if (aprovada && !casa(escolhida.chaveNormalizada)) return true // Prefixo do nome cortado pelo Itaú
  const deTexto = (x: { contraparteAprovada?: boolean; apresentacaoPixTed?: boolean; apresentacaoBoleto?: boolean }) => x.contraparteAprovada !== true && x.apresentacaoPixTed !== true && x.apresentacaoBoleto !== true
  const conhecidas: RegraParaEvidencia[] = [...ativas.filter(deTexto), ...emRevisao.filter(deTexto)]
  return ativas.some((x) => deTexto(x) && (x.decisaoAprovada === true) === aprovada && mesmoAlvo(x, r) && valeNoSentido(x, sentido) && casa(x.chaveNormalizada) && evidenciaSuficiente(texto, x, { conhecidas, investimento }))
}

function encontrarCorrespondenciaPrincipal(
  textoObservado: string,
  sentido: SentidoRegra | null,
  regrasAtivas: readonly RegraCandidata[],
  regrasEmRevisao: readonly RegraEmRevisaoCandidata[] = [],
  opcoes: OpcoesCorrespondencia = { especificaPrevalece: true }
): ResultadoCorrespondenciaSeletiva {
  const texto = normalizarPalavraChave(textoObservado)
  const valorOk = (r: RegraCandidata) => r.valorExatoCentavos == null || r.valorExatoCentavos === (opcoes.valorCentavosAbs ?? null)
  // Contraparte APROVADA (decisão explícita da pessoa): casa por nome exato e decide antes de qualquer outra regra. Nunca compete por trecho de texto.
  const aprovadas = regrasAtivas.filter((r) => r.contraparteAprovada === true && opcoes.contraparte && valeNoSentido(r, sentido) && (sentido === null || (opcoes.contraparte.direcao === 'enviado') === (sentido === 'saida')) && valorOk(r) && nomeCasaContraparteAprovada(opcoes.contraparte.nome, r.chaveNormalizada, opcoes.contraparte.podeEstarCortado === true))
  if (aprovadas.length > 0) {
    const distintas = new Map<string, RegraCandidata>()
    for (const r of aprovadas) if (!distintas.has(`${r.categoria} ${r.subcategoria}`)) distintas.set(`${r.categoria} ${r.subcategoria}`, r)
    if (distintas.size > 1) return { tipo: 'conflito', motivo: 'ativas_divergentes', candidatos: [...distintas.values()].map((r) => ({ categoria: r.categoria, subcategoria: r.subcategoria, regraId: r.id })) }
    const r = aprovadas[0]!
    return { tipo: 'correspondencia_unica', categoria: r.categoria, subcategoria: r.subcategoria, regraId: r.id, regraVersao: r.versao, origem: r.origem ?? 'importada', aprovada: true, ...(r.valorExatoCentavos != null ? { valorExato: true as const } : {}) }
  }
  // Decisão de COMERCIANTE/TEXTO aprovada: prevalece sobre histórico (inclusive em conflito), classe e apresentação. Vence a chave mais longa que contém as outras.
  // Casa pelo trecho (como as demais) ou, M1, pelo mesmo texto sem pontuação/espaços. Uma decisão com escopo de emissor só vale nas origens dela.
  const origemOk = (r: RegraCandidata) => !r.origens || r.origens.length === 0 || (opcoes.origemTipo != null && r.origens.includes(opcoes.origemTipo))
  const aprovadasAplicaveis = regrasAtivas.filter((r) => r.decisaoAprovada === true && valeNoSentido(r, sentido) && valorOk(r) && origemOk(r))
  let aprovadasTexto = aprovadasAplicaveis.filter((r) => chaveCasaNoTexto(texto, r.chaveNormalizada) || chaveAprovadaCasaCompacta(texto, r.chaveNormalizada))
  // Nome cortado pela fatura Itaú: vale só quando o começo do nome leva a decisões aprovadas de UM único destino (mais de um destino = conflito, nunca escolhe).
  if (aprovadasTexto.length === 0 && opcoes.origemTipo === 'lancamento-fatura-itau') {
    const prefixo = prefixoCortadoItau(texto)
    if (prefixo !== null) {
      const cortadas = aprovadasAplicaveis.filter((r) => compacto(r.chaveNormalizada).startsWith(prefixo))
      const destinos = new Map(cortadas.map((r) => [`${r.categoria}\u0000${r.subcategoria}`, r]))
      if (destinos.size > 1) return { tipo: 'conflito', motivo: 'ativas_divergentes', candidatos: [...destinos.values()].map((r) => ({ categoria: r.categoria, subcategoria: r.subcategoria, regraId: r.id })) }
      if (destinos.size === 1) {
        const r = [...cortadas].sort((a, b) => b.chaveNormalizada.length - a.chaveNormalizada.length || a.id - b.id)[0]!
        return { tipo: 'correspondencia_unica', categoria: r.categoria, subcategoria: r.subcategoria, regraId: r.id, regraVersao: r.versao, origem: r.origem ?? 'importada', ...(r.natureza ? { natureza: r.natureza } : {}), aprovada: true, ...(r.valorExatoCentavos != null ? { valorExato: true as const } : {}) }
      }
    }
  }
  if (aprovadasTexto.length > 0) {
    const maisLongaAprovada = [...aprovadasTexto].sort((a, b) => b.chaveNormalizada.length - a.chaveNormalizada.length || a.id - b.id)[0]!
    const coerente = aprovadasTexto.every((r) => r === maisLongaAprovada || mesmoAlvo(r, maisLongaAprovada) || contemMaisLonga(maisLongaAprovada.chaveNormalizada, r.chaveNormalizada))
    if (!coerente) {
      const distintos = new Map<string, RegraCandidata>()
      for (const r of aprovadasTexto) if (!distintos.has(`${r.categoria}\u0000${r.subcategoria}`)) distintos.set(`${r.categoria}\u0000${r.subcategoria}`, r)
      return { tipo: 'conflito', motivo: 'ativas_divergentes', candidatos: [...distintos.values()].map((r) => ({ categoria: r.categoria, subcategoria: r.subcategoria, regraId: r.id })) }
    }
    // a natureza vem da regra mais específica; uma regra mais curta do mesmo destino pode completá-la, nunca contradizê-la
    const natureza = maisLongaAprovada.natureza ?? null
    return { tipo: 'correspondencia_unica', categoria: maisLongaAprovada.categoria, subcategoria: maisLongaAprovada.subcategoria, regraId: maisLongaAprovada.id, regraVersao: maisLongaAprovada.versao, origem: maisLongaAprovada.origem ?? 'importada', ...(natureza !== null ? { natureza } : {}), aprovada: true, ...(maisLongaAprovada.valorExatoCentavos != null ? { valorExato: true as const } : {}) }
  }
  regrasAtivas = regrasAtivas.filter((r) => r.contraparteAprovada !== true && r.decisaoAprovada !== true)
  regrasEmRevisao = regrasEmRevisao.filter((r) => r.contraparteAprovada !== true && r.decisaoAprovada !== true)
  const casam = regrasAtivas.filter((r) => valeNoSentido(r, sentido) && chaveCasaNoTexto(texto, r.chaveNormalizada))
  const explicitas = casam.filter((r) => r.classe !== true)
  // A regra de CLASSE nunca compete com uma regra explícita/de histórico (mesmo mais curta) e cede a qualquer decisão do usuário, ainda em revisão, que case o texto
  // com outro destino — nesse caso fica para decisão humana, nunca para a classe.
  const classes = opcoes.usarClasses === false ? [] : casam.filter((r) => r.classe === true)
  if (explicitas.length === 0 && classes.length > 0 && regrasEmRevisao.some((r) => valeNoSentido(r, sentido) && chaveCasaNoTexto(texto, r.chaveNormalizada) && !r.motivos.every((m) => m === 'palavra_generica' || m === 'pureza_insuficiente') && !classes.some((c) => mesmoAlvo(c, r)))) {
    return { tipo: 'sem_correspondencia' }
  }
  const ativas = explicitas.length > 0 ? explicitas : classes
  if (ativas.length === 0) return { tipo: 'sem_correspondencia' }

  const maisLonga = [...ativas].sort((a, b) => b.chaveNormalizada.length - a.chaveNormalizada.length || a.id - b.id)[0]!
  const mesmoAlvoDeTodas = ativas.every((r) => mesmoAlvo(r, maisLonga))
  const especificaPrevalece = opcoes.especificaPrevalece && ativas.every((r) => r === maisLonga || mesmoAlvo(r, maisLonga) || contemMaisLonga(maisLonga.chaveNormalizada, r.chaveNormalizada))
  if (!mesmoAlvoDeTodas && !especificaPrevalece) {
    const distintos = new Map<string, RegraCandidata>()
    for (const r of ativas) if (!distintos.has(`${r.categoria}\u0000${r.subcategoria}`)) distintos.set(`${r.categoria}\u0000${r.subcategoria}`, r)
    return { tipo: 'conflito', motivo: 'ativas_divergentes', candidatos: [...distintos.values()].map((r) => ({ categoria: r.categoria, subcategoria: r.subcategoria, regraId: r.id })) }
  }

  // Apple: a MESMA loja escrita com outra pontuação ("APPLE COM/BILL" × "APPLE.COM/BILL" × "APPLECOMBILL") precisa encontrar os MESMOS conflitos. A forma compacta
  // (só letras e dígitos, chave ≥ `MIN_COMPACTO_DECISAO`) só pode ACRESCENTAR conflito — nunca decide uma categoria sozinha.
  const casaCompactaSo = (r: { chaveNormalizada: string }) => !chaveCasaNoTexto(texto, r.chaveNormalizada) && chaveAprovadaCasaCompacta(texto, r.chaveNormalizada)
  const divergenteCompacta = regrasAtivas.find((r) => r.classe !== true && valeNoSentido(r, sentido) && casaCompactaSo(r) && !mesmoAlvo(r, maisLonga) && !contemMaisLonga(maisLonga.chaveNormalizada, r.chaveNormalizada))
  if (divergenteCompacta) {
    return {
      tipo: 'conflito',
      motivo: 'ativas_divergentes',
      candidatos: [
        { categoria: maisLonga.categoria, subcategoria: maisLonga.subcategoria, regraId: maisLonga.id },
        { categoria: divergenteCompacta.categoria, subcategoria: divergenteCompacta.subcategoria, regraId: divergenteCompacta.id }
      ]
    }
  }
  // Pela forma compacta, só bloqueia a regra em revisão com evidência concorrente SUFICIENTE: uma regra com `suporte_insuficiente` (ex.: uma compra isolada) não anula a
  // classificação confiável — continua registrada para revisão. Pelo texto exato o critério de sempre (`bloqueiaPorConflitoComprovado`) não muda.
  const bloqueiaPorCompacta = (r: RegraEmRevisaoCandidata) => casaCompactaSo(r) && !r.motivos.includes('suporte_insuficiente')
  const bloqueadora = regrasEmRevisao.find((r) => valeNoSentido(r, sentido) && (chaveCasaNoTexto(texto, r.chaveNormalizada) || bloqueiaPorCompacta(r)) && bloqueiaPorConflitoComprovado(r, maisLonga))
  if (bloqueadora) {
    return {
      tipo: 'conflito',
      motivo: 'revisao_bloqueia',
      candidatos: [
        { categoria: maisLonga.categoria, subcategoria: maisLonga.subcategoria, regraId: maisLonga.id },
        { categoria: bloqueadora.categoria, subcategoria: bloqueadora.subcategoria, regraId: bloqueadora.id }
      ]
    }
  }
  return { tipo: 'correspondencia_unica', categoria: maisLonga.categoria, subcategoria: maisLonga.subcategoria, regraId: maisLonga.id, regraVersao: maisLonga.versao, origem: maisLonga.origem ?? 'importada' }
}

/**
 * Motivos de revisão no vocabulário da base de conhecimento, a partir do `motivo_revisao` que `reconciliarRegras` grava hoje. Uma regra
 * ATIVA que é palavra genérica (ou revisão comprovada) é rebaixada na leitura: nunca decide sozinha uma categoria.
 */
export function motivosDeRevisaoPersistida(motivoRevisao: string | null, chaveNormalizada: string, chavesRevisaoComprovada: ReadonlySet<string>): MotivoRevisaoBase[] {
  const motivos = new Set<MotivoRevisaoBase>()
  switch (motivoRevisao) {
    case 'placeholder':
      motivos.add('placeholder')
      break
    case 'categoria_fora_do_plano':
    case 'subcategoria_fora_do_plano':
      motivos.add('alvo_fora_da_taxonomia')
      break
    case 'keyword_conflitante':
    case 'contraparte_divergente':
      motivos.add('alvos_divergentes')
      break
  }
  if (ehPalavraGenerica(chaveNormalizada)) motivos.add('palavra_generica')
  if (chavesRevisaoComprovada.has(chaveNormalizada)) motivos.add('revisao_comprovada')
  return [...motivos]
}
