import { useCallback, useEffect, useRef, useState } from 'react'
import type { DocumentosRecusadosIpc } from '../../../application/ipc-contract'
import type { ExperienceDefinition } from '../experiences'
import { avisarPendenciasMudaram } from '../home/useDecisoesPendentes'
import { DocumentosRecusados } from '../pendencias/DocumentosRecusados'

/**
 * "quantos entraram, quantos continuam recusados, quais e como resolver" na própria tela Documentos, a partir dos registros que já são persistidos
 * (os mesmos de Pendências; nenhum registro novo). `importados` = documentos organizados lidos agora; `null` = não lido (nenhum número é afirmado).
 * A leitura vive em `useRecusadosPersistidos` para a aba "Recusados" mostrar o número; a lista tem aba própria e não precisa mais recolher.
 */
export function useRecusadosPersistidos(/** Muda quando a importação avança: relê as recusas. */ revisao: string) {
  const [dados, setDados] = useState<DocumentosRecusadosIpc | undefined>(undefined)
  const leitura = useRef(0)

  const carregar = useCallback(async () => {
    if (typeof window.aureon?.documentos?.recusados !== 'function') return
    const minha = ++leitura.current
    try {
      const r = await window.aureon.documentos.recusados()
      if (minha === leitura.current) setDados(r)
    } catch {
      // Falha nunca vira "nenhum documento recusado".
      if (minha === leitura.current) setDados({ estado: 'erro' })
    }
  }, [])

  useEffect(() => {
    void carregar()
  }, [carregar, revisao])

  const atualizar = useCallback(async () => {
    avisarPendenciasMudaram()
    await carregar()
  }, [carregar])

  return { dados, atualizar }
}

export function RecusadosEmDocumentos({ importados, dados, onAtualizar, onEscolherArquivo, onNavigate }: {
  importados: number | null
  dados: DocumentosRecusadosIpc | undefined
  onAtualizar: () => Promise<void>
  onEscolherArquivo: () => void
  onNavigate: (id: ExperienceDefinition['id']) => void
}) {
  if (dados === undefined) return <p className="docs-vazio">Lendo os documentos recusados…</p>
  if (dados.estado === 'erro') return <div className="docs-secao"><DocumentosRecusados dados={dados} /></div>
  const n = dados.documentos.length
  if (n === 0) {
    return (
      <div className="docs-vazio" data-testid="docs-recusados-vazio">
        <h3>Nenhum documento recusado</h3>
        <p>Se algum arquivo não puder ser importado, o motivo e o que fazer aparecem aqui.</p>
      </div>
    )
  }

  return (
    <div className="docs-secao docs-recusados" data-testid="documentos-recusados-em-documentos">
      <div className="docs-recusados__resumo">
        <p role="status" data-testid="documentos-recusados-resumo">
          {importados !== null && <><b>{importados} {importados === 1 ? 'documento importado' : 'documentos importados'}</b>{' · '}</>}
          <b>{n} {n === 1 ? 'recusado precisa' : 'recusados precisam'} de atenção</b>
        </p>
      </div>
      <DocumentosRecusados dados={dados} onAtualizar={onAtualizar} onNavigate={onNavigate} onEscolherArquivo={onEscolherArquivo} />
    </div>
  )
}
