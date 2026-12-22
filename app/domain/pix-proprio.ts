/**
 * PIX entre contas próprias (conhecimento do usuário).
 * Auditoria do corpus real (C6 Extrato) mostrou dois moldes de frase com
 * contraparte nomeada: "PIX enviado para X" / "PIX recebido de X" ("Pix
 * recusado"/"Pix estornado" não têm contraparte e não passam por aqui —
 * nunca inventa um nome onde não há). Auditoria posterior do Santander
 * Extrato (correção pós-demo) mostrou um TERCEIRO molde real, sem
 * preposição: "PIX RECEBIDO X" / "PIX ENVIADO X" — a preposição
 * ("de"/"para") é opcional no padrão para cobrir os dois formatos
 * comprovados sem enfraquecer o match (continua exigindo literalmente
 * "pix enviado|recebido" no início). Este módulo só EXTRAI a contraparte nomeada; reconhecer
 * que ela é um titular de conta do usuário é feito pela prova documental
 * (`prova-transferencia-propria.ts`) — não há mais cadastro de identidade.
 */

/**
 * "PIX AGENDADO" (extrato Santander real): PIX programado que foi executado na data do lançamento — o débito de uma transferência, igual ao "PIX ENVIADO"
 * para efeito de contraparte (auditoria forense Pacote 3, F04: três transferências para o próprio titular, R$ 13.200,00, ficavam como Saída por não casar o molde).
 * O molde exige a contraparte nomeada; "PIX AGENDADO" sem nome nunca vira transferência própria.
 */
const PADRAO_PIX_ENVIADO = /^pix\s+(?:enviado|agendado)\s+(?:para\s+)?(.+)$/i
const PADRAO_PIX_RECEBIDO = /^pix\s+recebido\s+(?:de\s+)?(.+)$/i

/**
 * Molde observado LITERALMENTE no extrato Santander real: "TED RECEBIDA <remetente>" (sem preposição, complemento truncado como no PIX).
 * Só o molde "recebida" tem evidência real no corpus; "TED enviada" é tratada pelo molde simétrico abaixo, seguro por igualdade exata.
 * Mesma prova do PIX próprio: só vira transferência interna se o remetente nomeado bater EXATO com uma identidade configurada.
 */
const PADRAO_TED_RECEBIDA = /^ted\s+recebida\s+(.+)$/i

/**
 * "TED ENVIADA <favorecido>" — molde SIMÉTRICO ao observado em "TED RECEBIDA". Nenhuma ocorrência no corpus auditado (o extrato Santander
 * real só traz TED recebida): não há evidência do rótulo literal. É seguro por construção — a contraparte só conta quando bate EXATAMENTE (normalizada)
 * com uma identidade própria configurada ou confirmada; qualquer outro formato ("TED ENVIADA CONTA OUTRO BANCO...") não casa com nenhuma identidade e
 * permanece indeterminado. Nunca amplia o que uma TED comum ou de terceiro é.
 */
const PADRAO_TED_ENVIADA = /^ted\s+enviad[ao]\s+(?:para\s+)?(.+)$/i

export interface ContraparteObservadaPix {
  direcao: 'enviado' | 'recebido'
  nomeNormalizado: string
}

export function normalizarIdentidade(nome: string): string {
  return nome.trim().toLowerCase().replace(/\s+/g, ' ')
}

/**
 * Extrai a contraparte de um PIX a partir do texto observado — `null`
 * quando o texto não segue exatamente um dos dois moldes comprovados
 * (nunca tenta adivinhar um nome de um formato diferente).
 */
export function extrairContraparteObservadaPix(textoObservado: string): ContraparteObservadaPix | null {
  const texto = textoObservado.trim()

  const enviado = PADRAO_PIX_ENVIADO.exec(texto)
  if (enviado) return { direcao: 'enviado', nomeNormalizado: normalizarIdentidade(enviado[1]!) }

  const recebido = PADRAO_PIX_RECEBIDO.exec(texto)
  if (recebido) return { direcao: 'recebido', nomeNormalizado: normalizarIdentidade(recebido[1]!) }

  return null
}

export function extrairContraparteObservadaTedRecebida(textoObservado: string): ContraparteObservadaPix | null {
  const m = PADRAO_TED_RECEBIDA.exec(textoObservado.trim())
  return m ? { direcao: 'recebido', nomeNormalizado: normalizarIdentidade(m[1]!) } : null
}

export function extrairContraparteObservadaTedEnviada(textoObservado: string): ContraparteObservadaPix | null {
  const m = PADRAO_TED_ENVIADA.exec(textoObservado.trim())
  return m ? { direcao: 'enviado', nomeNormalizado: normalizarIdentidade(m[1]!) } : null
}

