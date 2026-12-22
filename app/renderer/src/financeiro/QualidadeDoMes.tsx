import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

/**
 * F9/F11 (U1) — "Qualidade do mês". Os avisos de cobertura (fontes que faltam, versão em uso, faturas fora dos totais, processamento pendente...)
 * deixam de aparecer empilhados acima dos gráficos: ficam atrás de UM chip. Cada aviso continua sendo o mesmo componente, com o mesmo texto e a mesma regra de quando aparece;
 * o chip só conta quantos estão visíveis, sem reinterpretar nenhum deles (o frontend nunca cria regra financeira a partir do texto).
 *
 * Sem avisos o chip diz "Sem avisos sobre os dados deste mês" — nunca "completo": ausência de aviso não é prova de que tudo foi lido. Com avisos, "Dados parciais · ver o que falta".
 */
export function QualidadeDoMes({ children, testId }: { children: ReactNode; testId: string }) {
  const gaveta = useRef<HTMLDivElement>(null)
  const [avisos, setAvisos] = useState(0)
  const [aberta, setAberta] = useState(false)

  useLayoutEffect(() => {
    const el = gaveta.current
    if (!el) return
    const medir = () => setAvisos(el.children.length)
    medir()
    const observador = new MutationObserver(medir)
    observador.observe(el, { childList: true })
    return () => observador.disconnect()
  }, [])

  const parcial = avisos > 0
  return (
    <section className={`qualidade-mes ${parcial ? 'qualidade-mes--parcial' : 'qualidade-mes--sem-avisos'}`} data-testid={testId} data-qualidade={parcial ? 'parcial' : 'sem-avisos'}>
      {parcial ? (
        <button type="button" className="chip qualidade-mes__chip" aria-expanded={aberta} aria-controls={`${testId}-gaveta`} data-testid={`${testId}-chip`} onClick={() => setAberta((a) => !a)}>
          <span className="qualidade-mes__ponto" aria-hidden="true" />
          Dados parciais · {aberta ? 'ocultar' : 'ver o que falta'} ({avisos})
        </button>
      ) : (
        <span className="qualidade-mes__chip qualidade-mes__chip--calmo" data-testid={`${testId}-chip`}>
          <span className="qualidade-mes__ponto" aria-hidden="true" />
          Sem avisos sobre os dados deste mês
        </span>
      )}
      {/* A gaveta fica SEMPRE montada (os avisos carregam sozinhos e o chip os conta); só a exibição é recolhida. */}
      <div id={`${testId}-gaveta`} ref={gaveta} className="qualidade-mes__gaveta" hidden={!aberta || !parcial}>
        {children}
      </div>
    </section>
  )
}
