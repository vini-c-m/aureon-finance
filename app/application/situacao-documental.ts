import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarFaturasForaDosTotais } from '../persistence/repositorio-documentos.js'
import { obterCompetenciasDosDocumentos } from '../persistence/repositorio-competencia-documento.js'
import { listarPendenciasFaturaC6 } from '../persistence/repositorio-decisao-fatura-c6.js'
import { listarSobreposicoesAbertas } from '../persistence/repositorio-sobreposicao-extrato.js'
import { obterAtivosSemTitular } from './identificacao-automatica-ativos.js'
import { listarLinhasParaConciliacaoCartao } from '../persistence/repositorio-consulta.js'
import { contarDocumentosRecusadosAbertos } from './documento-recusado.js'
import { obterPendenciasFaturasItau } from './faturas-itau-pendencias.js'
import { listarGruposVersoes } from './versoes-documento.js'
import { resolverOpcoesLeitura, type RegimeLeitura } from './regime-leitura-santander.js'
import type { OmissaoDocumentalIpc, PeriodoIpc, SituacaoDocumentalIpc } from './ipc-contract.js'
import { lerDireto, type CompartilharLeitura } from './leitura-compartilhada.js'

/**
 * O que se sabe que está FORA dos totais: uma leitura só, usada para dizer se um mês está completo.
 * - Com mês conhecido, a omissão afeta só aquele mês.
 * - Sem mês conhecido (documento não lido, fatura sem vencimento), vira alerta geral e não rebaixa o histórico.
 * - Pagamento de cartão identificado sem fatura NÃO é omissão: o valor aparece em "Cartão sem detalhe".
 * Só leitura: não altera nenhum total.
 */
interface Omissao extends OmissaoDocumentalIpc {
  meses: PeriodoIpc[] | null
}

