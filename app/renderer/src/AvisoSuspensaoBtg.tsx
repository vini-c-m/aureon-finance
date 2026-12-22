import type { CoberturaBtgIpc } from '../../application/ipc-contract'

export function AvisoSuspensaoBtg({ cobertura }: { cobertura?: CoberturaBtgIpc }) {
  if (!cobertura) return null
  return <p role="status" data-testid="btg-cobertura-parcial">
    Cobertura parcial BTG: {cobertura.contasSuspensas.join(', ')} temporariamente suspensa(s).
    {' '}Os valores exibidos contemplam apenas as contas disponíveis; não são uma consolidação completa.
    {' '}Histórico e decisões preservados. Resolva o conflito em Pendências.
  </p>
}
