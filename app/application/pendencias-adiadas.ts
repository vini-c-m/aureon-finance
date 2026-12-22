import { sql, type Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { obterRevisaoLote } from './revisao-lote-classificacao.js'
import { pendenciasRevisaoSantanderIpc } from './revisao-santander-ipc.js'
import { obterPendenciasQualificacaoRenda } from './renda-pendente-qualificacao.js'
import type { RegimeLeitura } from './regime-leitura-santander.js'
import type { PendenciaAdiadaIpc, ResumoPendenciasAdiadasIpc, TipoPendenciaAdiadaIpc } from './ipc-contract.js'

/**
 * "Revisar depois": a pessoa adia uma decisão sem resolvê-la. O adiamento é PERSISTENTE (sobrevive ao reinício), a decisão continua
 * pendente (não conta como resolvida e não muda nenhum total) e só serve para destacar o que ficou para depois. Resolver a pendência ou retomá-la
 * apaga o adiamento. Referências são as mesmas (opacas e estáveis) que a tela de cada pendência já usa.
 */
const TIPOS: readonly TipoPendenciaAdiadaIpc[] = ['lote', 'santander-revisao', 'jcp']
export class EntradaAdiamentoInvalidaError extends Error {}

export function validarAdiamentoInput(bruto: unknown): { tipo: TipoPendenciaAdiadaIpc; ref: string } {
  if (typeof bruto !== 'object' || bruto === null) throw new EntradaAdiamentoInvalidaError('payload')
  const { tipo, ref } = bruto as Record<string, unknown>
  if (typeof tipo !== 'string' || !(TIPOS as readonly string[]).includes(tipo)) throw new EntradaAdiamentoInvalidaError('tipo')
  if (typeof ref !== 'string' || ref.length < 1 || ref.length > 120 || !/^[A-Za-z0-9:_-]+$/.test(ref)) throw new EntradaAdiamentoInvalidaError('ref')
  return { tipo: tipo as TipoPendenciaAdiadaIpc, ref }
}

const tab = (db: Kysely<Database>) => db as unknown as Kysely<Record<string, Record<string, unknown>>>

export async function adiarPendencia(db: Kysely<Database>, tipo: TipoPendenciaAdiadaIpc, ref: string): Promise<void> {
  const agora = new Date().toISOString()
  await sql`INSERT INTO pendencia_adiada (tipo, ref, adiada_em, vezes) VALUES (${tipo}, ${ref}, ${agora}, 1)
    ON CONFLICT (tipo, ref) DO UPDATE SET adiada_em = ${agora}, vezes = vezes + 1`.execute(db)
}

export async function retomarPendencia(db: Kysely<Database>, tipo: TipoPendenciaAdiadaIpc, ref: string): Promise<void> {
  await sql`DELETE FROM pendencia_adiada WHERE tipo = ${tipo} AND ref = ${ref}`.execute(db)
}

/**
 * Referências que AINDA estão pendentes, por tipo — lidas das mesmas fontes de cada tela. Só lê a fonte dos tipos que TÊM adiamento gravado (a revisão em lote é a leitura mais
 * cara da abertura): sem adiamento não há o que conferir. Falha de uma fonte nunca derruba as demais (e nunca vira "zero": `incompleto`).
 */
async function refsPendentes(db: Kysely<Database>, regime: RegimeLeitura, tipos: ReadonlySet<TipoPendenciaAdiadaIpc>): Promise<{ refs: Record<TipoPendenciaAdiadaIpc, Set<string>>; incompleto: boolean }> {
  const lote = new Set<string>()
  const santander = new Set<string>()
  const jcp = new Set<string>()
  const refs: Record<TipoPendenciaAdiadaIpc, Set<string>> = { lote, 'santander-revisao': santander, jcp }
  let incompleto = false
  if (tipos.has('lote')) try {
    const r = await obterRevisaoLote(db, regime)
    if (r.estado === 'ok') for (const g of r.grupos) lote.add(g.ref)
    else incompleto = true
  } catch { incompleto = true }
  if (tipos.has('santander-revisao')) try {
    const r = await pendenciasRevisaoSantanderIpc(db)
    if (r.estado === 'ok') for (const d of r.documentos) if (d.pendentes > 0) santander.add(String(d.documentoFisicoId))
    else incompleto = true
  } catch { incompleto = true }
  if (tipos.has('jcp')) try {
    const r = await obterPendenciasQualificacaoRenda(db)
    if (r.estado === 'ok') for (const p of r.pendentes) jcp.add(p.ref)
    else incompleto = true
  } catch { incompleto = true }
  return { refs, incompleto }
}

export async function resumoPendenciasAdiadas(db: Kysely<Database>, regime: RegimeLeitura = {}): Promise<ResumoPendenciasAdiadasIpc> {
  const linhas = await tab(db).selectFrom('pendencia_adiada').selectAll().orderBy('adiada_em', 'desc').execute()
  const { refs, incompleto } = await refsPendentes(db, regime, new Set(linhas.map((l) => l['tipo'] as TipoPendenciaAdiadaIpc)))
  const itens: PendenciaAdiadaIpc[] = []
  for (const l of linhas) {
    const tipo = l['tipo'] as TipoPendenciaAdiadaIpc
    const ref = l['ref'] as string
    // adiamento de algo que já foi resolvido não conta (e é limpo ao ler); só com a fonte lida inteira
    if (!incompleto && !refs[tipo]?.has(ref)) {
      await retomarPendencia(db, tipo, ref)
      continue
    }
    itens.push({ tipo, ref, adiadaEm: l['adiada_em'] as string, vezes: l['vezes'] as number })
  }
  return { ativas: itens.length, itens, incompleto }
}
