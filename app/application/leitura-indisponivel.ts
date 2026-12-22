import { BancoOcupadoError } from '../persistence/protecao-sqlite.js'

/**
 * Uma leitura que FALHA nunca pode chegar ao renderer como lista vazia ("nenhuma movimentação", "nenhuma pendência").
 * O handler IPC rejeita a chamada com este código estável; o renderer trata a rejeição como "não foi possível carregar" (com nova
 * tentativa), nunca como ausência de dados. A mensagem não carrega SQL, valores nem detalhes do banco.
 */
export const CODIGO_LEITURA_INDISPONIVEL = 'AUREON_LEITURA_INDISPONIVEL'

/** Executa uma leitura; qualquer falha é registrada (só o tipo do erro) e propagada como `CODIGO_LEITURA_INDISPONIVEL`. */
export async function lendoOuIndisponivel<T>(rotulo: string, ler: () => T | Promise<T>): Promise<T> {
  try {
    return await ler()
  } catch (erro) {
    // Banco ocupado tem contrato próprio (`rejeitandoBancoOcupado`): passa intacto.
    if (erro instanceof BancoOcupadoError) throw erro
    console.error(`[aureon] falha ao ${rotulo}:`, erro instanceof Error ? erro.name : 'erro')
    throw new Error(CODIGO_LEITURA_INDISPONIVEL)
  }
}
