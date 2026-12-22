import { animate, motionValue, type AnimationPlaybackControls, type MotionValue } from 'motion/react'

/**
 * Elevação VISUAL de UMA barra 3D (a que está sob o cursor), sem relação com o valor financeiro: o alvo é `lift` px para a barra ativa e 0 para todas
 * as outras — sem propagação para vizinhas. É só um deslocamento vertical rígido (translação): a altura que representa o valor, a escala e os eixos
 * nunca são tocados. Ao tirar o foco, o alvo volta a 0 pela mesma mola (retorno elástico). Mola da referência (rigidez 200, amortecimento 22,
 * massa 1) no motor `animate` do `motion` já usado no app; sem laço próprio: em repouso não há quadro nem timer.
 */
export const MOLA = { type: 'spring' as const, stiffness: 200, damping: 22, mass: 1, restDelta: 0.01, restSpeed: 0.01 }

/** Alvo (px) de cada uma das `n` barras: só a ativa sobe; sem barra ativa (ou índice inválido), tudo 0. */
export function alvosElevacao(n: number, ativa: number | null, lift: number): number[] {
  return Array.from({ length: Math.max(0, n) }, (_, i) => (ativa !== null && ativa === i ? lift : 0))
}

export interface Elevacao {
  /** `ativa` = índice (achatado entre as faixas) da barra sob o cursor, ou null. Redireciona só as molas cujo alvo mudou. */
  definir: (ativa: number | null, n: number, lift: number) => void
  parar: () => void
}

/** Uma mola por barra; `aoMudar` recebe as elevações atuais (px), no máximo uma vez por quadro, e só enquanto algo se move. */
export function criarElevacao(aoMudar: (px: number[]) => void): Elevacao {
  const valores: MotionValue<number>[] = []
  const controles: (AnimationPlaybackControls | undefined)[] = []
  const alvos: number[] = []
  const desinscrever: Array<() => void> = []
  let pendente = false
  let vivo = true

  const emitir = () => {
    if (pendente || !vivo) return
    pendente = true
    queueMicrotask(() => {
      pendente = false
      if (vivo) aoMudar(valores.map((v) => v.get()))
    })
  }
  const remover = (i: number) => {
    controles[i]?.stop()
    desinscrever[i]?.()
  }

  return {
    definir(ativa, n, lift) {
      if (!vivo) return
      while (valores.length > n) {
        remover(valores.length - 1)
        valores.pop(); controles.pop(); alvos.pop(); desinscrever.pop()
      }
      while (valores.length < n) {
        const v = motionValue(0)
        valores.push(v); controles.push(undefined); alvos.push(0)
        desinscrever.push(v.on('change', emitir))
      }
      alvosElevacao(n, ativa, lift).forEach((alvo, i) => {
        if (alvo === alvos[i]) return // não reinicia a mola sem necessidade
        alvos[i] = alvo
        controles[i]?.stop()
        controles[i] = animate(valores[i]!, alvo, MOLA) // parte da posição e da velocidade atuais: o redirecionamento não dá salto
      })
    },
    parar() {
      vivo = false
      valores.forEach((_, i) => remover(i))
      valores.length = controles.length = alvos.length = desinscrever.length = 0
    }
  }
}
