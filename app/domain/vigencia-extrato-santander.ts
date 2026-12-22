/**
 * Regra PURA de vigência entre dois extratos Santander da MESMA conta e do MESMO mês (banner). Sem
 * banco, sem IPC, sem relógio. Não usa emissão (o PDF não a declara), nome de arquivo, rodapé nem o
 * texto `PERIODO:` — só o conteúdo comprovado: a tabela "Saldos por Período" (dias) e o resumo por
 * dia dos lançamentos (quantidade, líquido e o digest do multiconjunto de itens).
 *
 * Contrato
 * - `equivalente`: mesma cobertura e mesmo conteúdo em todos os dias (reemissão com bytes diferentes).
 * - `estende`: o candidato cobre MAIS dias (até um dia da tabela posterior) e o trecho comum é igual
 *   dia a dia → o candidato passa a vigente e o existente fica `substituido` (histórico preservado).
 * - `contido`: o candidato cobre MENOS dias e o trecho comum é igual → o vigente existente permanece e o
 *   candidato fica no histórico.
 * - `conflito`: qualquer divergência que as evidências do PDF não resolvem. Nada é escolhido em silêncio.
 * - `nao-avaliavel`: falta o resumo por dia (escopo gravado antes dele existir).
 *
 * Créditos repetidos legítimos: o resumo é um MULTICONJUNTO — dois itens iguais no mesmo dia contam
 * duas vezes; um documento com um e outro com dois DIVERGEM (conflito), nunca são "deduplicados".
 * Diferente do contrato BTG: aqui não há período declarado nem data de emissão, então nenhuma emissão
 * "mais recente" substitui outra.
 */

export interface ResumoDiaVigencia {
  data: string
  quantidade: number
  liquidoCentavos: number
  digest: string
}

export interface DocumentoParaVigencia {
  documentoFisicoId: string
  /** Dias (ISO) da tabela de saldos, em ordem crescente. Vazio = sem tabela (cobertura indeterminada). */
  diasTabelaSaldos: readonly string[]
  resumoDias: readonly ResumoDiaVigencia[]
  /** `false` para escopos gravados antes do resumo por dia existir. */
  resumoDisponivel: boolean
}

export type MotivoConflitoVigencia =
  | 'cobertura-indeterminada'
  | 'movimento-alem-da-tabela'
  | 'dia-divergente'
  | 'tabela-divergente'

/** Só datas e indicadores — nunca valores nem texto do documento. */
export interface EvidenciaDiaVigencia {
  data: string
  quantidadeIgual: boolean
  liquidoIgual: boolean
  conteudoIgual: boolean
}

export type DecisaoVigenciaSantander =
  | { decisao: 'equivalente' }
  | { decisao: 'estende' }
  | { decisao: 'contido' }
  | { decisao: 'conflito'; motivo: MotivoConflitoVigencia; evidencia: EvidenciaDiaVigencia[] }
  | { decisao: 'nao-avaliavel'; motivo: 'resumo-indisponivel' }

function ultimoDia(dias: readonly string[]): string | null {
  return dias.length === 0 ? null : dias.reduce((a, b) => (a > b ? a : b))
}

function mapa(resumo: readonly ResumoDiaVigencia[]): Map<string, ResumoDiaVigencia> {
  return new Map(resumo.map((d) => [d.data, d]))
}

const VAZIO = { quantidade: 0, liquidoCentavos: 0, digest: '' }

function compararDias(existente: readonly ResumoDiaVigencia[], candidato: readonly ResumoDiaVigencia[], limite: string | null): EvidenciaDiaVigencia[] {
  const a = mapa(existente)
  const b = mapa(candidato)
  const datas = [...new Set([...a.keys(), ...b.keys()])].filter((d) => limite === null || d <= limite).sort()
  const divergentes: EvidenciaDiaVigencia[] = []
  for (const data of datas) {
    const x = a.get(data) ?? { data, ...VAZIO }
    const y = b.get(data) ?? { data, ...VAZIO }
    const conteudoIgual = x.digest === y.digest && x.quantidade === y.quantidade && x.liquidoCentavos === y.liquidoCentavos
    if (!conteudoIgual) {
      divergentes.push({ data, quantidadeIgual: x.quantidade === y.quantidade, liquidoIgual: x.liquidoCentavos === y.liquidoCentavos, conteudoIgual })
    }
  }
  return divergentes
}

