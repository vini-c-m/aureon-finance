import { createHmac } from 'node:crypto'
import type BetterSqlite3 from 'better-sqlite3'
import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { continuidadeBtgIndeterminada, grupoContasBtg } from './continuidade-btg.js'

/**
 * Ciclo de vida da chave de identidade de conta (de rendas). O identificador técnico de conta é um HMAC com
 * uma chave da instalação; se essa chave for perdida ou trocada, a MESMA conta
 * passaria a ter OUTRO identificador e seus extratos coexistiriam como se
 * fossem de contas diferentes — dupla contagem silenciosa. Proteção mínima:
 * uma linha de referência com um valor de verificação (KCV) derivado da chave
 * (nunca a chave) e um estado explícito. Fail-safe:
 *
 * - `banco-sem-identidade`: nenhum escopo nem referência (banco/instalação nova) — a
 *   primeira ingestão inicializa a referência, atomicamente.
 * - `ok`: chave presente e igual à de referência.
 * - `chave-ausente` / `chave-incompativel`: ingestão BLOQUEADA (nenhuma conta nova é criada).
 * - `sem-referencia`: já existem escopos, mas sem referência (banco anterior a esta
 *   proteção) — não há como provar com qual chave foram criados; ingestão E leitura
 *   BLOQUEADAS até decisão humana. Nenhuma recuperação automática.
 * - `bloqueado`: referência marcada como bloqueada — ingestão e leitura bloqueadas.
 */

export type EstadoIdentidadeConta =
  | 'banco-sem-identidade'
  | 'ok'
  | 'chave-ausente'
  | 'chave-incompativel'
  | 'sem-referencia'
  | 'bloqueado'
  | 'continuidade-btg-pendente'

export class IdentidadeContaBloqueadaError extends Error {
  constructor(public readonly estado: EstadoIdentidadeConta) {
    super(`identidade de conta indisponível (${estado})`)
  }
}

const CONSTANTE_KCV = 'aureon-identidade-conta-kcv-v1'

/** Valor de verificação: não revela a chave e não serve para derivar contas. */
export function calcularKcvIdentidadeConta(chave: Uint8Array): string {
  return createHmac('sha256', Buffer.from(chave)).update(CONSTANTE_KCV).digest('hex')
}

export function ingestaoPermitida(estado: EstadoIdentidadeConta): boolean {
  return estado === 'banco-sem-identidade' || estado === 'ok'
}

async function lerSituacao(db: Kysely<Database>) {
  const referencia = await db.selectFrom('identidade_conta_referencia').select(['kcv', 'estado']).where('id', '=', 1).executeTakeFirst()
  const escopo = await db.selectFrom('extrato_conta_escopo').select('documento_fisico_id').limit(1).executeTakeFirst()
  const escopoSantander = await db.selectFrom('extrato_santander_escopo').select('documento_fisico_id').limit(1).executeTakeFirst()
  const escopoFatura = await db.selectFrom('fatura_escopo').select('documento_fisico_id').limit(1).executeTakeFirst()
  const rotacao = await db.selectFrom('identidade_conta_referencia_historico').select('kcv_novo').where('id', '=', 1).executeTakeFirst()
  return { referencia: referencia ?? null, referenciaConsistente: !rotacao || referencia?.kcv === rotacao.kcv_novo, temEscopos: escopo !== undefined || escopoSantander !== undefined || escopoFatura !== undefined }
}

/** Avalia a situação da chave frente ao banco. Não escreve nada. */
export async function avaliarIdentidadeConta(db: Kysely<Database>, chave: Uint8Array | undefined): Promise<EstadoIdentidadeConta> {
  const { referencia, referenciaConsistente, temEscopos } = await lerSituacao(db)
  if (!referenciaConsistente) return 'bloqueado'
  if (referencia?.estado === 'bloqueado') return 'bloqueado'
  if (!referencia && temEscopos) return 'sem-referencia'
  if (!chave) return 'chave-ausente'
  if (!referencia) return 'banco-sem-identidade'
  return referencia.kcv === calcularKcvIdentidadeConta(chave) ? 'ok' : 'chave-incompativel'
}

