import { useState, type ReactNode } from 'react'

/**
 * Patrimônio simplificado. As seções de apoio (posições, evolução, proventos, carteiras, bens, fontes, meses dos documentos) ficam recolhidas atrás de um
 * título; o topo mostra só o patrimônio identificado e o que precisa de decisão. É só apresentação: as consultas e os valores são exatamente os mesmos.
 *
 * O conteúdo fica montado mesmo recolhido (recolher não descarta o que a pessoa estava fazendo), EXCETO com `montagemTardia`: seções com gráfico (Recharts) só montam na primeira abertura.
 * Motivo comprovado em E2E: o Recharts guarda a posição do contêiner ao montar; montado dentro de uma seção fechada (sem layout) ele guarda zero e o tooltip aparece deslocado depois de abrir.
 */
export function SecaoRecolhivel({ id, titulo, resumo, montagemTardia = false, children }: { id: string; titulo: string; resumo?: string; montagemTardia?: boolean; children: ReactNode }) {
  const [jaAbriu, setJaAbriu] = useState(false)
  return (
    <details
      className="pat-secao"
      data-testid={`pat-secao-${id}`}
      onToggle={(e) => {
        if ((e.currentTarget as HTMLDetailsElement).open) setJaAbriu(true)
      }}
    >
      <summary className="pat-secao__titulo" data-testid={`pat-secao-${id}-titulo`}>
        <span>{titulo}</span>
        {resumo && <span className="pat-secao__resumo">{resumo}</span>}
      </summary>
      <div className="pat-secao__corpo">{!montagemTardia || jaAbriu ? children : null}</div>
    </details>
  )
}
