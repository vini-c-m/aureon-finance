import type { FluxoFinanceiro } from './fluxo-financeiro.js'
import { ehTipoEconomicoValido } from './classificacao.js'
import { normalizarPalavraChave, type EntradaTaxonomia } from './taxonomia.js'
import { ehIntermediario } from './intermediarios.js'

/**
 * Aprendizado futuro CONSERVADOR de classificação de transações — Despesas e Receitas (S1: lógica PURA, sem banco, IPC, UI nem
 * aplicação real; persistência é a S2). Decide se uma correção humana pode ensinar, virar candidata, ser confirmada, ficar
 * inelegível ou ser suspensa por contradição, e se um evento futuro pode receber uma regra já ATIVA.
 *
 * Princípio: dúvida = não automatizar. Errar por não classificar é preferível a classificar errado. Nada aqui usa substring
 * genérica nem fuzzy matching: a identidade é IGUALDADE de texto normalizado (trim, minúsculas, espaços colapsados — mesma
 * normalização de `normalizarPalavraChave`, sem acento/semântica) ou, só no nível N3, igualdade do texto com as sequências de 4+
 * dígitos substituídas por `#`.
 *
 * Níveis (por risco de FINALIDADE da contraparte, não só por forma do texto):
 * - N1: texto exato SEM característica de transferência pessoal (estabelecimento/folha) — aprende já na 1ª correção válida.
 * - N2: texto exato COM característica de transferência (PIX/TED/boleto/pessoa…) — o mesmo texto NÃO é identidade forte (mesma
 *       pessoa, finalidades diferentes): a 1ª decisão cria CANDIDATA; uma 2ª decisão humana compatível (outro evento) confirma.
 * - N3: modelo com parte variável (≥ 4 dígitos) — 1ª decisão cria candidata; confirma só com 2ª decisão compatível, em evento
 *       distinto e com a parte variável realmente DIFERENTE (repetir o mesmo identificador não confirma).
 *
 * Fora da identidade, por desenho: valor e data (o tipo do evento nem os recebe). Dentro: origem do documento (`origemTipo`) e
 * sentido CANÔNICO (entrada/saída), nunca o sinal cru. Identidade de conta/cartão: ver `docs` no fim deste comentário.
 *
 * LIMITE CONHECIDO DO N1 (microvalidação pós-S1): uma descrição comercial genérica que não está nas listas abaixo ("PRODUTOS VARIADOS",
 * "SUPERMERCADO"…) vira N1 na 1ª decisão. Não existe condição estrutural simples que a separe de uma identidade específica ("IFOOD",
 * "PADARIA PAO QUENTE"): ser genérica é propriedade LEXICAL, e toda regra de forma (nº de âncoras, token único, plural, tamanho)
 * erra nos dois sentidos (ver os testes). Não se criou heurística nova; o dano é limitado pelo ciclo de vida (contradição e
 * a oscilação entre correções suspendem; proveniência visível na S3) e a lista de genéricas é só o baseline aprovado.
 *
 * Identidade de conta/cartão (APENAS documentada na S1, não usada): não está no payload da entidade para Banco A nem C6 extrato;
 * Santander extrato tem `conta_id` (HMAC) por documento em `extrato_santander_escopo`; fatura C6/Itaú tem `identidade_id`
 * (nullable) em `fatura_escopo`; fatura Santander traz `titularObservado`/`cartaoObservado` no payload. Fica fora da chave nesta
 * fatia (decisão de escopo da S1); sem ela a regra vale por `origemTipo`.
 */

// ───────────────────────── tipos ─────────────────────────

export type Sentido = 'entrada' | 'saida'
export type NivelAprendizado = 'N1' | 'N2' | 'N3'
export type ModoChave = 'exata' | 'modelo'

