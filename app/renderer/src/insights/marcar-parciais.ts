import type { MotivoParcialIpc } from '../../../application/ipc-contract'
import { textoParcial } from '../financeiro/texto-parcial'
import type { InsightVisual } from './tipos'

/** Destaque sobre mês parcial aparece, sempre com o selo e o motivo. */
export function marcarParciais(itens: InsightVisual[], motivos: readonly MotivoParcialIpc[]): void {
  const selo = `Parcial: ${textoParcial(motivos)}.`
  for (const item of itens) item.ressalva = item.ressalva ? `${selo} ${item.ressalva}` : selo
}
