import { BotaoPersonalizar } from '../painel-layout/ContextoLayout'
import { useEffect, useState, type ReactNode } from 'react'
import { DOMINIO_DA_FONTE, EVENTO_PENDENCIAS_MUDARAM, useDecisoesPendentes } from '../home/useDecisoesPendentes'
import { FaixaPendenciasBase, type PilulaFaixa } from '../grupo/FaixaPendenciasBase'
import { SeletorMesGrupo } from '../grupo/SeletorMesGrupo'
import { formatarMesAno } from '../format'
import { usePatrimonio } from './PatrimonioContexto'
import { Explicacao } from '../comunicacao/Explicacao'

const plural = (n: number, um: string, varios: string) => (n === 1 ? um : varios)

export type SemanticaMes = 'data-base' | 'rentabilidade' | 'proventos'

/**
 * Linha de semântica do mês: o mês é um só para o grupo, mas cada aba diz o que ele significa. Só texto; nenhum número.
 */
export function SemanticaDoMes({ tipo }: { tipo: SemanticaMes }) {
  const p = usePatrimonio()
  if (!p || !p.mes) return null
  const fim = new Date(p.mes.ano, p.mes.mes, 0).toLocaleDateString('pt-BR')
  return (
    <div className="pat-semantica" data-testid="patrimonio-semantica" data-tipo={tipo}>
      {tipo === 'proventos' ? (
        <>
          <span className="sem-tag sem-tag--rec">recebimento</span>
          <span>Proventos pelo dia do crédito em conta</span>
          <span className="sem-tag sem-tag--real">realização</span>
          <span>Resultado pelo dia em que a operação foi encerrada</span>
        </>
      ) : tipo === 'rentabilidade' ? (
        <>
          <span className="sem-tag">data-base</span>
          <span>Retorno publicado pela fonte para {formatarMesAno(p.mes).toLowerCase()} · ganho sobre custo até a data-base do documento</span>
        </>
      ) : (
        <>
          <span className="sem-tag">data-base</span>
          <span>Posições até {fim} + posições sem data no documento</span>
          <Explicacao rotulo="O que entra na data-base">
            <p>
              Entram as posições de {formatarMesAno(p.mes).toLowerCase()} (até {fim}) e as posições de documentos sem data por posição (como Ativos e BTG
              Ações/Renda Fixa sem mês declarado), que aparecem em qualquer data-base.
            </p>
          </Explicacao>
        </>
      )}
    </div>
  )
}

/**
 * Linha de contexto + faixa de pendências de Patrimônio (uma linha em repouso). À esquerda só o que "precisa de você" no domínio Patrimônio — a mesma contagem do selo — e à
 * direita, "para conferir": ativos sem classificação, movimentos da Conta BTG e proventos a qualificar. Cada um abre a gaveta com o componente real.
 */
export function FaixaPatrimonio({ children, comVoltar = false }: { children?: ReactNode; comVoltar?: boolean }) {
  const p = usePatrimonio()
  const [versaoLocal, setVersaoLocal] = useState(0)
  const decisoes = useDecisoesPendentes(`${p?.versao ?? 0}:${versaoLocal}`)
  useEffect(() => {
    const reler = () => setVersaoLocal((n) => n + 1)
    window.addEventListener(EVENTO_PENDENCIAS_MUDARAM, reler)
    return () => window.removeEventListener(EVENTO_PENDENCIAS_MUDARAM, reler)
  }, [])
  if (!p) return null
  const doDominio = decisoes.decisoes.filter((x) => DOMINIO_DA_FONTE[x.fonte] === 'patrimonio')
  const precisa = doDominio.filter((x) => x.nivel === 'precisa-de-voce')
  const qtd = (fonte: string) => doDominio.filter((x) => x.fonte === fonte).reduce((s, x) => s + x.quantidade, 0)
  const pilulas: PilulaFaixa[] = [
    { chave: 'semclass', quantidade: qtd('ativosSemClassificacao'), texto: (n) => plural(n, 'ativo sem classificação', 'ativos sem classificação'), aoClicar: () => p.abrirGaveta('semclass') },
    { chave: 'btg', quantidade: qtd('fluxosContaBtg'), texto: (n) => plural(n, 'movimento da Conta BTG', 'movimentos da Conta BTG'), aoClicar: () => p.abrirGaveta('btg') },
    { chave: 'jcp', quantidade: qtd('rendaPendenteQualificacao'), texto: (n) => plural(n, 'provento a qualificar', 'proventos a qualificar'), aoClicar: () => p.abrirGaveta('jcp') }
  ]
  // Mês de documento pendente abre direto o formulário, mesmo com carteira sem titular (o titular é decidido depois, com o mês já conhecido); com qualquer outra decisão, a seção completa de Pendências.
  const soCompetencia = precisa.some((x) => x.fonte === 'competencia') && precisa.every((x) => x.fonte === 'competencia' || x.fonte === 'ativosSemTitular')
  return (
    <>
      <div className="desp-contexto" data-testid="patrimonio-contexto">
        {children}
        <button type="button" className="botao-link" data-testid="patrimonio-fontes-documentos" onClick={() => p.abrirGaveta('fontes')}>
          Fontes e documentos
        </button>
        {comVoltar && p.retorno && (
          <button type="button" className="botao-link" data-testid="patrimonio-voltar-visao" onClick={() => p.navegar('patrimonio')}>
            ← Voltar à Visão geral
          </button>
        )}
      </div>
      <FaixaPendenciasBase decisoes={decisoes} precisa={precisa} rotuloModulo="Patrimônio" pilulas={pilulas} onAbrirPendencias={() => p.abrirGaveta(soCompetencia ? 'competencia' : 'pendencias')} />
    </>
  )
}

/** Lado direito da barra de abas de Patrimônio: "?" e o mês único, com o rótulo do que ele significa na aba ativa. */
export function ControlesPatrimonio({ abaAtiva }: { abaAtiva: string }) {
  const p = usePatrimonio()
  if (!p) return null
  return (
    <div className="app-abas__controles">
      {abaAtiva === "patrimonio" && <BotaoPersonalizar tela="patrimonio/visao-geral" />}
      {abaAtiva === "patrimonio-proventos" && <BotaoPersonalizar tela="patrimonio/proventos" />}
      <button type="button" className="ajuda-conceitos__icone ajuda-conceitos__botao" data-testid="patrimonio-ajuda" aria-label="Ajuda: o que cada leitura mede" title="O que cada leitura mede" onClick={() => p.abrirGaveta('ajuda')}>
        ?
      </button>
      <SeletorMesGrupoPatrimonio rotulo={abaAtiva === 'patrimonio-proventos' ? 'Mês' : 'Data-base'} />
    </div>
  )
}

function SeletorMesGrupoPatrimonio({ rotulo }: { rotulo: string }) {
  const p = usePatrimonio()
  if (!p) return null
  return <SeletorMesGrupo meses={p.meses} mes={p.mes} onSelecionar={p.setMes} prefixoTestId="patrimonio" rotulo={rotulo} />
}
