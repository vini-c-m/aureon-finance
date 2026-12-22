import { AsyncLocalStorage } from 'node:async_hooks'
import type { EtapaImportacaoIpc } from './ipc-contract.js'

/**
 * Progresso REAL de um documento em importação. O processador não recebe callback por parâmetro (as assinaturas existentes ficam
 * intactas): quem recebe o arquivo abre um contexto com `comProgresso`, e cada etapa do pipeline anuncia o que está fazendo com
 * `informarProgresso`. Sem contexto (testes, carga de referências) a chamada é um no-op.
 *
 * `atual`/`total` só são informados quando existe um total conhecido (ex.: colunas da fatura a ler por OCR); nas demais etapas o progresso é
 * indeterminado — nunca uma porcentagem inventada.
 */
export type EmissorProgresso = (etapa: EtapaImportacaoIpc, atual?: number, total?: number) => void

const contexto = new AsyncLocalStorage<EmissorProgresso>()

export function comProgresso<T>(emissor: EmissorProgresso, fn: () => Promise<T>): Promise<T> {
  return contexto.run(emissor, fn)
}

export function informarProgresso(etapa: EtapaImportacaoIpc, atual?: number, total?: number): void {
  try {
    contexto.getStore()?.(etapa, atual, total)
  } catch {
    // O progresso é só apresentação: nunca pode derrubar uma importação.
  }
}

/**
 * Limita a taxa de eventos enviados à interface: mudança de etapa passa sempre; atualizações da mesma etapa no máximo a cada `intervaloMs`;
 * a última atualização de uma etapa (atual >= total) também passa sempre.
 */
export function limitarTaxa(enviar: EmissorProgresso, intervaloMs = 120, agora: () => number = () => Date.now()): EmissorProgresso {
  let ultimaEtapa: EtapaImportacaoIpc | null = null
  let ultimoEnvio = 0
  return (etapa, atual, total) => {
    const t = agora()
    const mudou = etapa !== ultimaEtapa
    const final = atual !== undefined && total !== undefined && atual >= total
    if (!mudou && !final && t - ultimoEnvio < intervaloMs) return
    ultimaEtapa = etapa
    ultimoEnvio = t
    enviar(etapa, atual, total)
  }
}