/**
 * Banco A (extrato BB) — "Pix - Recebido" / "Pix - Enviado". A contraparte vem no DETALHE, numa coluna de largura fixa: data e hora, o CPF do pagador
 * (só no recebido) e o nome, tudo cortado em ~38 caracteres. Medido nos três extratos reais: os 6 PIX do documento têm detalhe com 37 ou 38 caracteres
 * (o 38º é espaço ou zeros à esquerda do CPF) — o nome aparece TRUNCADO ("CARLOS ALBERTO", "CARLOS ALB", "CARLOS ALBERTO PEREIRA DE").
 *
 * Como não há largura de NOME fixa, a prova é a largura TOTAL do campo: detalhe com pelo menos `LARGURA_DETALHE_BANCO_A - 1` caracteres está cortado, e então o nome
 * visível pode ser PREFIXO da identidade configurada. Detalhe mais curto (não cortado) exige igualdade total — nunca prefixo. O CPF lido na linha NUNCA entra na decisão
 * (não há CPF configurado; a identidade própria continua sendo só o nome que o usuário cadastrou).
 */
export const LARGURA_DETALHE_BANCO_A = 38
/** Prefixo visível mínimo (caracteres do nome) para aceitar nome cortado: evita casar com "CARLOS" sozinho. */
export const MINIMO_NOME_CORTADO_BANCO_A = 11

const PADRAO_PIX_BANCO_A = /^pix\s*-?\s*(enviado|recebido)\s+(.+)$/i
const PADRAO_DETALHE_BANCO_A = /^(\d{2}\/\d{2})\s+(\d{2}:\d{2})\s+(?:\d{8,14}\s+)?(.+)$/

export interface ContraparteBancoA extends ContraparteObservadaPix {
  /** `true` quando o detalhe ocupa a largura inteira do campo: o nome pode estar cortado. */
  nomePodeEstarCortado: boolean
}

export function extrairContraparteObservadaPixBancoA(textoObservado: string): ContraparteBancoA | null {
  const m = PADRAO_PIX_BANCO_A.exec(textoObservado.trim())
  if (!m) return null
  const detalhe = m[2]!.trim()
  const d = PADRAO_DETALHE_BANCO_A.exec(detalhe)
  if (!d) return null
  return {
    direcao: m[1]!.toLowerCase() === 'enviado' ? 'enviado' : 'recebido',
    nomeNormalizado: normalizarIdentidade(d[3]!),
    nomePodeEstarCortado: detalhe.length >= LARGURA_DETALHE_BANCO_A - 1
  }
}

/**
 * Extrato C6, "RECEBIMENTO DE TED" (evidência real: título fixo e descrição "<CPF de 11 dígitos>-<NOME>", cortada em 40 caracteres pelo banco). A contraparte só existe nesse molde
 * literal; o CPF acompanha o nome e é o que permite confirmar, por documento (a Capa BTG do titular), que o remetente é o próprio titular — nunca o nome sozinho. Qualquer outro
 * formato devolve `null`.
 */
export const LARGURA_DESCRICAO_C6 = 40
const PADRAO_TED_RECEBIDA_C6 = /^(\d{11})-(\S.*)$/

export interface ContraparteTedRecebidaC6 {
  cpf: string
  nomeNormalizado: string
  /** A descrição ocupa a largura inteira do campo: o nome pode estar cortado. */
  nomePodeEstarCortado: boolean
}

export function extrairContraparteTedRecebidaC6(titulo: string, descricao: string): ContraparteTedRecebidaC6 | null {
  if (titulo.trim().toLowerCase() !== 'recebimento de ted') return null
  const texto = descricao.trim()
  const m = PADRAO_TED_RECEBIDA_C6.exec(texto)
  if (!m) return null
  return { cpf: m[1]!, nomeNormalizado: normalizarIdentidade(m[2]!), nomePodeEstarCortado: texto.length >= LARGURA_DESCRICAO_C6 }
}

export interface ContraparteDoLancamento extends ContraparteObservadaPix {
  /** BB: o detalhe ocupa a largura inteira do campo — o nome pode estar cortado. Demais origens: `false`. */
  nomePodeEstarCortado: boolean
}

/**
 * A contraparte nomeada de um lançamento, pelos MESMOS moldes e na MESMA ordem que a classificação automática usa
 * (`determinarTipoEconomicoAutomatico`): BB (molde próprio) → PIX → TED recebida/enviada (só Santander). `null` quando o texto não segue
 * nenhum molde comprovado — nunca presume um nome. Usada para sugerir variações de identidade e para a composição da evidência.
 */
export function extrairContraparteDoLancamento(textoObservado: string, origemTipo: string): ContraparteDoLancamento | null {
  if (origemTipo === 'lancamento-banco-a') {
    const bancoA = extrairContraparteObservadaPixBancoA(textoObservado)
    if (bancoA) return { direcao: bancoA.direcao, nomeNormalizado: bancoA.nomeNormalizado, nomePodeEstarCortado: bancoA.nomePodeEstarCortado }
  }
  const generica =
    extrairContraparteObservadaPix(textoObservado) ??
    (origemTipo === 'lancamento-santander' ? (extrairContraparteObservadaTedRecebida(textoObservado) ?? extrairContraparteObservadaTedEnviada(textoObservado)) : null)
  return generica ? { ...generica, nomePodeEstarCortado: false } : null
}