export interface EventoParaAprendizado {
  origemTipo: string
  /** Descrição principal (`extrairDescricaoTransacao`). */
  descricao: string
  /** Complemento/detalhe da contraparte, quando o formato o traz (`detalheLancamento`/`complemento`). */
  complemento: string | null
  /**
   * Fluxo canônico calculado SEM tipo econômico (`determinarFluxoFinanceiro(origem, centavos, null)`). O sentido nunca é derivado
   * do sinal cru aqui — só `entrada`/`saida` do contrato canônico é aceito; `ambiguo`/`excluido` tornam o evento inelegível.
   */
  fluxoSemTipo: FluxoFinanceiro
  /** Largura de truncamento COMPROVADA do complemento no formato (Santander = 25); `undefined` onde não há evidência de truncamento. */
  larguraTruncamentoComplemento?: number
}

export type MotivoInelegibilidade =
  | 'origem-ausente'
  | 'texto-vazio'
  | 'sentido-nao-classificavel'
  | 'complemento-truncado'
  | 'texto-generico'

export interface PadraoAprendivel {
  nivel: NivelAprendizado
  modo: ModoChave
  origemTipo: string
  sentido: Sentido
  /** Texto normalizado (modo `exata`) ou modelo com `#` no lugar das sequências de 4+ dígitos (modo `modelo`). */
  chave: string
  /** Sequências de 4+ dígitos, na ordem (só `modelo`); vazio em `exata`. */
  variaveis: readonly string[]
  /** O texto tem característica de transferência/contraparte pessoal (informativo; N2 depende disso quando `exata`). */
  transferencia: boolean
}

export type ResultadoPadrao = ({ elegivel: true } & PadraoAprendivel) | { elegivel: false; motivo: MotivoInelegibilidade }

export interface Alvo {
  categoria: string
  subcategoria: string
  /** Só `Despesa`/`Receita` (e só quando concorda com o sentido) ou `null`. Tipos estruturais/de exclusão nunca são aprendidos. */
  tipoEconomico: 'Despesa' | 'Receita' | null
}

// ───────────────────────── normalização e elegibilidade ─────────────────────────

/** Sequências de dígitos a partir deste tamanho são parte variável (id de corrida/pedido); menores (24, 99, 12) ficam LITERAIS. */
export const MIN_DIGITOS_PARTE_VARIAVEL = 4

/** Marcadores de transferência/contraparte pessoal: tornam o texto exato N2 (nunca N1). */
const MARCADORES_TRANSFERENCIA: ReadonlySet<string> = new Set([
  'pix', 'ted', 'doc', 'tef', 'boleto', 'transferencia', 'transferência', 'transf', 'pagamento', 'pagto', 'pgto',
  'recebimento', 'recebido', 'recebida', 'enviado', 'enviada', 'envio', 'saque', 'deposito', 'depósito', 'remessa'
])

/** Palavras que não identificam ninguém: sozinhas não formam âncora. Lista mantida de propósito curta e auditável. */
const PALAVRAS_GENERICAS: ReadonlySet<string> = new Set([
  ...MARCADORES_TRANSFERENCIA,
  'de', 'da', 'do', 'das', 'dos', 'para', 'por', 'em', 'no', 'na', 'com', 'sem',
  'compra', 'compras', 'debito', 'débito', 'credito', 'crédito', 'cartao', 'cartão', 'pagamentos', 'servico', 'serviço', 'servicos', 'serviços',
  'loja', 'lojas', 'cliente', 'empresa', 'conta', 'tarifa', 'diversos', 'diversas', 'geral', 'outros', 'outras', 'outro', 'outra',
  'banco', 'bancos', 'ltda', 'eireli', 'epp', 'brasil'
])

function tokens(texto: string): string[] {
  return texto.split(/[^\p{L}\p{N}]+/u).filter((t) => t !== '')
}

/** Âncora = token só de letras, com 4+ letras, que não seja palavra genérica. */
function temAncora(texto: string): boolean {
  return tokens(texto).some((t) => /^\p{L}+$/u.test(t) && t.length >= 4 && !PALAVRAS_GENERICAS.has(t))
}