function tabelaAte(dias: readonly string[], limite: string): string[] {
  return dias.filter((d) => d <= limite)
}

export function decidirVigenciaSantander(existente: DocumentoParaVigencia, candidato: DocumentoParaVigencia): DecisaoVigenciaSantander {
  if (!existente.resumoDisponivel || !candidato.resumoDisponivel) return { decisao: 'nao-avaliavel', motivo: 'resumo-indisponivel' }

  const ultimoExistente = ultimoDia(existente.diasTabelaSaldos)
  const ultimoCandidato = ultimoDia(candidato.diasTabelaSaldos)

  // Sem tabela em um dos lados a cobertura é indeterminada: só o conteúdo TOTALMENTE igual é equivalente.
  if (ultimoExistente === null || ultimoCandidato === null) {
    const divergentes = compararDias(existente.resumoDias, candidato.resumoDias, null)
    if (ultimoExistente === null && ultimoCandidato === null && divergentes.length === 0) return { decisao: 'equivalente' }
    return { decisao: 'conflito', motivo: 'cobertura-indeterminada', evidencia: divergentes }
  }

  // Movimento além do último dia da própria tabela contradiz a cobertura inferida do documento.
  const alemDaTabela = (d: DocumentoParaVigencia, ultimo: string) => d.resumoDias.some((r) => r.data > ultimo)
  if (alemDaTabela(existente, ultimoExistente) || alemDaTabela(candidato, ultimoCandidato)) {
    return { decisao: 'conflito', motivo: 'movimento-alem-da-tabela', evidencia: [] }
  }

  const limite = ultimoExistente < ultimoCandidato ? ultimoExistente : ultimoCandidato
  const divergentes = compararDias(existente.resumoDias, candidato.resumoDias, limite)
  if (divergentes.length > 0) return { decisao: 'conflito', motivo: 'dia-divergente', evidencia: divergentes }

  const a = tabelaAte(existente.diasTabelaSaldos, limite)
  const b = tabelaAte(candidato.diasTabelaSaldos, limite)
  if (a.length !== b.length || a.some((d, i) => d !== b[i])) return { decisao: 'conflito', motivo: 'tabela-divergente', evidencia: [] }

  if (ultimoExistente === ultimoCandidato) return { decisao: 'equivalente' }
  return ultimoCandidato > ultimoExistente ? { decisao: 'estende' } : { decisao: 'contido' }
}

// ---------------------------------------------------------------------------------------------
// Decisão de GRUPO (conta + mês). Ordem de chegada não decide.
// ---------------------------------------------------------------------------------------------

export type EstadoGrupoVigencia = 'vigente' | 'equivalente' | 'contido' | 'conflito' | 'substituido'

export interface DecisaoDocumentoNoGrupo {
  estado: EstadoGrupoVigencia
  motivo: string
  /** Documento de referência (vigente, para equivalente/contido; parceiro principal, para conflito). */
  relacionadoId: string | null
  /** Só conflito: todos os documentos com os quais este diverge (ordem crescente de id). */
  parceirosEmConflito: string[]
  /** Só conflito: evidência do par com o parceiro principal (datas e indicadores, nunca conteúdo). */
  evidencia: { motivo: MotivoConflitoVigencia; dias: EvidenciaDiaVigencia[] } | null
}

