import { createHash } from 'node:crypto'

/**
 * Identidade FINANCEIRA de um fato proposto, separada da identidade documental (hash dos bytes do arquivo).
 *
 * Problema (auditoria funcional pré-QA, P1): o mesmo conteúdo financeiro reapresentado em outro arquivo — uma reexportação do
 * banco quase nunca reproduz os mesmos bytes — gerava novos itens propostos e, com a promoção automática, novas entidades
 * definitivas. A identidade documental protegia só o arquivo idêntico.
 *
 * Regra: um fato proposto de um documento NOVO é "o mesmo fato" de um documento já conhecido só quando o CONJUNTO de fatos do
 * documento concorda com o do documento conhecido — nunca por um fato isolado, nunca pelo nome do arquivo:
 *
 * - `ledger` (lançamentos datados: extratos de conta): a comparação é DIA A DIA, por multiconjunto (`reconciliarLedger`).
 *   Reexportação idêntica, que estende ou que está contida no período entram aqui; um dia com fatos diferentes (outra conta,
 *   correção do banco) nunca é somado: o que não casa fica retido até a pessoa decidir.
 * - `snapshot` (posições, valores em trânsito, fatura): o documento só é o mesmo quando o multiconjunto inteiro é idêntico.
 *
 * Multiconjunto: lançamentos legitimamente idênticos dentro do mesmo documento continuam sendo fatos distintos (dois cafés iguais
 * no mesmo dia); a reapresentação casa um-para-um com os originais e nunca colapsa duplicatas legítimas.
 *
 * Não se aplica a formatos que já têm mecanismo próprio de vigência/decisão humana (extrato Santander, faturas C6/Itaú, Operações
 * Finalizadas, rendas BTG): ali "documento equivalente" é uma decisão do produto, não deste mecanismo.
 */
export type EstrategiaEquivalencia = { modo: 'ledger'; campoData: string } | { modo: 'snapshot' }

export const ESTRATEGIA_POR_TIPO_PROPOSTA: Readonly<Record<string, EstrategiaEquivalencia>> = {
  'lancamento-banco-a': { modo: 'ledger', campoData: 'data' },
  'lancamento-c6': { modo: 'ledger', campoData: 'dataPrincipal' },
  'lancamento-fatura-santander': { modo: 'snapshot' },
  'posicao-btg': { modo: 'snapshot' },
  'posicao-btg-fundos': { modo: 'snapshot' },
  'posicao-btg-renda-fixa': { modo: 'snapshot' },
  'receita-btg': { modo: 'snapshot' },
  'posicao-xp': { modo: 'snapshot' },
  'posicao-ativos': { modo: 'snapshot' }
}

/** Campos que identificam o ARQUIVO, nunca o fato — ficam fora da identidade financeira. */
const CAMPOS_DOCUMENTAIS = new Set(['documentoFisicoId'])

function estavel(valor: unknown): string {
  if (valor === null || typeof valor !== 'object') return JSON.stringify(valor === undefined ? null : valor)
  if (Array.isArray(valor)) return `[${valor.map(estavel).join(',')}]`
  const objeto = valor as Record<string, unknown>
  const chaves = Object.keys(objeto)
    .filter((k) => !CAMPOS_DOCUMENTAIS.has(k) && objeto[k] !== undefined)
    .sort()
  return `{${chaves.map((k) => `${JSON.stringify(k)}:${estavel(objeto[k])}`).join(',')}}`
}

/** Digest estável do fato (payload do item proposto sem os campos documentais). Mesmo fato → mesmo digest em qualquer arquivo. */
export function chaveDoFato(payload: unknown): string {
  // Normaliza como o banco normaliza (undefined some, Date vira texto) para que o payload recém-extraído e o já persistido coincidam.
  const normalizado = JSON.parse(JSON.stringify(payload)) as unknown
  return createHash('sha256').update(estavel(normalizado)).digest('hex').slice(0, 32)
}

const ISO_DATA = /^\d{4}-\d{2}-\d{2}$/

export function dataDoFato(payload: unknown, campoData: string): string | null {
  if (payload === null || typeof payload !== 'object') return null
  const valor = (payload as Record<string, unknown>)[campoData]
  return typeof valor === 'string' && ISO_DATA.test(valor) ? valor : null
}

export interface FatoDeDocumento {
  chave: string
  data: string | null
  /** Registro extraído ORIGINAL que representa este fato (nunca uma cadeia de equivalências). */
  registroId: number
}

export interface DocumentoConhecido {
  /** Identidade do processamento conhecido (já exclui o documento que está sendo persistido). */
  processamentoId: number
  fatos: readonly FatoDeDocumento[]
}

export interface FatoNovo {
  indice: number
  chave: string
  data: string | null
}

