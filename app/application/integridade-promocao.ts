import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { obterResumoPendencias } from './avaliar-pendencias.js'
import type { IntegridadePromocaoIpc } from './ipc-contract.js'

/**
 * Sinal de integridade da promoção (Home e Financeiro). `prontas` de `obterResumoPendencias` são os
 * itens propostos que o motor considera SEM decisão humana pendente e que ainda não viraram entidade
 * definitiva. Na operação normal a promoção automática os confirma logo após a importação (e a cada
 * decisão aplicada); portanto `prontas > 0` significa processamento em andamento ou interrompido —
 * auditoria dos caminhos: nenhum estado estável legítimo deixa item pronto sem promover.
 *
 * Itens que EXIGEM decisão humana não são contados aqui (seguem em Pendências). O sinal é global:
 * não tenta atribuir o item a um mês.
 */
export function integridadeDePromocao(prontas: number): IntegridadePromocaoIpc {
  return prontas > 0 ? { estado: 'incompleta', itensProntosNaoPromovidos: prontas, abrangencia: 'global' } : { estado: 'completa' }
}

/** Falha ao verificar NUNCA vira `completa`: devolve `indeterminada` (só código de log, sem payload). */
export async function obterIntegridadePromocao(db: Kysely<Database>): Promise<IntegridadePromocaoIpc> {
  try {
    return integridadeDePromocao((await obterResumoPendencias(db)).prontas)
  } catch {
    console.error('[aureon] não foi possível verificar a integridade da promoção.')
    return { estado: 'indeterminada' }
  }
}
