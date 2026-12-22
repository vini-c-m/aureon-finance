import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarTransacoesConfirmadas } from '../persistence/repositorio-consulta.js'
import { lerNoRegime, type RegimeLeitura } from './regime-leitura-santander.js'
import type { CreditoFaturaAmbiguoIpc, CreditosFaturaAmbiguosIpc, MovimentacaoIpc } from './ipc-contract.js'

/**
 * Créditos de fatura AMBÍGUOS: o motor financeiro (`determinarFluxoFinanceiro`) trata como `ambiguo` todo crédito em fatura de cartão sem tipo econômico e o
 * deixa fora de Entradas e Saídas; é por isso que o mês aparece como "Parcial". Aqui só se LISTA esse mesmo conjunto, para a pessoa decidir.
 *
 * - O critério NÃO é reescrito: é o `fluxoFinanceiro` que a própria leitura de Movimentações já calcula (mesma função, mesmo regime de vigência). Pendência, contador do mês
 *   e tooltip do gráfico nunca divergem.
 * - Somente leitura: nenhum valor, classificação ou total muda. Nunca se presume estorno, pagamento ou ajuste.
 * - Não há decisão própria: a resposta é a classificação feita em Movimentações; ao classificar, o lançamento deixa de ser ambíguo e some daqui sozinho.
 */
export async function obterCreditosFaturaAmbiguos(db: Kysely<Database>, regime: RegimeLeitura = {}): Promise<CreditosFaturaAmbiguosIpc> {
  try {
    const todas: MovimentacaoIpc[] = (await lerNoRegime(db, regime, (o) => listarTransacoesConfirmadas(db, undefined, o))).valor
    const ambiguas = todas.filter((m) => m.fluxoFinanceiro.tipo === 'ambiguo')
    if (ambiguas.length === 0) return { estado: 'ok', abertos: [] }
    // Quando a competência efetiva não vem do mapa (C6 decidido / Itaú por vencimento), vale o período gravado no próprio lançamento — o mesmo que filtra Movimentações.
    const periodos = new Map<number, { ano: number; mes: number }>()
    const ids = ambiguas.map((m) => m.id)
    for (let i = 0; i < ids.length; i += 500) {
      const linhas = await db.selectFrom('entidade_definitiva').select(['id', 'periodo_ano', 'periodo_mes']).where('id', 'in', ids.slice(i, i + 500)).execute()
      for (const l of linhas) if (l.periodo_ano !== null && l.periodo_mes !== null) periodos.set(l.id, { ano: l.periodo_ano, mes: l.periodo_mes })
    }
    const abertos: CreditoFaturaAmbiguoIpc[] = ambiguas
      .map((m) => ({
        id: m.id,
        estabelecimento: m.descricao,
        valor: m.valor,
        data: m.data,
        instituicao: m.instituicao ?? 'Cartão',
        cartao: m.cartao ? { final4: m.cartao.final4, portador: m.cartao.portador } : null,
        competencia: m.competenciaEfetiva ?? periodos.get(m.id) ?? null,
        motivo: (m.fluxoFinanceiro.tipo === 'ambiguo' && m.fluxoFinanceiro.motivo === 'origem-nao-reconhecida' ? 'origem-nao-reconhecida' : 'credito-fatura-sem-contrato') as CreditoFaturaAmbiguoIpc['motivo']
      }))
      .sort((a, b) => a.data.localeCompare(b.data) || a.id - b.id)
    return { estado: 'ok', abertos }
  } catch {
    console.error('[aureon] não foi possível listar os créditos de fatura ambíguos.')
    return { estado: 'erro' } // falha de leitura nunca vira "nenhuma pendência"
  }
}
