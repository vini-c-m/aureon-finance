import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { lerPropriedadesDeAlertas, ehTextoBoleto } from '../domain/decisoes-aprovadas.js'
import { emissorNomeadoNoLancamento, provarPagamentosDeFatura } from '../domain/evidencia-pagamento-fatura.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import { listarLinhasParaConciliacaoCartao, type LinhaConciliacaoCartao } from '../persistence/repositorio-consulta.js'
import { carregarEvidenciasDoEmissor, normalizarTextoObservado } from './prova-pagamento-fatura.js'
import { resolverOpcoesLeitura, type RegimeLeitura } from './regime-leitura-santander.js'
import type { BoletoNaturezaIpc, NaturezaBoletoIpc, NaturezasPagamentoIpc } from './ipc-contract.js'

/**
 * Boleto com natureza a esclarecer. Uma regra de TEXTO sem valor exato declara `PagamentoFatura`, mas o nome do banco no boleto não prova que foi a fatura de um
 * cartão. Sem prova do próprio emissor, o boleto fica "a esclarecer":
 * - é um estado DERIVADO, recalculado a cada leitura, então não depende da ordem de importação e some sozinho se a fatura que o comprova chegar;
 * - a classificação gravada não muda, logo os totais não mudam antes da resposta;
 * - a resposta é da pessoa e fica numa decisão própria, reversível. Um crédito de mesmo valor no mesmo dia é só informação, nunca neutralização automática.
 */
const ORIGENS_EXTRATO = new Set(['lancamento-c6', 'lancamento-santander', 'lancamento-banco-a'])
const INSTITUICAO: Record<string, string> = { 'lancamento-c6': 'C6', 'lancamento-santander': 'Santander', 'lancamento-banco-a': 'Banco' }
const dataIso = (bruta: string): string => {
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(bruta)
  if (iso) return iso[1]!
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(bruta.trim())
  return br ? `${br[3]}-${br[2]}-${br[1]}` : ''
}

interface Boleto {
  linha: LinhaConciliacaoCartao
  data: string
  centavos: number
  creditoEspelhoId: number | null
}

function creditoEspelho(l: LinhaConciliacaoCartao, data: string, linhas: readonly LinhaConciliacaoCartao[]): number | null {
  const mesmoDia = linhas.filter((x) => x.origemTipo === l.origemTipo && x.documentoFisicoId === l.documentoFisicoId && dataIso(x.dataBruta) === data)
  const creditos = mesmoDia.filter((x) => x.centavos === -l.centavos)
  const debitos = mesmoDia.filter((x) => x.centavos === l.centavos)
  // Só par ÚNICO: com mais de um crédito ou débito do mesmo valor no dia, não há como dizer qual corresponde a qual.
  return creditos.length === 1 && debitos.length === 1 ? creditos[0]!.id : null
}

/** Boletos cuja natureza depende de regra de texto, sem valor exato e sem prova do emissor. */
async function boletosSemEvidencia(db: Kysely<Database>, linhas: readonly LinhaConciliacaoCartao[]): Promise<Boleto[]> {
  const porRegra = await db
    .selectFrom('classificacao_financeira as cf')
    .innerJoin('base_regra as r', 'r.id', 'cf.regra_base_id')
    .select(['cf.entidade_definitiva_id as id', 'r.alertas_json as alertas'])
    .where('cf.tipo_economico', '=', 'PagamentoFatura')
    .where('cf.origem', '=', 'regra')
    .execute()
  const candidatos = new Set(
    porRegra
      .filter((r) => {
        const p = lerPropriedadesDeAlertas(JSON.parse(r.alertas) as string[])
        return p.natureza === 'PagamentoFatura' && p.valorExatoCentavos === null
      })
      .map((r) => r.id)
  )
  if (candidatos.size === 0) return []
  const saidas = linhas.filter((l) => ORIGENS_EXTRATO.has(l.origemTipo) && l.centavos < 0).map((l) => ({ l, data: dataIso(l.dataBruta), texto: normalizarTextoObservado(l.textoObservado) }))
  const provados = new Set(
    provarPagamentosDeFatura(
      saidas.filter((s) => s.data !== '' && emissorNomeadoNoLancamento(s.texto) !== null).map((s) => ({ id: s.l.id, data: s.data, centavos: -s.l.centavos, textoNormalizado: s.texto })),
      await carregarEvidenciasDoEmissor(db)
    ).map((p) => p.lancamentoId)
  )
  return saidas
    .filter((s) => candidatos.has(s.l.id) && ehTextoBoleto(s.texto) && !provados.has(s.l.id))
    .map((s) => ({ linha: s.l, data: s.data, centavos: -s.l.centavos, creditoEspelhoId: creditoEspelho(s.l, s.data, linhas) }))
    .sort((a, b) => a.data.localeCompare(b.data) || a.linha.id - b.linha.id)
}