export function temMarcadorDeTransferencia(texto: string): boolean {
  return tokens(texto).some((t) => MARCADORES_TRANSFERENCIA.has(t))
}

function extrairModelo(texto: string): { chave: string; variaveis: string[] } {
  const variaveis: string[] = []
  const regex = new RegExp(`\\d{${MIN_DIGITOS_PARTE_VARIAVEL},}`, 'g')
  const chave = texto.replace(regex, (m) => {
    variaveis.push(m)
    return '#'
  })
  return { chave, variaveis }
}

/**
 * O detalhe do lançamento no extrato BB é "dd/mm hh:mm <documento da contraparte> NOME". A data, a hora e o documento (CPF/CNPJ: dado pessoal) mudam a cada ocorrência ou identificam uma
 * pessoa e NUNCA fazem parte da identidade do aprendizado: a contraparte é o NOME, como no extrato Santander. Só tira o que PRECEDE o nome e só depois de uma data/hora (um número solto, ou dígito
 * dentro do nome, fica). Sem nome sobrando devolve `null` (o padrão fica inelegível por ser genérico).
 */
export function normalizarComplementoBancoA(complemento: string | null): string | null {
  let t = (complemento ?? '').trim()
  if (t === '') return null
  const comData = /^\d{2}\/\d{2}\b/.test(t)
  if (comData) {
    t = t.replace(/^\d{2}\/\d{2}\b\s*/, '').replace(/^\d{2}:\d{2}\b\s*/, '').replace(/^\d{9,}\b\s*/, '')
  }
  return t === '' ? null : t
}

export function sentidoCanonico(fluxo: FluxoFinanceiro): Sentido | null {
  return fluxo.tipo === 'entrada' ? 'entrada' : fluxo.tipo === 'saida' ? 'saida' : null
}

/** Deriva o padrão aprendível do evento — ou o motivo pelo qual ele é inelegível (e nunca aprende nem recebe regra). */
export function derivarPadrao(evento: EventoParaAprendizado): ResultadoPadrao {
  if (evento.origemTipo.trim() === '') return { elegivel: false, motivo: 'origem-ausente' }
  const sentido = sentidoCanonico(evento.fluxoSemTipo)
  if (sentido === null) return { elegivel: false, motivo: 'sentido-nao-classificavel' }

  const complemento = evento.complemento?.trim() ?? ''
  // Complemento no limite de largura do emissor: o nome da contraparte pode estar CORTADO (o mesmo texto pode ser de pessoas diferentes). Só aprende
  // SAÍDA (Despesas), só pelo texto idêntico (nunca por prefixo parecido), nunca com parte variável, e sempre como N2: candidata na 1ª decisão,
  // ativa só com uma 2ª decisão humana compatível em outro evento; qualquer divergência suspende (máquina de estados comum).
  const truncado = complemento !== '' && evento.larguraTruncamentoComplemento !== undefined && complemento.length >= evento.larguraTruncamentoComplemento
  if (truncado && sentido !== 'saida') return { elegivel: false, motivo: 'complemento-truncado' }

  const texto = normalizarPalavraChave(complemento === '' ? evento.descricao : `${evento.descricao} ${complemento}`)
  if (texto === '') return { elegivel: false, motivo: 'texto-vazio' }
  if (!temAncora(texto)) return { elegivel: false, motivo: 'texto-generico' }

  const transferencia = temMarcadorDeTransferencia(texto)
  const modelo = extrairModelo(texto)
  if (truncado) {
    if (modelo.variaveis.length > 0) return { elegivel: false, motivo: 'complemento-truncado' }
    return { elegivel: true, nivel: 'N2', modo: 'exata', origemTipo: evento.origemTipo, sentido, chave: texto, variaveis: [], transferencia }
  }
  if (modelo.variaveis.length > 0) {
    return { elegivel: true, nivel: 'N3', modo: 'modelo', origemTipo: evento.origemTipo, sentido, chave: modelo.chave, variaveis: modelo.variaveis, transferencia }
  }
  // Intermediário/marketplace: a plataforma não identifica a finalidade — vira candidata na 1ª decisão e só ativa com uma 2ª decisão compatível (N2).
  return { elegivel: true, nivel: transferencia || ehIntermediario(texto) ? 'N2' : 'N1', modo: 'exata', origemTipo: evento.origemTipo, sentido, chave: texto, variaveis: [], transferencia }
}