function multiconjunto(chaves: readonly string[]): Map<string, number> {
  const mapa = new Map<string, number>()
  for (const c of chaves) mapa.set(c, (mapa.get(c) ?? 0) + 1)
  return mapa
}

function iguais(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false
  for (const [k, v] of a) if (b.get(k) !== v) return false
  return true
}

function pareamento(novos: readonly FatoNovo[], conhecidos: readonly FatoDeDocumento[], resultado: Map<number, number>): void {
  const reserva = new Map<string, number[]>()
  for (const f of conhecidos) reserva.set(f.chave, [...(reserva.get(f.chave) ?? []), f.registroId])
  for (const novo of novos) {
    if (resultado.has(novo.indice)) continue
    const alvo = reserva.get(novo.chave)?.shift()
    if (alvo !== undefined) resultado.set(novo.indice, alvo)
  }
}

/**
 * Casa os fatos novos com fatos de documentos já conhecidos. Devolve índice do fato novo → registro original equivalente.
 * Fato sem casamento comprovado fica de fora (continua um fato novo). Determinístico: os documentos conhecidos chegam em ordem de
 * criação e o primeiro que concorda vence.
 */
export function casarFatos(estrategia: EstrategiaEquivalencia, novos: readonly FatoNovo[], documentos: readonly DocumentoConhecido[]): Map<number, number> {
  const resultado = new Map<number, number>()
  if (novos.length === 0) return resultado

  if (estrategia.modo === 'snapshot') {
    const alvo = multiconjunto(novos.map((f) => f.chave))
    for (const doc of documentos) {
      if (doc.fatos.length !== novos.length) continue
      if (!iguais(alvo, multiconjunto(doc.fatos.map((f) => f.chave)))) continue
      pareamento(novos, doc.fatos, resultado)
      return resultado
    }
    return resultado
  }

  return reconciliarLedger(novos, documentos).casados
}

/** `dia-divergente`: há dia compatível, mas algum dia da sobreposição não concorda. `sem-dia-compativel`: nenhum dia concorda (pode ser outra conta). */
export type MotivoRetencaoExtrato = 'dia-divergente' | 'sem-dia-compativel'

export interface ReconciliacaoLedger {
  /** Índice do fato novo → registro original equivalente. */
  casados: Map<number, number>
  /** Fatos novos que NÃO entram nos totais até a pessoa decidir. */
  retidos: Map<number, MotivoRetencaoExtrato>
  /** Dias da sobreposição que os documentos não concordam (inclui dia em que só falta linha antiga: nada é retido, mas a divergência fica visível). */
  diasDivergentes: string[]
  motivo: MotivoRetencaoExtrato | null
}

/** Documentos ligados por um mesmo registro original descrevem o mesmo razão: juntos dão a visão completa de cada dia, sem contar duas vezes o mesmo registro. */
function agruparRazoes(documentos: readonly DocumentoConhecido[]): FatoDeDocumento[][] {
  const grupos: Array<Map<number, FatoDeDocumento>> = []
  for (const doc of documentos) {
    if (doc.fatos.length === 0 || doc.fatos.some((f) => f.data === null)) continue
    const ligados = grupos.filter((g) => doc.fatos.some((f) => g.has(f.registroId)))
    const destino = ligados[0] ?? new Map<number, FatoDeDocumento>()
    if (ligados.length === 0) grupos.push(destino)
    for (const outro of ligados.slice(1)) {
      for (const [id, f] of outro) destino.set(id, f)
      grupos.splice(grupos.indexOf(outro), 1)
    }
    for (const f of doc.fatos) if (!destino.has(f.registroId)) destino.set(f.registroId, f)
  }
  return grupos.map((g) => [...g.values()])
}

function contidoEm(menor: Map<string, number>, maior: Map<string, number>): boolean {
  for (const [k, v] of menor) if ((maior.get(k) ?? 0) < v) return false
  return true
}

function porDia<T extends { data: string | null }>(fatos: readonly T[]): Map<string, T[]> {
  const mapa = new Map<string, T[]>()
  for (const f of fatos) mapa.set(f.data as string, [...(mapa.get(f.data as string) ?? []), f])
  return mapa
}

type SituacaoDia = 'identico' | 'parcial-conhecido' | 'parcial-novo' | 'divergente'

/**
 * Reconciliação DIA A DIA de um extrato com os razões já conhecidos. Um dia diferente não faz mais o documento inteiro ser somado
 * - dia idêntico (multiconjunto): equivalente, um-para-um (lançamentos iguais legítimos nunca colapsam);
 * - último dia do razão conhecido contido no novo (extrato baixado no meio do dia): entra só a diferença;
 * - último dia do novo contido no conhecido (o novo é que foi baixado no meio do dia): nada entra;
 * - qualquer outro dia diferente: o que não casa fica RETIDO até a pessoa decidir;
 * - nenhum dia idêntico em nenhum razão sobreposto: nada prova que é a mesma conta, o documento inteiro fica retido.
 * Dias fora da sobreposição só entram quando existe ao menos um dia compatível. O identificador do banco nunca é usado sozinho.
 */
