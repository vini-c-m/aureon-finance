import type { DocumentoSemCompetenciaIpc } from '../../../application/ipc-contract'
import type { ExperienceDefinition } from '../experiences'

/** "Mês dos documentos" — bloco extraído de `Pendencias.tsx` sem mudar texto, `data-testid` nem ação (declarar o mês continua no formulário do Patrimônio). */
export function MesDosDocumentos({ competencias, onNavigate, onTentarDeNovo }: { competencias: DocumentoSemCompetenciaIpc[] | 'erro'; onNavigate?: (id: ExperienceDefinition['id']) => void; onTentarDeNovo: () => void }) {
  if (competencias !== 'erro' && competencias.length === 0) return null
  return (
    <section className="pend-secao" data-testid="pendencias-competencias">
      <h2>Mês dos documentos</h2>
      <p>{competencias === 'erro' ? 'Não foi possível verificar os documentos sem mês informado.' : 'Há documentos sem mês informado. Declare o mês no formulário do Patrimônio.'}</p>
      {onNavigate && (
        <button type="button" className="botao-secundario" onClick={() => onNavigate('patrimonio')}>
          Informar mês no Patrimônio
        </button>
      )}
      {competencias === 'erro' && (
        <button type="button" className="botao-link" onClick={onTentarDeNovo}>
          Tentar de novo
        </button>
      )}
    </section>
  )
}
