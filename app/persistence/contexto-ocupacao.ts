import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * Contexto de UMA chamada IPC: `BancoOcupadoError` marca `ocupado` no contexto da chamada em que nasceu. O wrapper dos handlers
 * (`main/index.ts`) consulta a marca ao terminar e rejeita a chamada — mesmo quando um `catch` interno engoliu o erro e devolveu um
 * resultado "plausível" (lista vazia, conflito de versão). Por ser por chamada, uma falha de uma tela nunca é atribuída a outra.
 */
export interface ContextoOcupacao {
  ocupado: boolean
}

export const contextoOcupacao = new AsyncLocalStorage<ContextoOcupacao>()