/**
 * Autoridade final, DENTRO da transação de ingestão: inicializa a referência no
 * primeiro uso ou confirma que a chave é a de referência; qualquer outro estado
 * aborta a transação inteira (nenhum registro/escopo/conta nova persiste).
 */
export async function assegurarReferenciaIdentidade(trx: Kysely<Database>, chave: Uint8Array): Promise<void> {
  const estado = await avaliarIdentidadeConta(trx, chave)
  if (estado === 'ok') return
  if (estado === 'banco-sem-identidade') {
    const agora = new Date().toISOString()
    await trx
      .insertInto('identidade_conta_referencia')
      .values({ id: 1, kcv: calcularKcvIdentidadeConta(chave), estado: 'ok', motivo: null, criado_em: agora, atualizado_em: agora })
      .execute()
    return
  }
  throw new IdentidadeContaBloqueadaError(estado)
}

/** Leitura financeira das rendas exige histórico de identidade consistente (sem depender de chave). */
export async function assegurarLeituraPermitida(db: Kysely<Database>, apenasEvidenciaDeConflito = false): Promise<void> {
  const { referencia, referenciaConsistente, temEscopos } = await lerSituacao(db)
  if (!referenciaConsistente) throw new IdentidadeContaBloqueadaError('bloqueado')
  if (referencia?.estado === 'bloqueado') throw new IdentidadeContaBloqueadaError('bloqueado')
  if (!referencia && temEscopos) throw new IdentidadeContaBloqueadaError('sem-referencia')
  // Evidências/decisões não são totais. A referência criptográfica continua
  // obrigatória mesmo para revisar/descartar uma evidência em conflito.
  if (apenasEvidenciaDeConflito) return
}

/** Contas temporariamente omitidas da leitura; só a prova documental une identificadores. Não escreve. */
export async function contasBtgSuspensas(db: Kysely<Database>): Promise<Map<string, EstadoIdentidadeConta>> {
  const suspensas = new Map<string, EstadoIdentidadeConta>()
  const pendentes = await db.selectFrom('extrato_conta_escopo').select(['conta_id', 'motivo_estado']).where('estado', '=', 'conflito').execute()
  for (const p of pendentes) {
    const grupo = await grupoContasBtg(db, p.conta_id)
    if ((p.motivo_estado === 'continuidade-de-chave-nao-comprovada' && await continuidadeBtgIndeterminada(db, p.conta_id)) || grupo.length > 1) {
      for (const conta of grupo) suspensas.set(conta, 'continuidade-btg-pendente')
    }
  }
  return suspensas
}

/** Metadados de leitura internos; a aplicação transporta explicitamente a suspensão em seus DTOs. */
export type LeituraBtg<T> = T[] & { contasSuspensas: string[] }
export function leituraBtg<T>(itens: T[], suspensas: ReadonlyMap<string, EstadoIdentidadeConta>): LeituraBtg<T> {
  return Object.assign(itens, { contasSuspensas: [...suspensas.keys()].sort() })
}

/** Síncrono (usado na abertura do app, antes de decidir se uma chave nova pode ser gerada): o banco já tem identidade de conta? */
export function bancoTemIdentidadeContaSync(sqlite: BetterSqlite3.Database): boolean {
  const referencia = sqlite.prepare('SELECT 1 AS x FROM identidade_conta_referencia LIMIT 1').get()
  const escopo = sqlite.prepare('SELECT 1 AS x FROM extrato_conta_escopo LIMIT 1').get()
  const escopoSantander = sqlite.prepare('SELECT 1 AS x FROM extrato_santander_escopo LIMIT 1').get()
  const escopoFatura = sqlite.prepare('SELECT 1 AS x FROM fatura_escopo LIMIT 1').get()
  const rotacao = sqlite.prepare('SELECT 1 AS x FROM identidade_conta_referencia_historico LIMIT 1').get()
  return referencia !== undefined || escopo !== undefined || escopoSantander !== undefined || escopoFatura !== undefined || rotacao !== undefined
}
