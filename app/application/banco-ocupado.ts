/**
 * Contrato único entre main e renderer para "banco ocupado". O Electron só entrega a mensagem do erro ao renderer (a classe se perde),
 * então o main rejeita a chamada IPC com EXATAMENTE este código na mensagem; o renderer o reconhece, nunca mostra o código ao usuário
 * e nunca trata a chamada como "sem dados". Módulo sem dependências de Node/Electron (importado pelo renderer).
 */
export const CODIGO_BANCO_OCUPADO = 'AUREON_BANCO_OCUPADO'

export const ehErroBancoOcupado = (erro: unknown): boolean => {
  const mensagem = erro instanceof Error ? erro.message : typeof erro === 'string' ? erro : ''
  return mensagem.includes(CODIGO_BANCO_OCUPADO)
}
