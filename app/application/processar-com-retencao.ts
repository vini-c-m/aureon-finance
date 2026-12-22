import type { ProcessarArquivoResult } from './ipc-contract.js'
import { ErroRetencao, type CodigoErroRetencao, type ResultadoRetencao } from '../persistence/retencao-documental.js'

/**
 * Integra a retenção documental ao fluxo de importação SEM alterar o contrato de `processarArquivo` nem a lógica financeira:
 * decora o processador existente e, DEPOIS que ele devolveu um documento financeiro reconhecido (e persistido), retém os bytes
 * originais. Documentos não reconhecidos, mensagens de erro e planilhas de referência (plano de contas/taxonomia — não são
 * documentos financeiros) nunca são retidos.
 *
 * Falha de retenção NUNCA desfaz nem altera o resultado financeiro já persistido: é reportada por `aoFalhar` apenas com o CÓDIGO
 * (sem bytes, chave, caminho ou nome de arquivo) e o resultado original segue intacto. NÃO há retentativa automática: nada fica
 * registrado como retido, e uma nova tentativa só ocorre quando o mesmo documento é reapresentado — o que não resolve uma chave
 * ilegível (`chave-indisponivel`), que exige a recuperação da chave. Documentos importados antes desta fase são retidos ao serem
 * reapresentados, sem duplicar fatos (o processador é idempotente e este passo não escreve nenhum fato financeiro).
 *
 * Faturas por OCR seguem outro caminho em `app/main` (resposta imediata + processamento assíncrono): lá `reterSemFalhar` é chamado
 * depois de `persistirResultadoOcr` (inclusive pendentes de revisão) e na reapresentação de um PDF já persistido.
 */
export interface Retentor {
  reter(bytes: Uint8Array): Promise<ResultadoRetencao>
}

export type ProcessadorDeArquivo = (bytes: Uint8Array, nomeArquivo?: string) => Promise<ProcessarArquivoResult>

export function deveReterResultado(resultado: ProcessarArquivoResult): boolean {
  if (!resultado.reconhecido) return false
  return resultado.modelo !== 'referencia-despesas' && resultado.modelo !== 'referencia-investimentos'
}

/** Retém e NUNCA lança: devolve se reteve. `documento-nao-registrado` não é falha (nada financeiro persistido, nada a reter). */
export async function reterSemFalhar(
  retentor: Retentor,
  bytes: Uint8Array,
  aoFalhar: (codigo: CodigoErroRetencao) => void = () => undefined
): Promise<boolean> {
  try {
    await retentor.reter(bytes)
    return true
  } catch (e) {
    const codigo = e instanceof ErroRetencao ? e.codigo : 'armazenamento'
    if (codigo !== 'documento-nao-registrado') aoFalhar(codigo)
    return false
  }
}

export function comRetencao(
  processar: ProcessadorDeArquivo,
  retentor: Retentor,
  aoFalhar: (codigo: CodigoErroRetencao) => void = () => undefined
): ProcessadorDeArquivo {
  return async (bytes, nomeArquivo) => {
    const resultado = await processar(bytes, nomeArquivo)
    if (!deveReterResultado(resultado)) return resultado
    await reterSemFalhar(retentor, bytes, aoFalhar)
    return resultado
  }
}
