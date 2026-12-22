import type { ExperienceDefinition } from '../experiences'
import { DOMINIO_DA_FONTE, type DecisoesPendentes, type FonteDecisao } from './useDecisoesPendentes'

/**
 * Cada decisão leva ao domínio a que pertence (Despesas ou Patrimônio), onde a revisão acontece com o resto do contexto. A visão transversal
 * continua em Pendências (cabeçalho). Competência documental, itens de investimento, vigência BTG e JCP são de Patrimônio; o resto é de Despesas.
 */
const destinoDaFonte = (fonte: FonteDecisao): { id: ExperienceDefinition['id']; rotulo: string } =>
  // Documento recusado se resolve em Pendências (motivo, orientação, cadastrar senha, enviar de novo), não numa tela de domínio
  fonte === 'documentosRecusados' ? { id: 'pendencias', rotulo: 'Ver documentos recusados →' } :
  fonte === 'extratosSobrepostos' ? { id: 'pendencias', rotulo: 'Ver extratos sobrepostos →' } :
  fonte === 'ativosDivergentes' ? { id: 'pendencias', rotulo: 'Ver carteiras divergentes →' } :
  fonte === 'naturezasPagamento' ? { id: 'pendencias', rotulo: 'Ver boletos a esclarecer →' } :
  fonte === 'creditosFaturaAmbiguos' ? { id: 'pendencias', rotulo: 'Ver créditos de fatura →' } :
  fonte === 'ativosSemTitular' ? { id: 'pendencias', rotulo: 'Ver carteiras sem titular →' } :
  fonte === 'versoesDocumento' ? { id: 'pendencias', rotulo: 'Ver versões repetidas →' } :
  DOMINIO_DA_FONTE[fonte] === 'patrimonio' ? { id: 'patrimonio', rotulo: fonte === 'competencia' ? 'Informar mês no Patrimônio' : 'Resolver em Patrimônio →' } : { id: 'movimentacoes', rotulo: 'Resolver em Despesas →' }

/**
 * Faixa operacional de decisões (não é um quarto painel analítico). "Tudo certo" SÓ aparece quando TODAS as fontes de
 * decisão foram lidas e estão sem pendência — se alguma não pôde ser lida, declara isso. "A classificar" não é
 * decisão bloqueante e fica separado, sem entrar na contagem.
 */
export function HomeDecisoes({
  decisoes,
  aClassificar,
  onNavigate
}: {
  decisoes: DecisoesPendentes
  /** `null` quando não há movimentações para classificar (ou domínio sem Despesas). */
  aClassificar: number | null
  onNavigate: (id: ExperienceDefinition['id']) => void
}) {
  const irParaPendencias = () => onNavigate('pendencias')
  return (
    <section id="home-decisoes" className="home3-dec" aria-label="Decisões" data-testid="home-decisoes">
      {decisoes.total > 0 ? (
        <div className="home3-dec__sim" data-testid="home-pendencias">
          <div className="home3-dec__cab">
            <h2>
              {decisoes.total} {decisoes.total === 1 ? 'decisão precisa' : 'decisões precisam'} de você
            </h2>
            <span className="home3__leg">separadas de “A classificar”, que não bloqueia nada</span>
          </div>
          <ul>
            {decisoes.decisoes.filter((d) => d.nivel === 'precisa-de-voce').map((d) => (
              <li key={d.fonte} data-testid={`home-decisao-${d.fonte}`}>
                <div>
                  <b>{d.titulo}</b>
                  <span>{d.detalhe}</span>
                </div>
                <button type="button" className="home3-dec__acao" onClick={() => onNavigate(destinoDaFonte(d.fonte).id)}>
                  {destinoDaFonte(d.fonte).rotulo}
                </button>
              </li>
            ))}
          </ul>
          {decisoes.incompleto && (
            <p className="home3__nota" data-testid="home-decisoes-incompleto">
              Alguma fonte de decisão não pôde ser lida agora: pode haver outras decisões além das listadas.
            </p>
          )}
        </div>
      ) : decisoes.incompleto ? (
        <p className="home3-dec__ok" data-testid="home-decisoes-indeterminado">
          Não foi possível verificar todas as decisões agora — isto não significa que não haja nenhuma.{' '}
          <button type="button" className="home3-dec__link" onClick={irParaPendencias}>
            Ver Pendências →
          </button>
        </p>
      ) : (
        <p className="home3-dec__ok" data-testid="home-sem-pendencias">
          <i aria-hidden="true" />
          Tudo certo — nenhuma decisão pendente.
        </p>
      )}

      {decisoes.paraConferir > 0 && (
        <p className="home3-dec__cls" data-testid="home-para-conferir">
          {decisoes.paraConferir} {decisoes.paraConferir === 1 ? 'coisa' : 'coisas'} para conferir quando quiser ·{' '}
          <button type="button" className="home3-dec__link" onClick={irParaPendencias}>
            Ver em Pendências →
          </button>
        </p>
      )}

      {aClassificar !== null && aClassificar > 0 && (
        <p className="home3-dec__cls" data-testid="home-a-classificar">
          <b>{aClassificar}</b> {aClassificar === 1 ? 'movimentação aguarda' : 'movimentações aguardam'} classificação ·{' '}
          <button type="button" className="home3-dec__link" onClick={() => onNavigate('movimentacoes')}>
            Abrir em Despesas →
          </button>
        </p>
      )}
    </section>
  )
}