export function reconciliarLedger(novos: readonly FatoNovo[], documentos: readonly DocumentoConhecido[]): ReconciliacaoLedger {
  const resultado: ReconciliacaoLedger = { casados: new Map(), retidos: new Map(), diasDivergentes: [], motivo: null }
  // Sem data confiável em todos os fatos novos não há janela comprovada.
  if (novos.length === 0 || novos.some((f) => f.data === null)) return resultado
  const novosPorDia = porDia(novos)
  const datasNovas = [...novosPorDia.keys()].sort()
  const minN = datasNovas[0]!
  const maxN = datasNovas[datasNovas.length - 1]!

  const avaliacoes = agruparRazoes(documentos).flatMap((fatos) => {
    const conhecidosPorDia = porDia(fatos)
    const datas = [...conhecidosPorDia.keys()].sort()
    const maxC = datas[datas.length - 1]!
    const lo = minN > datas[0]! ? minN : datas[0]!
    const hi = maxN < maxC ? maxN : maxC
    if (lo > hi) return []
    const dias = [...new Set([...datasNovas, ...datas])].filter((d) => d >= lo && d <= hi).sort()
    const situacoes = new Map<string, SituacaoDia>()
    for (const d of dias) {
      const n = multiconjunto((novosPorDia.get(d) ?? []).map((f) => f.chave))
      const k = multiconjunto((conhecidosPorDia.get(d) ?? []).map((f) => f.chave))
      if (n.size > 0 && iguais(n, k)) situacoes.set(d, 'identico')
      else if (d === maxC && k.size > 0 && contidoEm(k, n)) situacoes.set(d, 'parcial-conhecido')
      else if (d === maxN && n.size > 0 && contidoEm(n, k)) situacoes.set(d, 'parcial-novo')
      else situacoes.set(d, 'divergente')
    }
    // Extratos contínuos que só compartilham o dia da emenda: o conhecido tem dias antes, o novo tem dias depois e todo o dia conhecido está no novo. É continuação, não outra conta.
    const continuacao = dias.length === 1 && dias[0] === maxC && dias[0] === minN && datas.length > 1 && datasNovas.length > 1 && situacoes.get(dias[0]!) === 'parcial-conhecido'
    return [{ conhecidosPorDia, dias, situacoes, compativel: continuacao || [...situacoes.values()].includes('identico') }]
  })
  if (avaliacoes.length === 0) return resultado

  const divergentes = new Set<string>()
  if (!avaliacoes.some((a) => a.compativel)) {
    for (const f of novos) resultado.retidos.set(f.indice, 'sem-dia-compativel')
    for (const a of avaliacoes) for (const d of a.dias) divergentes.add(d)
    resultado.diasDivergentes = [...divergentes].sort()
    resultado.motivo = 'sem-dia-compativel'
    return resultado
  }

  // Pareamento primeiro, em todos os razões compatíveis: um registro original nunca representa dois fatos novos.
  const usados = new Set<number>()
  for (const a of avaliacoes.filter((x) => x.compativel)) {
    for (const d of a.dias) {
      const reserva = new Map<string, number[]>()
      for (const f of a.conhecidosPorDia.get(d) ?? []) if (!usados.has(f.registroId)) reserva.set(f.chave, [...(reserva.get(f.chave) ?? []), f.registroId])
      for (const novo of novosPorDia.get(d) ?? []) {
        if (resultado.casados.has(novo.indice)) continue
        const alvo = reserva.get(novo.chave)?.shift()
        if (alvo === undefined) continue
        resultado.casados.set(novo.indice, alvo)
        usados.add(alvo)
      }
    }
  }
  // Só depois decide o que fica retido: em dia divergente, o que sobrou não entra; dia parcial do razão conhecido deixa a diferença entrar.
  for (const a of avaliacoes) {
    for (const d of a.dias) {
      if (a.compativel && a.situacoes.get(d) !== 'divergente') continue
      const doDia = novosPorDia.get(d) ?? []
      const sobra = doDia.filter((f) => !resultado.casados.has(f.indice))
      if (doDia.length > 0 && sobra.length === 0) continue
      divergentes.add(d)
      for (const f of sobra) resultado.retidos.set(f.indice, 'dia-divergente')
    }
  }
  if (divergentes.size > 0) {
    resultado.diasDivergentes = [...divergentes].sort()
    resultado.motivo = 'dia-divergente'
  }
  return resultado
}
