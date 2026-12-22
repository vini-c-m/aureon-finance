import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * Contexto da EXECUÇÃO da ativação da base (arquitetura §4.3): enquanto as etapas da reclassificação rodam dentro de `comExecucaoBase`, cada
 * linha nova de `classificacao_historico` recebe `execucao_base_id` — a auditoria "o que esta ativação mudou" sem passar o id por toda a cadeia de
 * classificação. Fora do contexto (decisões manuais, importações, lote) o valor é null.
 */
const contexto = new AsyncLocalStorage<number>()

export function comExecucaoBase<T>(execucaoId: number, fn: () => Promise<T>): Promise<T> {
  return contexto.run(execucaoId, fn)
}

export function execucaoBaseAtual(): number | null {
  return contexto.getStore() ?? null
}