/** Chave de identidade da regra: origem + sentido + modo + texto. Valor e data nunca entram. */
export function identidadeDoPadrao(p: Pick<PadraoAprendivel, 'origemTipo' | 'sentido' | 'modo' | 'chave'>): string {
  return [p.origemTipo, p.sentido, p.modo, p.chave].join('\u0000')
}

// ───────────────────────── alvo (o que pode ser aprendido) ─────────────────────────

export type MotivoAlvoInvalido =
  | 'categoria-ausente'
  | 'tipo-estrutural'
  | 'tipo-desconhecido'
  | 'tipo-discorda-do-sentido'
  | 'fora-da-taxonomia'

export type ResultadoAlvo = { valido: true; alvo: Alvo } | { valido: false; motivo: MotivoAlvoInvalido }

/**
 * Valida o que a correção humana define. A ocorrência pode ser salva mesmo quando o alvo não é aprendível (ex.: categoria fora da
 * taxonomia): este resultado só diz se vira CONHECIMENTO. Igualdade exata de Categoria/Subcategoria com a taxonomia (sem casefold).
 */
export function avaliarAlvo(
  entrada: { categoria: string | null; subcategoria: string | null; tipoEconomico: string | null },
  sentido: Sentido,
  taxonomia: readonly EntradaTaxonomia[]
): ResultadoAlvo {
  const categoria = entrada.categoria?.trim() ?? ''
  const subcategoria = entrada.subcategoria?.trim() ?? ''
  if (categoria === '' || subcategoria === '') return { valido: false, motivo: 'categoria-ausente' }

  let tipoEconomico: Alvo['tipoEconomico'] = null
  if (entrada.tipoEconomico !== null) {
    if (!ehTipoEconomicoValido(entrada.tipoEconomico)) return { valido: false, motivo: 'tipo-desconhecido' }
    if (entrada.tipoEconomico !== 'Despesa' && entrada.tipoEconomico !== 'Receita') return { valido: false, motivo: 'tipo-estrutural' }
    // Despesa/Receita forçam o fluxo ignorando o sinal (`determinarFluxoFinanceiro`): só valem quando CONCORDAM com o sentido.
    if ((entrada.tipoEconomico === 'Despesa') !== (sentido === 'saida')) return { valido: false, motivo: 'tipo-discorda-do-sentido' }
    tipoEconomico = entrada.tipoEconomico
  }

  if (!taxonomia.some((t) => t.categoria === categoria && t.subcategoria === subcategoria)) return { valido: false, motivo: 'fora-da-taxonomia' }
  return { valido: true, alvo: { categoria, subcategoria, tipoEconomico } }
}

/**
 * A classificação FINAL da ocorrência diverge do alvo que a regra aplicou? Categoria/Subcategoria (inclusive remoção) diferentes → sim.
 * Iguais: só diverge se o tipo econômico final é incompatível com o sentido (estrutural, ou Receita sobre saída / Despesa sobre
 * entrada); `null` ou o tipo do sentido são compatíveis (refinamento, não contradição). Não olha taxonomia: "não aprendível" ≠ "divergente".
 */
