import type { ProtecaoDocumentoIpc, SlotCredencialDocumento } from './ipc-contract.js'

/**
 * O que se pode AFIRMAR sobre a senha de um documento recusado, cruzando os fatos gravados da última tentativa com o estado ATUAL das credenciais do
 * escopo daquele documento. Função pura, sem segredo. Regra: na dúvida sobre escopo, horário ou estado da credencial, `indeterminada` (orientação neutra). Nenhum
 * resultado diz que uma senha cadastrada serve para o arquivo: só a tentativa de abrir mostra isso.
 */
export type SituacaoSenhaRecusada = 'nenhuma-cadastrada' | 'cadastrada-nao-testada' | 'cadastrada-nao-abriu' | 'ilegivel' | 'indeterminada'

export interface CredencialConhecida {
  estado: 'cadastrada' | 'ausente' | 'erro'
  /** Quando a senha guardada foi gravada pela última vez. Ausente = não se sabe. */
  atualizadaEm?: string
}

export function situacaoSenhaRecusada(
  recusa: { senha?: ProtecaoDocumentoIpc; ultimaTentativaEm: string },
  credenciais: ReadonlyMap<SlotCredencialDocumento, CredencialConhecida> | null
): SituacaoSenhaRecusada {
  const { senha } = recusa
  if (!senha || senha.slots.length === 0 || credenciais === null) return 'indeterminada'
  const doEscopo: CredencialConhecida[] = []
  for (const slot of senha.slots) {
    const credencial = credenciais.get(slot)
    if (!credencial) return 'indeterminada'
    doEscopo.push(credencial)
  }
  if (doEscopo.every((c) => c.estado === 'ausente')) return 'nenhuma-cadastrada'
  const cadastradas = doEscopo.filter((c) => c.estado === 'cadastrada')
  if (doEscopo.some((c) => c.estado === 'erro')) return cadastradas.length === 0 ? 'ilegivel' : 'indeterminada'
  const tentativa = Date.parse(recusa.ultimaTentativaEm)
  const gravadas = cadastradas.map((c) => Date.parse(c.atualizadaEm ?? ''))
  if (Number.isNaN(tentativa) || gravadas.some((g) => Number.isNaN(g))) return 'indeterminada'
  // Gravada (ou trocada) depois do início da última tentativa: essa senha não foi testada neste arquivo.
  if (gravadas.some((g) => g > tentativa)) return 'cadastrada-nao-testada'
  if (gravadas.some((g) => g === tentativa)) return 'indeterminada'
  // Já estava gravada antes: só se afirma que não abriu quando a própria tentativa registrou isso.
  return senha.guardada === 'nao-abriu' ? 'cadastrada-nao-abriu' : 'indeterminada'
}