const mesDeIso = (iso: string | null | undefined): PeriodoIpc | null => {
  const m = /^(\d{4})-(\d{2})/.exec(iso ?? '')
  return m ? { ano: Number(m[1]), mes: Number(m[2]) } : null
}
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`

function mesesEntre(inicio: string, fim: string): PeriodoIpc[] {
  const a = mesDeIso(inicio)
  const b = mesDeIso(fim)
  if (!a || !b) return []
  const saida: PeriodoIpc[] = []
  for (let i = a.ano * 12 + a.mes - 1; i <= b.ano * 12 + b.mes - 1; i++) saida.push({ ano: Math.floor(i / 12), mes: (i % 12) + 1 })
  return saida
}

function agruparPorMes(motivo: OmissaoDocumentalIpc['motivo'], ids: readonly string[], competencias: Map<string, { periodo: PeriodoIpc }>, rotulo: (n: number) => string): Omissao[] {
  const grupos = new Map<string, { meses: PeriodoIpc[] | null; n: number }>()
  for (const id of ids) {
    const p = competencias.get(id)?.periodo ?? null
    const chave = p ? `${p.ano}-${p.mes}` : 'sem-mes'
    const g = grupos.get(chave) ?? { meses: p ? [p] : null, n: 0 }
    g.n += 1
    grupos.set(chave, g)
  }
  return [...grupos.values()].map((g) => ({ motivo, rotulo: rotulo(g.n), meses: g.meses }))
}

async function listarOmissoes(db: Kysely<Database>): Promise<Omissao[]> {
  const omissoes: Omissao[] = []
  const retidas = [...(await listarFaturasForaDosTotais(db)).keys()]
  const c6 = await listarPendenciasFaturaC6(db)
  const competencias = await obterCompetenciasDosDocumentos(db, retidas)
  omissoes.push(...agruparPorMes('fatura-retida', retidas, competencias, (n) => plural(n, 'fatura retida fora dos totais', 'faturas retidas fora dos totais')))

  // C6 pendente: o mês vem do vencimento da aba quando o escopo o provou; sem ele, alerta geral.
  if (c6.length > 0) {
    const escopos = await db.selectFrom('fatura_escopo').select(['documento_fisico_id as id', 'periodo_referencia as ref']).where('documento_fisico_id', 'in', c6).execute()
    const porId = new Map<string, { periodo: PeriodoIpc }>()
    for (const e of escopos) {
      const p = mesDeIso(e.ref)
      if (p) porId.set(e.id, { periodo: p })
    }
    omissoes.push(...agruparPorMes('fatura-c6-pendente', c6, porId, (n) => plural(n, 'fatura C6 aguardando decisão', 'faturas C6 aguardando decisão')))
  }

  const ocr = await db.selectFrom('ocr_documento').select(['documento_fisico_id as id', 'vencimento']).where('estado', 'in', ['aguardando-revisao', 'parcialmente-revisado', 'revisado', 'promovido-parcialmente']).execute()
  if (ocr.length > 0) {
    const porId = new Map<string, { periodo: PeriodoIpc }>()
    for (const d of ocr) {
      const p = mesDeIso(d.vencimento)
      if (p) porId.set(d.id, { periodo: p })
    }
    omissoes.push(...agruparPorMes('fatura-ocr', ocr.map((d) => d.id), porId, (n) => plural(n, 'fatura por imagem em revisão', 'faturas por imagem em revisão')))
  }

  const itau = await obterPendenciasFaturasItau(db, false, false)
  if (itau.estado === 'erro') throw new Error('leitura-itau')
  const itauFora = itau.semResolucao.filter((d) => !d.mesInformado)
  if (itauFora.length > 0) omissoes.push({ motivo: 'fatura-itau-sem-mes', rotulo: plural(itauFora.length, 'fatura Itaú sem mês comprovado', 'faturas Itaú sem mês comprovado'), meses: null })

  const recusados = await contarDocumentosRecusadosAbertos(db)
  if (recusados > 0) omissoes.push({ motivo: 'documento-recusado', rotulo: plural(recusados, 'documento recusado aguarda atenção', 'documentos recusados aguardam atenção'), meses: null })

  for (const s of await listarSobreposicoesAbertas(db)) {
    const meses = s.motivo === 'dia-divergente' ? s.diasDivergentes.map(mesDeIso).filter((p): p is PeriodoIpc => p !== null) : mesesEntre(s.dataInicio, s.dataFim)
    omissoes.push({ motivo: 'extrato-sobreposto', rotulo: 'extrato com linhas fora dos totais', meses })
  }

  for (const g of await listarGruposVersoes(db)) {
    if (g.escolhido === null) omissoes.push({ motivo: 'versoes-repetidas', rotulo: 'documento com versões repetidas aguardando escolha', meses: g.meses.length > 0 ? g.meses : null })
  }

  const carteiras = await obterAtivosSemTitular(db)
  if (carteiras.estado === 'erro') throw new Error('leitura-carteiras')
  const porCarteira = new Map(carteiras.documentos.map((d) => [d.documentoFisicoId, { periodo: d.mes }]))
  omissoes.push(...agruparPorMes('carteira-sem-titular', [...porCarteira.keys()], porCarteira, (n) => plural(n, 'carteira sem titular', 'carteiras sem titular')))
  return omissoes
}

export async function obterSituacaoDocumental(db: Kysely<Database>, periodo: PeriodoIpc, regime: RegimeLeitura = {}, compartilhar: CompartilharLeitura = lerDireto): Promise<SituacaoDocumentalIpc> {
  const omissoes = await compartilhar('omissoes-documentais', regime, async () => {
    // garante a mesma leitura de vigência das demais consultas do mês; falha aqui vira "não verificado", nunca "completo"
    await listarLinhasParaConciliacaoCartao(db, await resolverOpcoesLeitura(db, regime))
    return listarOmissoes(db)
  })
  const limpar = ({ motivo, rotulo }: Omissao): OmissaoDocumentalIpc => ({ motivo, rotulo })
  return {
    doMes: omissoes.filter((o) => o.meses?.some((m) => m.ano === periodo.ano && m.mes === periodo.mes)).map(limpar),
    semMes: omissoes.filter((o) => o.meses === null).map(limpar)
  }
}
