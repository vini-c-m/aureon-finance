/**
 * Receita manual ("Cadastro manual de receita"; "nunca somar ledger manual +
 * documento para o mesmo evento; a coincidência nunca é resolvida silenciosamente"). Fato de origem MANUAL, explícito
 * (`origem: 'manual'`), nunca indistinguível do documental. Salário é uma CATEGORIA possível (Receitas / Salário, a mesma
 * taxonomia dos créditos documentais), não uma entidade especial. Não há recorrência. Valor em centavos inteiros positivos.
 *
 * Coincidência: igualdade EXATA de data efetiva de recebimento e valor com créditos documentais acessíveis (transação de
 * extrato vigente ou provento BTG recebido). É um AVISO, nunca prova de identidade: candidatos são devolvidos separados, sem
 * fuzzy, sem união, sem cópia. A decisão humana referencia o candidato ESPECÍFICO.
 *
 * Este módulo é puro. A receita manual AINDA não entra em nenhum total: `elegivelParaSomaFutura` só declara o contrato.
 */

export const ORIGEM_MANUAL = 'manual' as const
export type EstadoRegistroReceitaManual = 'ativa' | 'cancelada'

export class ReceitaManualInvalidaError extends Error {
  constructor(public readonly campo: 'descricao' | 'valor' | 'data' | 'categoria' | 'subcategoria' | 'chave', mensagem: string) {
    super(mensagem)
  }
}

const LIMITE_DESCRICAO = 200
const PADRAO_ISO = /^(\d{4})-(\d{2})-(\d{2})$/

export interface DadosReceitaManual {
  descricao: string
  /** Centavos inteiros, positivo. */
  valorCentavos: number
  /** ISO yyyy-mm-dd — data em que o dinheiro efetivamente caiu (mesma regra da Decisão 1). */
  dataRecebimento: string
  categoria: string
  subcategoria: string | null
}

function colapsar(texto: string): string {
  return texto.normalize('NFC').replace(/\s+/g, ' ').trim()
}

