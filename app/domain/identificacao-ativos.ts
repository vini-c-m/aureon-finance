/**
 * Identificação automática de TITULAR e MÊS das planilhas "Ativos".
 *
 * O conteúdo da planilha não traz titular nem data-base (só vencimentos embutidos em nomes de títulos); o nome do arquivo traz os dois — "Ativos <Nome> dd-mm" — mas
 * NUNCA sozinho: o nome é apenas uma HIPÓTESE que só vira informação quando um documento de CONTEÚDO comprova os dois. A comprovação vem das posições XP, que trazem o
 * titular observado (nome completo) e a data-base completa (com ano) dentro do próprio documento:
 *
 *  - titular: o primeiro nome do arquivo (sem caixa nem acento) é o primeiro nome de UM ÚNICO titular observado no conteúdo XP — e o titular gravado é o NOME COMPLETO
 *    observado pelo XP (nunca o texto do nome do arquivo), o que também evita dois rótulos para a mesma pessoa;
 *  - mês e ano: esse mesmo titular tem posição XP com data-base cujo dia/mês é exatamente o do nome do arquivo, e todas essas datas têm o MESMO ano — o ano vem do
 *    conteúdo, nunca é presumido.
 *
 * Qualquer outra situação (nome fora do padrão, nenhum XP correspondente, dois titulares com o mesmo primeiro nome, mais de um ano possível) não decide nada: o documento
 * segue pedindo a pessoa. Decisão humana já registrada prevalece e nunca é sobrescrita (ver o orquestrador). Não vale para BTG: lá o nome do arquivo já se mostrou
 * discordante da conta documental.
 */
export interface NomeAtivosLido {
  /** Primeiro nome do arquivo, normalizado (minúsculo, sem acento). */
  primeiroNome: string
  dia: number
  mes: number
}

export function normalizarPrimeiroNome(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

const PADRAO_NOME_ATIVOS = /^ativos\s+([A-Za-zÀ-ÿ]{2,})\s+(\d{2})-(\d{2})(?:\D|$)/i

/** Lê "Ativos <Nome> dd-mm…" do nome do arquivo; `null` fora do padrão ou com dia/mês impossíveis. */
export function lerNomeAtivos(nomeArquivo: string | null | undefined): NomeAtivosLido | null {
  if (!nomeArquivo) return null
  const m = PADRAO_NOME_ATIVOS.exec(nomeArquivo.trim())
  if (!m) return null
  const dia = Number(m[2])
  const mes = Number(m[3])
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null
  return { primeiroNome: normalizarPrimeiroNome(m[1]!), dia, mes }
}

export interface EvidenciaXp {
  /** Titular exatamente como o documento XP o traz. */
  titularObservado: string
  /** Data-base da posição, ISO `yyyy-mm-dd`, como o documento a traz. */
  dataPosicao: string
}

export type DecisaoIdentificacaoAtivos =
  | { tipo: 'identificado'; titular: string; ano: number; mes: number }
  | { tipo: 'nome-nao-reconhecido' }
  | { tipo: 'sem-evidencia-xp'; motivo: 'titular' | 'data' }
  | { tipo: 'ambiguo'; motivo: 'titulares' | 'anos' }

export function decidirIdentificacaoAtivos(nome: NomeAtivosLido | null, evidencias: readonly EvidenciaXp[]): DecisaoIdentificacaoAtivos {
  if (nome === null) return { tipo: 'nome-nao-reconhecido' }
  const doNome = evidencias.filter((e) => normalizarPrimeiroNome(e.titularObservado.trim().split(/\s+/)[0] ?? '') === nome.primeiroNome)
  const titulares = [...new Set(doNome.map((e) => e.titularObservado.trim().replace(/\s+/g, ' ')))]
  if (titulares.length === 0) return { tipo: 'sem-evidencia-xp', motivo: 'titular' }
  if (titulares.length > 1) return { tipo: 'ambiguo', motivo: 'titulares' }
  const mesmoDiaMes = doNome.filter((e) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(e.dataPosicao)
    return m !== null && Number(m[2]) === nome.mes && Number(m[3]) === nome.dia
  })
  if (mesmoDiaMes.length === 0) return { tipo: 'sem-evidencia-xp', motivo: 'data' }
  const anos = [...new Set(mesmoDiaMes.map((e) => Number(e.dataPosicao.slice(0, 4))))]
  if (anos.length > 1) return { tipo: 'ambiguo', motivo: 'anos' }
  return { tipo: 'identificado', titular: titulares[0]!, ano: anos[0]!, mes: nome.mes }
}

/*
 * Sugestões: pré-preenchem a resposta e só valem depois do clique da pessoa. Nunca gravam nada.
 */

/** O primeiro nome do arquivo casa com um único titular já conhecido; caso contrário, nada. */
export function sugerirTitularAtivos(nome: NomeAtivosLido | null, titularesConhecidos: readonly string[]): string | null {
  if (nome === null) return null
  const casam = [...new Set(titularesConhecidos.map((t) => t.trim().replace(/\s+/g, ' ')))].filter((t) => normalizarPrimeiroNome(t.split(' ')[0] ?? '') === nome.primeiroNome)
  return casam.length === 1 ? casam[0]! : null
}

/** Mês do `dd-mm` do nome; ano das outras carteiras do mesmo primeiro nome (se for um só) ou, sem nenhuma, o da importação. */
export function sugerirMesAtivos(nome: NomeAtivosLido | null, anosConhecidos: readonly number[], importadoEm: string): { ano: number; mes: number } | null {
  if (nome === null) return null
  const anos = [...new Set(anosConhecidos)]
  if (anos.length > 1) return null
  if (anos.length === 1) return { ano: anos[0]!, mes: nome.mes }
  const ano = Number(importadoEm.slice(0, 4))
  if (!Number.isInteger(ano) || ano < 2000) return null
  const depois = `${String(nome.mes).padStart(2, '0')}-${String(nome.dia).padStart(2, '0')}` > importadoEm.slice(5, 10)
  return { ano: depois ? ano - 1 : ano, mes: nome.mes }
}

const MESES_NO_NOME = ['jan(?:eiro)?', 'fev(?:ereiro)?', 'mar(?:co)?', 'abr(?:il)?', 'mai(?:o)?', 'jun(?:ho)?', 'jul(?:ho)?', 'ago(?:sto)?', 'set(?:embro)?', 'out(?:ubro)?', 'nov(?:embro)?', 'dez(?:embro)?']

/** Mês por extenso (ou abreviado) seguido do ano no nome do arquivo, como "Fev-2026". Uma única ocorrência; nunca sugere titular. */
export function sugerirMesPorNome(nomeArquivo: string | null | undefined): { ano: number; mes: number } | null {
  if (!nomeArquivo) return null
  const texto = nomeArquivo.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  const achados = [...texto.matchAll(new RegExp(`(?<![a-z])(?:${MESES_NO_NOME.map((m) => `(${m})`).join('|')})[\\s._/-]+(20\\d{2})(?!\\d)`, 'g'))]
  if (achados.length !== 1) return null
  const grupos = achados[0]!
  const indice = grupos.slice(1, 13).findIndex((g) => g !== undefined)
  return indice < 0 ? null : { ano: Number(grupos[13]), mes: indice + 1 }
}