export function divergeDoAlvo(alvo: Alvo, sentido: Sentido, final: { categoria: string | null; subcategoria: string | null; tipoEconomico: string | null }): boolean {
  if (final.categoria !== alvo.categoria || final.subcategoria !== alvo.subcategoria) return true
  if (final.tipoEconomico === null) return false
  return final.tipoEconomico !== (sentido === 'saida' ? 'Despesa' : 'Receita')
}

export function alvosIguais(a: Alvo, b: Alvo): boolean {
  return a.categoria === b.categoria && a.subcategoria === b.subcategoria && a.tipoEconomico === b.tipoEconomico
}

export type ResultadoCorrecao =
  | { aprendivel: true; padrao: PadraoAprendivel; alvo: Alvo }
  | { aprendivel: false; motivo: MotivoInelegibilidade | MotivoAlvoInvalido }

/** Atalho para a S3: evento + o que o usuário definiu → pode virar conhecimento? */
export function avaliarCorrecao(
  evento: EventoParaAprendizado,
  definido: { categoria: string | null; subcategoria: string | null; tipoEconomico: string | null },
  taxonomia: readonly EntradaTaxonomia[]
): ResultadoCorrecao {
  const padrao = derivarPadrao(evento)
  if (!padrao.elegivel) return { aprendivel: false, motivo: padrao.motivo }
  const alvo = avaliarAlvo(definido, padrao.sentido, taxonomia)
  if (!alvo.valido) return { aprendivel: false, motivo: alvo.motivo }
  const { nivel, modo, origemTipo, sentido, chave, variaveis, transferencia } = padrao
  return { aprendivel: true, padrao: { nivel, modo, origemTipo, sentido, chave, variaveis, transferencia }, alvo: alvo.alvo }
}

// ───────────────────────── máquina de estados ─────────────────────────

/**
 * - candidata: aguarda confirmação (N2/N3); - ativa: aplicável; - suspensa: BLOQUEADA pelo mecanismo de segurança (divergência ou 2ª
 * correção); - desativada: ação HUMANA de esquecer/desligar. Só `ativa` é aplicável; suspensa e desativada nunca voltam sozinhas.
 */
export type StatusRegra = 'candidata' | 'ativa' | 'suspensa' | 'desativada'
export type MotivoSuspensao = 'divergencia' | 'segunda-correcao'

/** Uma decisão humana DISTINTA (por evento) que sustenta o padrão. */
export interface Evidencia {
  eventoId: string
  alvo: Alvo
  /** Parte variável (N3); vazio nos demais. */
  variaveis: readonly string[]
}

export interface EstadoPadrao {
  padrao: PadraoAprendivel
  status: StatusRegra
  /** Alvo vigente (ativa) ou proposto (candidata); o último conhecido quando suspensa. */
  alvo: Alvo
  evidencias: readonly Evidencia[]
  /** Alvos que a regra já teve antes (só rastreabilidade; não decide nada). */
  alvosAnteriores: readonly Alvo[]
  /**
   * Correções humanas POSTERIORES à criação (de ocorrência classificada pela própria regra). Criação = aprendizado inicial (0); a 1ª
   * correção atualiza o alvo (1); a 2ª suspende a regra, quaisquer que sejam os alvos (A→B→A e A→B→C). Só desta vez e lote não contam.
   */
  correcoes: number
  motivoSuspensao: MotivoSuspensao | null
}