export function dataIsoValida(data: string): boolean {
  const m = PADRAO_ISO.exec(data)
  if (!m) return false
  const [ano, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const d = new Date(Date.UTC(ano, mes - 1, dia))
  return d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia
}

/** Valida e normaliza (espaços colapsados). Nunca infere categoria, data nem valor. */
export function validarDadosReceitaManual(bruto: { descricao?: unknown; valorCentavos?: unknown; dataRecebimento?: unknown; categoria?: unknown; subcategoria?: unknown }): DadosReceitaManual {
  if (typeof bruto.descricao !== 'string' || colapsar(bruto.descricao) === '') throw new ReceitaManualInvalidaError('descricao', 'descrição obrigatória')
  const descricao = colapsar(bruto.descricao)
  if (descricao.length > LIMITE_DESCRICAO) throw new ReceitaManualInvalidaError('descricao', `descrição acima de ${LIMITE_DESCRICAO} caracteres`)
  if (typeof bruto.valorCentavos !== 'number' || !Number.isSafeInteger(bruto.valorCentavos) || bruto.valorCentavos <= 0) {
    throw new ReceitaManualInvalidaError('valor', 'valor deve ser um inteiro positivo de centavos')
  }
  if (typeof bruto.dataRecebimento !== 'string' || !dataIsoValida(bruto.dataRecebimento)) {
    throw new ReceitaManualInvalidaError('data', 'data efetiva de recebimento deve ser uma data ISO válida (aaaa-mm-dd)')
  }
  if (typeof bruto.categoria !== 'string' || colapsar(bruto.categoria) === '') throw new ReceitaManualInvalidaError('categoria', 'categoria obrigatória')
  let subcategoria: string | null = null
  if (bruto.subcategoria !== undefined && bruto.subcategoria !== null) {
    if (typeof bruto.subcategoria !== 'string') throw new ReceitaManualInvalidaError('subcategoria', 'subcategoria inválida')
    subcategoria = colapsar(bruto.subcategoria) === '' ? null : colapsar(bruto.subcategoria)
  }
  return { descricao, valorCentavos: bruto.valorCentavos, dataRecebimento: bruto.dataRecebimento, categoria: colapsar(bruto.categoria), subcategoria }
}

export function validarChaveSolicitacao(chave: unknown): string {
  if (typeof chave !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(chave)) {
    throw new ReceitaManualInvalidaError('chave', 'chave de solicitação inválida (8–128 caracteres [A-Za-z0-9._:-])')
  }
  return chave
}

// ---------------------------------------------------------------------------------------------- candidatos

export type TipoCandidato = 'transacao' | 'renda-btg'

/** Crédito documental ACESSÍVEL (já filtrado pela vigência) — só o necessário para a comparação exata. */
export interface CreditoDocumental {
  /** Identidade estável do candidato: `transacao:<entidade_definitiva.id>` ou `btg:<documento_fisico_id>:<linha>`. */
  ref: string
  tipo: TipoCandidato
  dataIso: string
  valorCentavos: number
  documentoFisicoId: string
  /** Só para o humano decidir; nunca entra em comparação. */
  descricao: string
  /** Rótulo de origem (`lancamento-santander`, `lancamento-banco-a`… ou natureza BTG). */
  origem: string
}

export function refTransacao(entidadeDefinitivaId: number): string {
  return `transacao:${entidadeDefinitivaId}`
}
export function refRendaBtg(documentoFisicoId: string, linha: number): string {
  return `btg:${documentoFisicoId}:${linha}`
}

/**
 * Candidatos = créditos documentais com data e valor EXATAMENTE iguais. Devolvidos SEPARADOS e em ordem determinística;
 * nunca deduplicados (dois créditos iguais na mesma data são dois candidatos) nem unidos. Coincidência ≠ identidade.
 */
export function encontrarCandidatosExatos(receita: Pick<DadosReceitaManual, 'dataRecebimento' | 'valorCentavos'>, creditos: readonly CreditoDocumental[]): CreditoDocumental[] {
  return creditos
    .filter((c) => c.dataIso === receita.dataRecebimento && c.valorCentavos === receita.valorCentavos)
    .sort((a, b) => a.ref.localeCompare(b.ref))
}

// ------------------------------------------------------------------------------------ fontes e estado

export type SituacaoFonteTransacoes = 'consultada' | 'incerta'
export type SituacaoFonteBtg = 'temporariamente-suspensa' | 'consultada' | 'sem-cobertura' | 'identidade-bloqueada' | 'falha'

export interface SituacaoFontes {
  /** `incerta`: a vigência dos extratos Santander do mês não está definida — uma coincidência poderia estar fora do que foi lido. */
  transacoes: SituacaoFonteTransacoes
  btg: SituacaoFonteBtg
}

export function verificacaoCompleta(f: SituacaoFontes): boolean {
  return f.transacoes === 'consultada' && (f.btg === 'consultada' || f.btg === 'sem-cobertura')
}

/**
 * Estado de coincidência (explícito, derivado — nunca "sem candidato" por falta de leitura):
 * - `sem-candidato`: fontes verificadas e nenhum crédito documental com data e valor iguais;
 * - `pendente-decisao`: há candidato(s) sem decisão humana — NÃO pode ser somado;
 * - `vinculado-documental`: o usuário declarou que a receita é o MESMO fato de um candidato específico — o fato documental
 *   conta; a manual NÃO soma;
 * - `confirmado-distinto`: o usuário declarou que a receita é um fato DISTINTO de todos os candidatos;
 * - `verificacao-indisponivel`: uma fonte não pôde ser verificada (vigência Santander incerta, identidade BTG bloqueada ou
 *   falha de leitura) — coincidência desconhecida, NÃO pode ser somado.
 */
export type EstadoCoincidencia = 'sem-candidato' | 'pendente-decisao' | 'vinculado-documental' | 'confirmado-distinto' | 'verificacao-indisponivel'

export type TipoDecisao = 'vincular' | 'distinto'

export interface DecisaoAtiva {
  id: number
  candidatoRef: string
  candidatoTipo: TipoCandidato
  tipo: TipoDecisao
}

export interface CandidatoComDecisao {
  candidato: CreditoDocumental
  decisao: { id: number; tipo: TipoDecisao } | null
}

export interface ResultadoCoincidencia {
  estado: EstadoCoincidencia
  candidatos: CandidatoComDecisao[]
  /** Decisões ativas cujo candidato deixou de valer (documento sem vigência, receita editada…) e cuja fonte FOI verificada: devem ser invalidadas. */
  decisoesObsoletas: number[]
}

function fonteDoCandidato(tipo: TipoCandidato, f: SituacaoFontes): boolean {
  return tipo === 'transacao' ? f.transacoes === 'consultada' : f.btg === 'consultada' || f.btg === 'sem-cobertura'
}

export function derivarCoincidencia(candidatosAtuais: readonly CreditoDocumental[], decisoesAtivas: readonly DecisaoAtiva[], fontes: SituacaoFontes): ResultadoCoincidencia {
  const porRef = new Map(decisoesAtivas.map((d) => [d.candidatoRef, d]))
  const candidatos: CandidatoComDecisao[] = candidatosAtuais.map((candidato) => {
    const d = porRef.get(candidato.ref)
    return { candidato, decisao: d ? { id: d.id, tipo: d.tipo } : null }
  })
  const atuais = new Set(candidatosAtuais.map((c) => c.ref))
  // Só é "obsoleta" uma decisão cuja fonte foi verificada e o candidato não está mais lá; fonte não verificada = suspensa, nunca apagada.
  const decisoesObsoletas = decisoesAtivas.filter((d) => !atuais.has(d.candidatoRef) && fonteDoCandidato(d.candidatoTipo, fontes)).map((d) => d.id)

  if (!verificacaoCompleta(fontes)) return { estado: 'verificacao-indisponivel', candidatos, decisoesObsoletas }
  if (candidatos.length === 0) return { estado: 'sem-candidato', candidatos, decisoesObsoletas }
  if (candidatos.some((c) => c.decisao === null)) return { estado: 'pendente-decisao', candidatos, decisoesObsoletas }
  if (candidatos.some((c) => c.decisao?.tipo === 'vincular')) return { estado: 'vinculado-documental', candidatos, decisoesObsoletas }
  return { estado: 'confirmado-distinto', candidatos, decisoesObsoletas }
}

/**
 * CONTRATO da soma FUTURA (ainda não ligada a nenhum total): só uma receita ATIVA e sem coincidência a resolver soma —
 * `sem-candidato` ou `confirmado-distinto`. Pendente, indisponível, vinculada (o fato documental já conta) e cancelada nunca.
 */
export function elegivelParaSomaFutura(estadoRegistro: EstadoRegistroReceitaManual, estado: EstadoCoincidencia): boolean {
  return estadoRegistro === 'ativa' && (estado === 'sem-candidato' || estado === 'confirmado-distinto')
}
