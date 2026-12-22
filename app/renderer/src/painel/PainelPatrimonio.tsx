import { useMemo, type ReactNode } from 'react'
import type { EvolucaoPatrimonialIpc, PeriodoIpc, ResumoCarteiraMensalIpc } from '../../../application/ipc-contract'
import { formatarMesAno, formatarMoedaExibicao } from '../format'
import { useIrParaInsight, type Navegar } from '../insights/destino'
import { usePatrimonio } from '../patrimonio/PatrimonioContexto'
import { useValoresOcultos } from '../privacidade'
import { BentoCard } from './BentoGrid'
import { GradeCartoes } from '../painel-layout/GradeCartoes'
import { CATALOGO_PATRIMONIO_VISAO } from '../painel-layout/catalogo'
import { CartaoCoberturaPatrimonio, CartaoInformadoConferencia, CartaoTendencias } from './CartoesPainel'
import { mapaPatrimonio } from './mapa'
import { MapaConcentracao } from './MapaConcentracao'
import { decimalDeCentavos, serieSaldoAtivos } from './tendencias'
import { Selo } from '../comunicacao/Selo'
import { Explicacao } from '../comunicacao/Explicacao'

interface Props {
  periodo: PeriodoIpc
  titular: string | null
  resumo: ResumoCarteiraMensalIpc
  evolucao: EvolucaoPatrimonialIpc | null
}

const semNavegar: Navegar = () => undefined

function useDadosPatrimonio(props: Props | null) {
  const { periodo, titular, resumo, evolucao } = props ?? {}
  const ctx = usePatrimonio()
  const { mascarar } = useValoresOcultos()
  const origem = useMemo(() => ({ tela: 'patrimonio' as const, periodo: periodo ?? null, rotulo: periodo ? `Patrimônio · ${formatarMesAno(periodo)}` : 'Patrimônio' }), [periodo?.ano, periodo?.mes]) // eslint-disable-line react-hooks/exhaustive-deps
  const ir = useIrParaInsight(ctx?.navegar ?? semNavegar, origem)
  const mapa = useMemo(() => resumo ? mapaPatrimonio(resumo, titular ?? null) : null, [resumo, titular])
  const saldo = useMemo(() => (evolucao && periodo && titular === null ? serieSaldoAtivos(evolucao, periodo, 6) : null), [evolucao, periodo, titular])
  return { ctx, mascarar, ir, mapa, saldo }
}