export type DecisaoHumana =
  /** Decisão manual explícita do usuário sobre um evento (`aplicadaPelaRegra`: o evento tinha sido classificado por ESTA regra). */
  | { tipo: 'ensino'; eventoId: string; alvo: Alvo; variaveis: readonly string[]; aplicadaPelaRegra: boolean }
  /** "Só desta vez": não ensina, não confirma, não contradiz e não suspende. */
  | { tipo: 'excecao'; eventoId: string }
  /** Replicação em lote: nunca conta como decisão (nem ensina, nem confirma, nem contradiz). */
  | { tipo: 'lote'; eventoId: string; alvo: Alvo }
  /**
   * Correção humana de uma ocorrência classificada por esta regra ATIVA para algo que diverge do alvo aplicado e NÃO pode virar
   * conhecimento (sem substituto seguro): prova que o alvo automático errou → suspende na hora (`divergencia`). Não é "1ª correção":
   * não altera alvo, evidências nem contador. Nunca é emitida por "Só desta vez".
   */
  | { tipo: 'contradicao'; eventoId: string }
  /** "Esquecer/desligar" a regra (ação humana): futuras ocorrências deixam de recebê-la; histórico e evidências são preservados. */
  | { tipo: 'desativacao' }
  /** Ato humano EXPLÍCITO de retomar a regra com um alvo (a única forma de sair de `suspensa` ou `desativada`). */
  | { tipo: 'reativacao'; eventoId: string; alvo: Alvo; variaveis: readonly string[] }
  /**
   * Pedido EXPLÍCITO de reaprender uma regra `suspensa`/`desativada` a partir de uma nova decisão humana (a aplicação decide quando o pedido é explícito).
   * Recomeça do zero com a decisão nova: só esta evidência, contador zerado, alvo antigo guardado em `alvosAnteriores`. N1 volta ativa; N2/N3 voltam CANDIDATAS
   * (continuam exigindo a 2ª decisão compatível em outra ocorrência). Em qualquer outro estado não faz nada.
   */
  | { tipo: 'reaprendizado'; eventoId: string; alvo: Alvo; variaveis: readonly string[] }

export type EfeitoTransicao =
  | 'ignorada'
  | 'criada-ativa'
  | 'criada-candidata'
  | 'candidata-confirmada'
  | 'evidencia-registrada'
  | 'regra-atualizada'
  | 'suspensa-divergencia'
  | 'suspensa-segunda-correcao'
  | 'reativada'
  | 'reaprendida'
  | 'reaprendida-candidata'
  | 'desativada'

export interface Transicao {
  estado: EstadoPadrao | null
  efeito: EfeitoTransicao
}

const chaveVariaveis = (v: readonly string[]) => v.join('\u0000')

function comEvidencia(evidencias: readonly Evidencia[], nova: Evidencia): Evidencia[] {
  return [...evidencias.filter((e) => e.eventoId !== nova.eventoId), nova]
}

function alvosDistintos(evidencias: readonly Evidencia[]): number {
  const vistos: Alvo[] = []
  for (const e of evidencias) if (!vistos.some((v) => alvosIguais(v, e.alvo))) vistos.push(e.alvo)
  return vistos.length
}

function confirma(nivel: NivelAprendizado, evidencias: readonly Evidencia[]): boolean {
  if (nivel === 'N1') return evidencias.length >= 1
  if (nivel === 'N2') return new Set(evidencias.map((e) => e.eventoId)).size >= 2
  // N3: duas decisões em eventos distintos E com a parte variável realmente diferente.
  return new Set(evidencias.map((e) => chaveVariaveis(e.variaveis))).size >= 2
}

/**
 * Transição pura da máquina de estados. Devolve o novo estado (ou `null` quando nada existe/nada foi criado) e o efeito. Nunca
 * muta a entrada. `padrao` é o padrão do evento decidido (deve ter a MESMA identidade de `estado`, quando houver).
 */
