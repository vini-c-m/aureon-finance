import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarProventosAReceber } from '../persistence/repositorio-proventos-a-receber.js'
import { formatarDinheiro, paraDinheiro } from '../domain/dinheiro.js'
import type { ProventoAReceberIpc } from './ipc-contract.js'

/**
 * Proventos provisionados sem data de pagamento (BTG "Valores em Trânsito" com `N/D`): aparecem como "A receber", separados dos recebidos
 * (Meus Proventos) e nunca somados a eles. Conta e documento nunca saem por IPC; o titular só aparece quando já está vinculado.
 */
export async function obterProventosAReceber(db: Kysely<Database>): Promise<ProventoAReceberIpc[]> {
  const linhas = await listarProventosAReceber(db)
  return linhas.map((l) => ({
    descricao: l.descricao,
    tipoProvento: l.tipoProvento,
    valor: formatarDinheiro(paraDinheiro(l.valor)),
    titular: l.titular
  }))
}