/** Mapa da carteira: só patrimônio INFORMADO (fonte autorizada do recorte). Posição vendida/negativa fica fora do mapa, listada, com a soma reconciliada ao total. */
function MapaCarteira({ props, d, larg, alt }: { props: Props; d: ReturnType<typeof useDadosPatrimonio>; larg?: 2 | 3; alt?: 2 }) {
  const { mapa, mascarar, ir } = d
  if (!mapa) return null
  return (
    <BentoCard testId="mapa-patrimonio" icone="▦" nome="Mapa de concentração" descricao={`patrimônio informado${props.titular ? ` · ${props.titular}` : ''} · área proporcional ao valor`} larg={larg} alt={alt}>
      {mapa.disponivel ? (
        <>
          <MapaConcentracao
            testId="mapa-patrimonio"
            nos={mapa.nos}
            podeFilhos={mapa.nos.some((n) => n.filhos.length > 0)}
            rotuloPai="Classe"
            rotuloFilho="ativo"
            rotuloTotal={`dentro da fonte ${mapa.origem}`}
            mascarar={mascarar}
            aoAbrir={({ pai }) => ir({ tela: 'patrimonio-carteira', periodo: props.periodo, categoria: pai.nome })}
            nota={`fonte ${mapa.origem}`}
          />
          {/* A reconciliação vira uma conta em blocos (mesmos valores, mesma ordem); o bloco "fora do mapa" é tracejado. */}
          <p className="mapa__recon mapa__recon--blocos" style={{ position: 'relative', zIndex: 2 }} data-testid="mapa-patrimonio-reconciliacao">
            <span className="mapa__bloco">No mapa <span className="valor-inteiro">{mascarar(formatarMoedaExibicao(decimalDeCentavos(mapa.noMapaCentavos)))}</span></span>
            {mapa.foraDoMapa.length > 0 && <> <span className="mapa__op">+</span> <span className="mapa__bloco mapa__bloco--fora">fora do mapa <span className="valor-inteiro">{mascarar(formatarMoedaExibicao(decimalDeCentavos(mapa.foraDoMapa.reduce((s, f) => s + f.centavos, 0))))}</span></span></>}
            {' '}<span className="mapa__op">=</span>{' '}
            <span className="mapa__bloco mapa__bloco--total">patrimônio da fonte <span className="valor-inteiro">{mascarar(formatarMoedaExibicao(decimalDeCentavos(mapa.totalFonteCentavos)))}</span></span>
          </p>
          {mapa.foraDoMapa.length > 0 && (
            <div className="mapa__fora" style={{ position: 'relative', zIndex: 2 }} data-testid="mapa-patrimonio-fora">
              <p className="mapa__fora-resumo" data-testid="mapa-patrimonio-fora-resumo">
                Fora do mapa: {mapa.foraDoMapa.length} {mapa.foraDoMapa.length === 1 ? 'posição vendida/negativa' : 'posições vendidas/negativas'}, soma <span className="valor-inteiro">{mascarar(formatarMoedaExibicao(decimalDeCentavos(mapa.foraDoMapa.reduce((s, f) => s + f.centavos, 0))))}</span>. Não é participação positiva.
                <Explicacao rotulo="Por que fica fora do mapa">
                  <p>Posição vendida ou negativa não ocupa área no mapa, mas entra na conta acima para fechar com o patrimônio da fonte.</p>
                </Explicacao>
              </p>
              <details className="mapa__fora-detalhes" data-testid="mapa-patrimonio-fora-detalhes">
                <summary>Ver detalhes</summary>
                <ul className="mapa__fora-lista" data-testid="mapa-patrimonio-fora-lista" tabIndex={0} aria-label="Posições fora do mapa">
                  {mapa.foraDoMapa.map((f, i) => (
                    <li key={`${f.nome}-${i}`}>
                      <span className="mapa__fora-nome">{f.nome}</span>
                      <span className="mapa__fora-valor">{mascarar(formatarMoedaExibicao(decimalDeCentavos(f.centavos)))}</span>
                    </li>
                  ))}
                </ul>
                <p className="mapa__fora-nota">Os percentuais são os da Composição (dentro da fonte): com valor negativo na fonte, uma classe pode passar de 100%.</p>
              </details>
            </div>
          )}
        </>
      ) : (
        <p className="bc__nota" data-testid="mapa-patrimonio-indisponivel">Mapa indisponível: {mapa.motivo}.</p>
      )}
    </BentoCard>
  )
}

export function GradePatrimonio({ cartoes, periodo, titular, resumo, evolucao }: { cartoes: Record<string, ReactNode>; periodo: PeriodoIpc | null; titular: string | null; resumo: ResumoCarteiraMensalIpc | null; evolucao: EvolucaoPatrimonialIpc | null }) {
  const props = periodo && resumo ? { periodo, titular, resumo, evolucao } : null
  const d = useDadosPatrimonio(props)
  const abrirFontes = d.ctx ? { rotulo: 'Fontes e documentos', aoClicar: () => d.ctx?.abrirGaveta('fontes') } : undefined
  return <GradeCartoes catalogo={CATALOGO_PATRIMONIO_VISAO} bloqueado={Boolean(d.ctx?.gaveta)}
    chaveConteudo={JSON.stringify([periodo?.ano, periodo?.mes, titular])} cartoes={{
      ...cartoes,
      'mapa-patrimonio': props && d.mapa ? <MapaCarteira props={props} d={d} /> : null,
      'informado-conferencia': resumo && <CartaoInformadoConferencia resumo={resumo} mascarar={d.mascarar} acao={abrirFontes} />,
      'cobertura-patrimonio': resumo && <CartaoCoberturaPatrimonio resumo={resumo} acao={abrirFontes} />,
      tendencias: d.saldo && <CartaoTendencias mascarar={d.mascarar} series={[{ id: 'saldo', rotulo: 'Saldo da fonte Ativos', serie: d.saldo, nota: <Selo tipo="conceito">variação do saldo, não rentabilidade</Selo> }]} />,
    }} />
}