export function aplicarDecisao(estado: EstadoPadrao | null, padrao: PadraoAprendivel, decisao: DecisaoHumana): Transicao {
  if (estado !== null && identidadeDoPadrao(estado.padrao) !== identidadeDoPadrao(padrao)) {
    throw new Error('decisão aplicada a um estado de outra identidade')
  }
  if (decisao.tipo === 'excecao' || decisao.tipo === 'lote') return { estado, efeito: 'ignorada' }

  if (decisao.tipo === 'contradicao') {
    // Só regra ATIVA é suspensa; suspensa/desativada já não se aplicam; candidata nunca foi aplicada (e nem recebe este evento).
    if (estado === null || estado.status !== 'ativa') return { estado, efeito: 'ignorada' }
    return { estado: { ...estado, status: 'suspensa', motivoSuspensao: 'divergencia' }, efeito: 'suspensa-divergencia' }
  }

  if (decisao.tipo === 'desativacao') {
    if (estado === null || estado.status === 'desativada') return { estado, efeito: 'ignorada' }
    return { estado: { ...estado, status: 'desativada', motivoSuspensao: null }, efeito: 'desativada' }
  }

  if (decisao.tipo === 'reativacao') {
    if (estado === null || estado.status === 'ativa') return { estado, efeito: 'ignorada' }
    const novo: EstadoPadrao = {
      padrao: estado.padrao,
      status: 'ativa',
      alvo: decisao.alvo,
      evidencias: [{ eventoId: decisao.eventoId, alvo: decisao.alvo, variaveis: decisao.variaveis }],
      alvosAnteriores: alvosAnterioresCom(estado, decisao.alvo),
      correcoes: 0,
      motivoSuspensao: null
    }
    return { estado: novo, efeito: 'reativada' }
  }

  if (decisao.tipo === 'reaprendizado') {
    if (estado === null || (estado.status !== 'suspensa' && estado.status !== 'desativada')) return { estado, efeito: 'ignorada' }
    const ativa = estado.padrao.nivel === 'N1'
    const novo: EstadoPadrao = {
      padrao: estado.padrao,
      status: ativa ? 'ativa' : 'candidata',
      alvo: decisao.alvo,
      evidencias: [{ eventoId: decisao.eventoId, alvo: decisao.alvo, variaveis: decisao.variaveis }],
      alvosAnteriores: alvosAnterioresCom(estado, decisao.alvo),
      correcoes: 0,
      motivoSuspensao: null
    }
    return { estado: novo, efeito: ativa ? 'reaprendida' : 'reaprendida-candidata' }
  }

  const evidenciaNova: Evidencia = { eventoId: decisao.eventoId, alvo: decisao.alvo, variaveis: decisao.variaveis }

  if (estado === null) {
    const status: StatusRegra = padrao.nivel === 'N1' ? 'ativa' : 'candidata'
    return {
      estado: { padrao, status, alvo: decisao.alvo, evidencias: [evidenciaNova], alvosAnteriores: [], correcoes: 0, motivoSuspensao: null },
      efeito: status === 'ativa' ? 'criada-ativa' : 'criada-candidata'
    }
  }

  // Suspensa e desativada são PEGAJOSAS: decisões posteriores só ficam registradas; reativar exige ato humano explícito (`reativacao`).
  if (estado.status === 'suspensa' || estado.status === 'desativada') {
    return { estado: { ...estado, evidencias: comEvidencia(estado.evidencias, evidenciaNova) }, efeito: 'evidencia-registrada' }
  }

  if (estado.status === 'candidata') {
    const evidencias = comEvidencia(estado.evidencias, evidenciaNova)
    if (alvosDistintos(evidencias) > 1) {
      return { estado: { ...estado, status: 'suspensa', evidencias, motivoSuspensao: 'divergencia' }, efeito: 'suspensa-divergencia' }
    }
    if (confirma(estado.padrao.nivel, evidencias)) {
      return { estado: { ...estado, status: 'ativa', alvo: decisao.alvo, evidencias }, efeito: 'candidata-confirmada' }
    }
    return { estado: { ...estado, alvo: decisao.alvo, evidencias }, efeito: 'evidencia-registrada' }
  }

  // status === 'ativa'
  const mesmoAlvo = alvosIguais(decisao.alvo, estado.alvo)
  const eventoQueEnsinou = estado.evidencias.length === 1 && estado.evidencias[0]!.eventoId === decisao.eventoId

  if (decisao.aplicadaPelaRegra) {
    // Correção humana da PRÓPRIA regra: a decisão mais recente vence (refinamentos sucessivos, A→B→C, atualizam o alvo). Suspende só na OSCILAÇÃO: depois de já
    // ter havido uma correção, voltar a uma classificação anterior (A→B→A) mostra que a identidade não determina o alvo.
    if (mesmoAlvo) return { estado, efeito: 'ignorada' }
    if (estado.correcoes >= 1 && estado.alvosAnteriores.some((a) => alvosIguais(a, decisao.alvo))) {
      return {
        estado: { ...estado, status: 'suspensa', evidencias: comEvidencia(estado.evidencias, evidenciaNova), correcoes: estado.correcoes + 1, motivoSuspensao: 'segunda-correcao' },
        efeito: 'suspensa-segunda-correcao'
      }
    }
    return {
      estado: { ...estado, alvo: decisao.alvo, evidencias: [evidenciaNova], alvosAnteriores: alvosAnterioresCom(estado, decisao.alvo), correcoes: estado.correcoes + 1 },
      efeito: 'regra-atualizada'
    }
  }

  if (eventoQueEnsinou) {
    // O evento que CRIOU a regra, refeito (ex.: engano no aprendizado inicial): ainda é o aprendizado inicial, não consome correção.
    if (mesmoAlvo) return { estado, efeito: 'ignorada' }
    return { estado: { ...estado, alvo: decisao.alvo, evidencias: [evidenciaNova], alvosAnteriores: alvosAnterioresCom(estado, decisao.alvo) }, efeito: 'regra-atualizada' }
  }

  if (mesmoAlvo) return { estado: { ...estado, evidencias: comEvidencia(estado.evidencias, evidenciaNova) }, efeito: 'evidencia-registrada' }

  // Decisão manual DIVERGENTE em OUTRA ocorrência da mesma identidade: a identidade não determina o alvo → suspende.
  return {
    estado: { ...estado, status: 'suspensa', evidencias: comEvidencia(estado.evidencias, evidenciaNova), motivoSuspensao: 'divergencia' },
    efeito: 'suspensa-divergencia'
  }
}

