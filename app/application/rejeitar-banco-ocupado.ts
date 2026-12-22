import { BancoOcupadoError } from '../persistence/protecao-sqlite.js'
import { contextoOcupacao, type ContextoOcupacao } from '../persistence/contexto-ocupacao.js'
import { CODIGO_BANCO_OCUPADO } from './banco-ocupado.js'

/**
 * Executa UMA chamada IPC num contexto que registra se o banco estava ocupado (bloqueio externo do SQLite). Se estava, a chamada é
 * REJEITADA com `CODIGO_BANCO_OCUPADO` — mesmo que um `catch` interno tenha devolvido um resultado plausível (lista vazia, conflito de
 * versão). Por ser por chamada, uma falha nunca é atribuída a outra chamada simultânea. Qualquer outro erro e qualquer resultado normal
 * passam exatamente como antes.
 */
export async function rejeitandoBancoOcupado<T>(executar: () => T | Promise<T>): Promise<T> {
  const contexto: ContextoOcupacao = { ocupado: false }
  let resultado: T
  try {
    resultado = await contextoOcupacao.run(contexto, async () => executar())
  } catch (erro) {
    if (contexto.ocupado || erro instanceof BancoOcupadoError) throw new Error(CODIGO_BANCO_OCUPADO)
    throw erro
  }
  if (contexto.ocupado) throw new Error(CODIGO_BANCO_OCUPADO)
  return resultado
}
