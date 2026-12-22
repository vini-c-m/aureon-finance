import { useEffect, useState, useSyncExternalStore } from 'react'
import type { SlotCredencialDocumento } from '../../../application/ipc-contract'
import type { CredencialConhecida } from '../../../application/situacao-senha-recusada'

/**
 * Os cards recusados por senha precisam saber quando uma senha passou a existir (cadastrada em Configurações ou pelo "Lembrar" de outro card).
 * Só um contador e o ESTADO de cada espaço (cadastrada/ausente/erro) — nunca a senha.
 */
let versao = 0
const ouvintes = new Set<() => void>()

export const versaoCredenciais = (): number => versao

export function avisarCredenciaisMudaram(): void {
  versao += 1
  for (const o of [...ouvintes]) o()
}

const assinar = (ouvinte: () => void) => {
  ouvintes.add(ouvinte)
  return () => { ouvintes.delete(ouvinte) }
}

export type EstadoDosSlots = ReadonlyMap<SlotCredencialDocumento, 'cadastrada' | 'ausente' | 'erro'>
export type CredenciaisPorSlot = ReadonlyMap<SlotCredencialDocumento, CredencialConhecida>

/** `null` = não lido (ainda ou por falha): a tela não afirma nem que há, nem que não há senha cadastrada. */
export function useCredenciaisDosDocumentos(): { versao: number; slots: EstadoDosSlots | null; credenciais: CredenciaisPorSlot | null } {
  const atual = useSyncExternalStore(assinar, versaoCredenciais)
  const [credenciais, setCredenciais] = useState<CredenciaisPorSlot | null>(null)
  const slots: EstadoDosSlots | null = credenciais && new Map([...credenciais].map(([slot, c]) => [slot, c.estado]))
  useEffect(() => {
    let vivo = true
    const listar = window.aureon?.credenciaisDocumento?.listar
    if (typeof listar !== 'function') return undefined
    Promise.resolve()
      .then(() => window.aureon.credenciaisDocumento.listar())
      .then((r) => { if (vivo) setCredenciais(r.estado === 'ok' ? new Map(r.credenciais.map((c) => [c.slot, { estado: c.estado, ...(c.atualizadaEm ? { atualizadaEm: c.atualizadaEm } : {}) }])) : null) })
      .catch(() => { if (vivo) setCredenciais(null) })
    return () => { vivo = false }
  }, [atual])
  return { versao: atual, slots, credenciais }
}