function alvosAnterioresCom(estado: EstadoPadrao, novo: Alvo): Alvo[] {
  const lista = [...estado.alvosAnteriores]
  if (!alvosIguais(estado.alvo, novo) && !lista.some((a) => alvosIguais(a, estado.alvo))) lista.push(estado.alvo)
  return lista
}

// ───────────────────────── aplicação a um evento futuro ─────────────────────────

export type ResolucaoRegra =
  | { tipo: 'aplicar'; alvo: Alvo; estado: EstadoPadrao }
  | { tipo: 'nao-aplicar'; motivo: 'inelegivel' | 'sem-regra' | 'candidata' | 'suspensa' | 'desativada' | 'conflito'; detalhe?: MotivoInelegibilidade }

/** Só regra ATIVA com a MESMA identidade (origem + sentido + modo + chave) é aplicada; candidata e suspensa nunca. */
export function resolverRegra(evento: EventoParaAprendizado, estados: readonly EstadoPadrao[]): ResolucaoRegra {
  const padrao = derivarPadrao(evento)
  if (!padrao.elegivel) return { tipo: 'nao-aplicar', motivo: 'inelegivel', detalhe: padrao.motivo }
  const id = identidadeDoPadrao(padrao)
  const iguais = estados.filter((e) => identidadeDoPadrao(e.padrao) === id)
  if (iguais.length === 0) return { tipo: 'nao-aplicar', motivo: 'sem-regra' }
  if (iguais.length > 1) return { tipo: 'nao-aplicar', motivo: 'conflito' }
  const estado = iguais[0]!
  if (estado.status === 'ativa') return { tipo: 'aplicar', alvo: estado.alvo, estado }
  return { tipo: 'nao-aplicar', motivo: estado.status }
}