const paraIpc = (b: Boleto): Omit<BoletoNaturezaIpc, 'decisao'> => ({
  pagamentoId: b.linha.id,
  data: b.data,
  valor: formatarDinheiro({ centavos: b.centavos }),
  instituicao: INSTITUICAO[b.linha.origemTipo] ?? 'Extrato',
  creditoMesmoValorNoDia: b.creditoEspelhoId !== null
})

async function decisoesAtivas(db: Kysely<Database>) {
  return new Map((await db.selectFrom('pagamento_natureza_decisao').select(['pagamento_id', 'natureza']).where('estado', '=', 'ativa').execute()).map((d) => [d.pagamento_id, d.natureza]))
}

/** Ids dos pagamentos ainda sem resposta: ficam fora de "Cartão sem detalhe". */
export async function idsBoletosAEsclarecer(db: Kysely<Database>, linhas: readonly LinhaConciliacaoCartao[]): Promise<Set<number>> {
  const decididos = await decisoesAtivas(db)
  return new Set((await boletosSemEvidencia(db, linhas)).filter((b) => !decididos.has(b.linha.id)).map((b) => b.linha.id))
}

export async function obterNaturezasPagamento(db: Kysely<Database>, regime: RegimeLeitura = {}): Promise<NaturezasPagamentoIpc> {
  try {
    const linhas = await listarLinhasParaConciliacaoCartao(db, await resolverOpcoesLeitura(db, regime))
    const decididos = await decisoesAtivas(db)
    const boletos = await boletosSemEvidencia(db, linhas)
    return {
      estado: 'ok',
      abertos: boletos.filter((b) => !decididos.has(b.linha.id)).map((b) => ({ ...paraIpc(b), decisao: null })),
      decididos: boletos.filter((b) => decididos.has(b.linha.id)).map((b) => ({ ...paraIpc(b), decisao: decididos.get(b.linha.id)! }))
    }
  } catch {
    console.error('[aureon] não foi possível listar os boletos com natureza a esclarecer.')
    return { estado: 'erro' } // falha de leitura nunca vira "nada a esclarecer"
  }
}

/** Só a pessoa responde. Só aceita um boleto que esteja mesmo a esclarecer; "repasse" exige o crédito único de mesmo valor no mesmo dia. */
export async function decidirNaturezaPagamento(db: Kysely<Database>, pagamentoId: number, natureza: NaturezaBoletoIpc, regime: RegimeLeitura = {}, agora: Date = new Date()): Promise<{ aplicado: boolean }> {
  const linhas = await listarLinhasParaConciliacaoCartao(db, await resolverOpcoesLeitura(db, regime))
  const decididos = await decisoesAtivas(db)
  if (decididos.has(pagamentoId)) return { aplicado: false }
  const boleto = (await boletosSemEvidencia(db, linhas)).find((b) => b.linha.id === pagamentoId)
  if (!boleto) return { aplicado: false }
  if (natureza === 'repasse' && boleto.creditoEspelhoId === null) return { aplicado: false }
  await db
    .insertInto('pagamento_natureza_decisao')
    .values({ pagamento_id: pagamentoId, credito_id: natureza === 'repasse' ? boleto.creditoEspelhoId : null, natureza, estado: 'ativa', decidido_em: agora.toISOString(), desfeito_em: null })
    .execute()
  return { aplicado: true }
}

/** Devolve o boleto para "a esclarecer". A decisão fica no histórico como desfeita. */
export async function desfazerNaturezaPagamento(db: Kysely<Database>, pagamentoId: number, agora: Date = new Date()): Promise<{ aplicado: boolean }> {
  const r = await db.updateTable('pagamento_natureza_decisao').set({ estado: 'desfeita', desfeito_em: agora.toISOString() }).where('pagamento_id', '=', pagamentoId).where('estado', '=', 'ativa').executeTakeFirst()
  return { aplicado: Number(r.numUpdatedRows) > 0 }
}
