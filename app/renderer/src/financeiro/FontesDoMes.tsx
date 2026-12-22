import type { FontesDoMesIpc } from '../../../application/ipc-contract'

/**
 * Cobertura por fonte do mês. Quando a base tem fontes de movimentação que NÃO trazem lançamentos neste mês, os totais mostrados não representam o
 * mês completo — a ausência é declarada (nunca zero). Só exibe o que o backend declara; não interpreta nada.
 */
export function FontesDoMes({ fontes, testId = 'fontes-do-mes' }: { fontes: FontesDoMesIpc | undefined; testId?: string }) {
  if (!fontes || fontes.ausentesNoMes.length === 0) return null
  return (
    <p className="modulo__nota" role="note" data-testid={testId}>
      {fontes.noMes.length === 0 ? 'Nenhuma fonte de movimentação traz lançamentos neste mês' : `Neste mês há lançamentos só de: ${fontes.noMes.join(', ')}`}. Sem lançamentos neste mês:{' '}
      {fontes.ausentesNoMes.join(', ')}. Os totais não representam o mês completo — a ausência não é zero.
    </p>
  )
}
