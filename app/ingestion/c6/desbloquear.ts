import { officeCrypto } from '../shared/bibliotecas.js'

/**
 * Desbloqueio do contêiner OLE/CDFV2 protegido por senha (padrão Excel).
 * `officecrypto-tool` foi validado empiricamente contra o exemplar real
 *  — decripta corretamente com a credencial correta e falha de forma
 * segura (lança erro genérico, sem detalhe recuperável) com senha errada.
 *
 * Bytes decifrados só existem em memória durante esta chamada e no que o
 * chamador decidir manter — nunca são escritos em disco por este módulo.
 */
export type ResultadoDesbloqueio =
  | { desbloqueado: true; bytes: Uint8Array }
  | { desbloqueado: false; motivo: 'nao_protegido' | 'senha_incorreta_ou_falha' }

/** Decifra ou devolve `null` (senha não abre); rejeita só por falha do próprio mecanismo. */
type Decifrador = (bytes: Uint8Array, senha: string) => Promise<Uint8Array | null>
let decifradorExterno: Decifrador | null = null
/** O processo principal registra aqui a decifragem em worker, para a janela continuar respondendo. Sem registro (testes, scripts), decifra no próprio processo. */
export function definirDecifrador(decifrador: Decifrador | null): void {
  decifradorExterno = decifrador
}

/** Sinal leve para a aplicação decidir se vale tentar o fluxo de desbloqueio — nunca lança, trata qualquer falha de inspeção como "não parece protegido". */
export function pareceProtegido(bytes: Uint8Array): boolean {
  try {
    return officeCrypto().isEncrypted(Buffer.from(bytes))
  } catch {
    return false
  }
}

export async function desbloquearComSenha(
  bytesProtegidos: Uint8Array,
  senha: string
): Promise<ResultadoDesbloqueio> {
  const buffer = Buffer.from(bytesProtegidos)

  if (!officeCrypto().isEncrypted(buffer)) {
    return { desbloqueado: false, motivo: 'nao_protegido' }
  }

  if (decifradorExterno) {
    try {
      const decifrado = await decifradorExterno(bytesProtegidos, senha)
      return decifrado ? { desbloqueado: true, bytes: decifrado } : { desbloqueado: false, motivo: 'senha_incorreta_ou_falha' }
    } catch {
      console.error('[aureon] a leitura da planilha protegida fora do processo principal falhou; repetindo no próprio processo.')
    }
  }

  try {
    const decifrado = await officeCrypto().decrypt(buffer, { password: senha })
    return { desbloqueado: true, bytes: new Uint8Array(decifrado) }
  } catch {
    // Senha incorreta e arquivo corrompido produzem o mesmo erro genérico
    // nesta biblioteca — não há como diferenciar com segurança, então não
    // fingimos precisão que não temos.
    return { desbloqueado: false, motivo: 'senha_incorreta_ou_falha' }
  }
}