/**
 * Decide o estado de TODOS os documentos avaliáveis de uma conta+mês como função do CONJUNTO (não da
 * sequência em que chegaram). Por construção:
 * - Qualquer par em conflito coloca AMBOS em `conflito` e o grupo fica SEM vigente: como as evidências do
 *   PDF não dizem quem está certo, escolher "o que chegou primeiro" tornaria o resultado dependente da
 *   ordem (A,B,C ≠ C,A,B). Documentos sem conflito, mas contidos em um grupo com conflito, ficam `contido`.
 * - Sem conflito, os documentos formam uma cadeia (janelas aninhadas, trechos comuns iguais): o vigente é
 *   o de MAIOR cobertura; os demais de cobertura maior-igual ficam `equivalente`, os menores `contido`.
 * - Entre equivalentes (mesmo conteúdo) a escolha PRESERVA AS DECISÕES DO USUÁRIO: vigente é o que tem MAIS
 *   decisões manuais ligadas às suas transações (`decisoesPorDocumento`); empate: o atual, se for um deles
 *   (estabilidade), senão o de menor id. Dado o mesmo conjunto E as mesmas decisões, o resultado é o mesmo em
 *   qualquer ordem. Decisões que ficarem em documento NÃO vigente (o outro equivalente, ou um documento de
 *   menor cobertura) não somem: são contadas e barram a ativação do filtro (ver o repositório).
 * Recebe só documentos com resumo disponível.
 */
export function decidirGrupoVigenciaSantander(
  documentos: readonly DocumentoParaVigencia[],
  vigenteAtualId: string | null,
  /** Decisões manuais do usuário ligadas às transações de cada documento (ausente = 0). */
  decisoesPorDocumento: ReadonlyMap<string, number> = new Map()
): Map<string, DecisaoDocumentoNoGrupo> {
  const docs = [...documentos].sort((a, b) => a.documentoFisicoId.localeCompare(b.documentoFisicoId))
  const resultado = new Map<string, DecisaoDocumentoNoGrupo>()
  if (docs.length === 0) return resultado
  if (docs.length === 1) {
    resultado.set(docs[0]!.documentoFisicoId, { estado: 'vigente', motivo: 'primeiro-da-conta-no-mes', relacionadoId: null, parceirosEmConflito: [], evidencia: null })
    return resultado
  }

  const parceiros = new Map<string, { id: string; motivo: MotivoConflitoVigencia; dias: EvidenciaDiaVigencia[] }[]>()
  for (let i = 0; i < docs.length; i++) {
    for (let j = i + 1; j < docs.length; j++) {
      const r = decidirVigenciaSantander(docs[i]!, docs[j]!)
      if (r.decisao !== 'conflito') continue
      const a = docs[i]!.documentoFisicoId
      const b = docs[j]!.documentoFisicoId
      parceiros.set(a, [...(parceiros.get(a) ?? []), { id: b, motivo: r.motivo, dias: r.evidencia }])
      parceiros.set(b, [...(parceiros.get(b) ?? []), { id: a, motivo: r.motivo, dias: r.evidencia }])
    }
  }

  if (parceiros.size > 0) {
    for (const d of docs) {
      const lista = (parceiros.get(d.documentoFisicoId) ?? []).sort((x, y) => x.id.localeCompare(y.id))
      if (lista.length === 0) {
        resultado.set(d.documentoFisicoId, { estado: 'contido', motivo: 'contido-em-grupo-com-conflito', relacionadoId: null, parceirosEmConflito: [], evidencia: null })
      } else {
        const principal = lista[0]!
        resultado.set(d.documentoFisicoId, {
          estado: 'conflito',
          motivo: principal.motivo,
          relacionadoId: principal.id,
          parceirosEmConflito: lista.map((p) => p.id),
          evidencia: { motivo: principal.motivo, dias: principal.dias }
        })
      }
    }
    return resultado
  }

  // Sem conflito: cadeia aninhada. Sem tabela em todos (equivalentes entre si): todos na mesma classe.
  const ultimo = (d: DocumentoParaVigencia) => ultimoDia(d.diasTabelaSaldos) ?? ''
  const maior = docs.reduce((m, d) => (ultimo(d) > m ? ultimo(d) : m), '')
  const classeMaxima = docs.filter((d) => ultimo(d) === maior)
  const decisoes = (d: DocumentoParaVigencia) => decisoesPorDocumento.get(d.documentoFisicoId) ?? 0
  const maisDecisoes = classeMaxima.reduce((m, d) => Math.max(m, decisoes(d)), 0)
  const candidatos = classeMaxima.filter((d) => decisoes(d) === maisDecisoes)
  const rep = candidatos.find((d) => d.documentoFisicoId === vigenteAtualId) ?? candidatos[0]!
  for (const d of docs) {
    if (d.documentoFisicoId === rep.documentoFisicoId) {
      resultado.set(d.documentoFisicoId, { estado: 'vigente', motivo: 'vigente-do-grupo', relacionadoId: null, parceirosEmConflito: [], evidencia: null })
    } else if (ultimo(d) === maior) {
      resultado.set(d.documentoFisicoId, { estado: 'equivalente', motivo: 'conteudo-igual-ao-vigente', relacionadoId: rep.documentoFisicoId, parceirosEmConflito: [], evidencia: null })
    } else {
      resultado.set(d.documentoFisicoId, { estado: 'contido', motivo: 'trecho-comum-igual-ao-vigente', relacionadoId: rep.documentoFisicoId, parceirosEmConflito: [], evidencia: null })
    }
  }
  return resultado
}

