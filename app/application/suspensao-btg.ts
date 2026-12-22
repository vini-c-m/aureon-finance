import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { grupoContasBtg } from '../persistence/continuidade-btg.js'
import { listarConflitosVigenciaBtg } from '../persistence/repositorio-vigencia-extrato-conta.js'
import type { CoberturaBtgIpc } from './ipc-contract.js'

/** Mesmos ordinais de Pendências › vigência BTG; nenhum identificador de conta atravessa o IPC. */
export async function coberturaBtg(db: Kysely<Database>, suspensas: readonly string[]): Promise<CoberturaBtgIpc | undefined> {
  if (suspensas.length === 0) return undefined
  const conflitos = await listarConflitosVigenciaBtg(db)
  const contas = [...new Set(conflitos.map(c => c.contaId))].sort()
  const rotulos: string[] = []
  for (const [i, conta] of contas.entries()) {
    if ((await grupoContasBtg(db, conta)).some(c => suspensas.includes(c))) rotulos.push(`Conta BTG ${i + 1}`)
  }
  return { estado: 'parcial', contasSuspensas: rotulos }
}
