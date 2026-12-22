import { GradeCartoes } from '../painel-layout/GradeCartoes'
import { CATALOGO_PATRIMONIO_PROVENTOS } from '../painel-layout/catalogo'
import { FaixaPatrimonio, SemanticaDoMes } from './FaixaPatrimonio'
import { usePatrimonio } from './PatrimonioContexto'
import { MeusProventos } from './MeusProventos'
import { ProventosAReceber } from './ProventosAReceber'
import { RendimentosPorAno } from './RendimentosPorAno'
import { ResultadoRealizado } from './ResultadoRealizado'

/**
 * Aba "Proventos e resultado". Reúne as leituras que antes viviam numa seção recolhida de Patrimônio e em duas das quatro leituras da Rentabilidade.
 * O mês é o do grupo; cada bloco continua dizendo o que mede: proventos pelo CRÉDITO em conta, resultado realizado pela REALIZAÇÃO. Nunca são somados.
 */
export function ProventosResultado() {
  const p = usePatrimonio()
  return (
    <div className="patrimonio proventos-resultado" data-testid="proventos-resultado">
      <FaixaPatrimonio>
        <SemanticaDoMes tipo="proventos" />
      </FaixaPatrimonio>
      <GradeCartoes catalogo={CATALOGO_PATRIMONIO_PROVENTOS} bloqueado={Boolean(p?.gaveta)} chaveConteudo={JSON.stringify(p?.mes)} cartoes={{
        'meus-proventos': <MeusProventos periodoControlado={p?.mes} recarga={p?.versao ?? 0} />,
        'resultado-realizado': <ResultadoRealizado periodoControlado={p?.mes} />,
        'proventos-a-receber': <ProventosAReceber />,
        'rendimentos-ano': <RendimentosPorAno recarga={p?.versao ?? 0} />,
      }} />
    </div>
  )
}