// ---------------------------------------------------------------------------------------------
// Resolução HUMANA de um grupo (escolha explícita de um extrato)
// ---------------------------------------------------------------------------------------------

export type MotivoEscolhaRecusada = 'documento-fora-do-grupo' | 'grupo-sem-escolha' | 'menor-cobertura'

/**
 * A escolha explícita vale para QUALQUER extrato quando o grupo está em conflito (o usuário decide qual está
 * certo). Sem conflito, só vale para a classe de MAIOR cobertura (vigente ou equivalente a ele): escolher um
 * extrato de menor cobertura tiraria dias dos totais. Grupo de um documento não tem o que escolher.
 */
export function avaliarElegibilidadeEscolhaSantander(
  documentos: readonly DocumentoParaVigencia[],
  documentoEscolhidoId: string,
  decisoesPorDocumento: ReadonlyMap<string, number> = new Map()
): { elegivel: true } | { elegivel: false; motivo: MotivoEscolhaRecusada } {
  if (!documentos.some((d) => d.documentoFisicoId === documentoEscolhidoId)) return { elegivel: false, motivo: 'documento-fora-do-grupo' }
  if (documentos.length < 2) return { elegivel: false, motivo: 'grupo-sem-escolha' }
  const porRegra = decidirGrupoVigenciaSantander(documentos, null, decisoesPorDocumento)
  if ([...porRegra.values()].some((d) => d.estado === 'conflito')) return { elegivel: true }
  const estado = porRegra.get(documentoEscolhidoId)?.estado
  return estado === 'vigente' || estado === 'equivalente' ? { elegivel: true } : { elegivel: false, motivo: 'menor-cobertura' }
}

/**
 * Aplica a escolha explícita: o escolhido é o único vigente; TODOS os demais do conjunto ficam `substituido`
 * por decisão humana (nada é apagado). Não compara conteúdo, não copia nem associa classificações. A validade
 * da escolha (conjunto exato, estado esperado) é verificada por quem persiste, na mesma transação.
 */
export function decidirGrupoComEscolhaSantander(documentos: readonly DocumentoParaVigencia[], documentoEscolhidoId: string): Map<string, DecisaoDocumentoNoGrupo> {
  const resultado = new Map<string, DecisaoDocumentoNoGrupo>()
  for (const d of [...documentos].sort((a, b) => a.documentoFisicoId.localeCompare(b.documentoFisicoId))) {
    resultado.set(
      d.documentoFisicoId,
      d.documentoFisicoId === documentoEscolhidoId
        ? { estado: 'vigente', motivo: 'decisao-humana', relacionadoId: null, parceirosEmConflito: [], evidencia: null }
        : { estado: 'substituido', motivo: 'decisao-humana', relacionadoId: documentoEscolhidoId, parceirosEmConflito: [], evidencia: null }
    )
  }
  return resultado
}
