import { identificarDocumentoFisico } from '../domain/documento-fisico.js'

/**
 * Senha informada pela pessoa NO MOMENTO da importação. Vive só em memória, pelo tempo de uma tentativa, ligada à identidade do conteúdo do arquivo
 * (sha256 dos bytes): nunca é gravada, registrada em log, devolvida ao renderer nem usada para outro documento. Quem a registra a remove no `finally`; o pipeline só
 * a LÊ (e tenta, junto das senhas já cadastradas). Gravar a senha de forma durável é uma ação separada, só com o consentimento "Lembrar neste computador".
 */
const emMemoria = new Map<string, string>()

export function registrarSenhaTemporaria(bytes: Uint8Array, senha: string): string {
  const id = identificarDocumentoFisico(bytes).id
  emMemoria.set(id, senha)
  return id
}

export function senhaTemporariaDoDocumento(documentoFisicoId: string): string | undefined {
  return emMemoria.get(documentoFisicoId)
}

export function esquecerSenhaTemporaria(documentoFisicoId: string): void {
  emMemoria.delete(documentoFisicoId)
}
