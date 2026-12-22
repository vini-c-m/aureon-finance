import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { DespesasPorDiaIpc, EvolucaoPatrimonialIpc, FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import type { ExperienceDefinition } from '../experiences'
import { BentoCard } from '../painel/BentoGrid'
import { decimalDeCentavos } from '../painel/tendencias'
import { useLeituraVisual } from '../calendario/useLeituraVisual'
import { FluxoDoDinheiro } from '../fluxo/FluxoDoDinheiro'
import { MESES_COMPLETOS, formatarMesAno, formatarMoedaExibicao } from '../format'
import { useDecisoesPendentes } from '../home/useDecisoesPendentes'
import { useValoresOcultos } from '../privacidade'
import { ROTULO_TIPO, classificarRetrospectiva, type EstadoRetrospectiva } from './retrospectiva-puro'
import './retrospectiva.css'

interface PropsCartao {
  periodo: PeriodoIpc
  /** `null` enquanto o resumo do mês carrega ou se a leitura falhou. */
  resumo: FinanceiroMensalIpc | null
  navegar: (id: ExperienceDefinition['id']) => void
  larg?: 2 | 3
}

/** Cartão da Home que abre a Retrospectiva (diálogo, sem rota nem menu novo). Sem dados no mês, o botão não existe: nada para mostrar. */
export function CartaoRetrospectiva({ periodo, resumo, navegar, larg }: PropsCartao) {
  const [aberto, setAberto] = useState(false)
  const estado = useMemo(() => (resumo ? classificarRetrospectiva(resumo, new Date()) : null), [resumo])
  const botao = estado && estado.tipo !== 'sem-dados' ? { rotulo: estado.tipo === 'completa' ? 'Ver retrospectiva' : 'Ver prévia', aoClicar: () => setAberto(true) } : undefined
  return (
    <>
      <BentoCard testId="retrospectiva-mes" icone="◷" nome="Retrospectiva do mês" descricao={`${formatarMesAno(periodo)} · resultado, categorias, patrimônio e pendências`} larg={larg} acao={botao}>
        {estado === null ? (
          <p className="bc__nota" data-testid="retrospectiva-carregando">{resumo === null ? 'Carregando…' : ''}</p>
        ) : (
          <>
            <span className={`retro-selo retro-selo--${estado.tipo}`} data-testid="retrospectiva-estado">{ROTULO_TIPO[estado.tipo]}</span>
            <p className="bc__nota">
              {/* Com documento recusado ou sem mês em aberto, a frase não promete que TODAS as fontes cobrem o mês: só as já importadas. */}
              {estado.tipo === 'completa' && ((estado.alertasGerais?.length ?? 0) > 0
                ? 'As fontes já importadas cobrem o mês, mas há documentos aguardando atenção que podem afetá-lo. Isto não significa que todas as pendências foram decididas.'
                : 'Todas as fontes esperadas cobrem o mês. Isto não significa que todas as pendências foram decididas.')}
              {estado.tipo === 'sem-dados' && 'Nenhum documento cobre este mês — não há o que mostrar (isto não é R$ 0,00).'}
              {(estado.tipo === 'previa' || estado.tipo === 'indeterminada') && `Ainda não é a leitura completa: ${estado.motivos.join('; ')}.`}
            </p>
            {(estado.alertasGerais?.length ?? 0) > 0 && (
              <p className="bc__nota" data-testid="retrospectiva-alerta-geral">
                Sem mês identificado: {estado.alertasGerais!.join('; ')}. Pode afetar algum mês; veja em Pendências.
              </p>
            )}
          </>
        )}
      </BentoCard>
      {aberto && resumo && estado && <DialogoRetrospectiva periodo={periodo} resumo={resumo} estado={estado} aoFechar={() => setAberto(false)} navegar={navegar} />}
    </>
  )
}

function useEvolucao(): EvolucaoPatrimonialIpc | null | 'erro' {
  const l = useLeituraVisual<EvolucaoPatrimonialIpc>({ ano: 0, mes: 0 }, typeof window.aureon?.patrimonio?.evolucao === 'function' ? () => window.aureon.patrimonio.evolucao() : undefined)
  return l.estado === 'pronto' ? l.dados : l.estado === 'carregando' ? null : 'erro'
}

function DialogoRetrospectiva({ periodo, resumo, estado, aoFechar, navegar }: { periodo: PeriodoIpc; resumo: FinanceiroMensalIpc; estado: EstadoRetrospectiva; aoFechar: () => void; navegar: PropsCartao['navegar'] }) {
  const { mascarar } = useValoresOcultos()
  const painel = useRef<HTMLDivElement>(null)
  const quemAbriu = useRef<Element | null>(document.activeElement)
  const fecharRef = useRef(aoFechar)
  fecharRef.current = aoFechar
  const [rodada, setRodada] = useState(0)
  const decisoes = useDecisoesPendentes('retrospectiva')
  const evolucao = useEvolucao()
  const dias = useLeituraVisual<DespesasPorDiaIpc>(periodo, typeof window.aureon?.financeiro?.despesasPorDia === 'function' ? (p) => window.aureon.financeiro.despesasPorDia(p) : undefined)
  const previa = estado.tipo !== 'completa'
  const moeda = (decimal: string) => mascarar(formatarMoedaExibicao(decimal))
  const mes = MESES_COMPLETOS[periodo.mes - 1]!.toLowerCase()

  useEffect(() => {
    const casca = document.querySelector('.app-shell')
    casca?.setAttribute('inert', '')
    painel.current?.focus()
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === 'Escape') fecharRef.current()
      if (e.key === 'Tab' && painel.current) {
        const itens = [...painel.current.querySelectorAll<HTMLElement>('button:not([disabled]), select:not([disabled]), summary, [role="button"][tabindex="0"]')]
        if (itens.length === 0) return
        const primeiro = itens[0]!
        const ultimo = itens[itens.length - 1]!
        if (e.shiftKey && (document.activeElement === primeiro || document.activeElement === painel.current)) {
          e.preventDefault()
          ultimo.focus()
        } else if (!e.shiftKey && document.activeElement === ultimo) {
          e.preventDefault()
          primeiro.focus()
        }
      }
    }
    document.addEventListener('keydown', aoTeclar)
    return () => {
      document.removeEventListener('keydown', aoTeclar)
      casca?.removeAttribute('inert')
      const alvo = quemAbriu.current
      if (alvo instanceof HTMLElement && document.contains(alvo)) alvo.focus()
    }
  }, [])

  const topo = resumo.despesasPorCategoria.slice(0, 5)
  const maiorCentavos = Math.max(1, ...topo.map((c) => Math.round(Number(c.valor) * 100)))
  const dia = dias.estado === 'pronto' ? [...dias.dados.dias].sort((a, b) => b.centavos - a.centavos)[0] : undefined
  const pontosPatrimonio = evolucao && evolucao !== 'erro' ? evolucao.series.map((s) => ({ fonte: s.fonte, ponto: s.pontos.find((p) => p.ano === periodo.ano && p.mes === periodo.mes) })).filter((x) => x.ponto && x.ponto.estado === 'ok' && x.ponto.total !== null) : []
  const resultado = resumo.fluxo.resultadoValor
  const tituloId = 'retro-titulo'

  return createPortal(
    <div className="retro" data-testid="retrospectiva">
      <div ref={painel} className="retro__painel" role="dialog" aria-modal="true" aria-labelledby={tituloId} tabIndex={-1}>
        <header className="retro__cab">
          <h2 id={tituloId}>{previa ? 'Prévia' : 'Retrospectiva'} de {mes} de {periodo.ano}</h2>
          <span className={`retro-selo retro-selo--${estado.tipo}`} data-testid="retrospectiva-selo">{ROTULO_TIPO[estado.tipo]}</span>
          <button type="button" className="botao-secundario" data-testid="retrospectiva-repetir" onClick={() => setRodada((n) => n + 1)}>↻ Repetir revelação</button>
          <button type="button" className="botao-secundario" data-testid="retrospectiva-fechar" onClick={aoFechar}>Fechar ✕</button>
        </header>
        <div className="retro__grade" key={rodada}>
          <section className={`retro__cartao retro__cartao--2${previa ? ' retro__cartao--previa' : ''}`} style={{ '--i': 0 } as React.CSSProperties} data-testid="retro-resultado">
            <h3>{previa ? 'Resultado parcial' : 'Resultado do mês'}</h3>
            <p className={`retro__grande${previa ? ' retro__grande--previa' : ''}`}>{moeda(resultado)}</p>
            <p className="bc__nota">
              {previa ? <>Parcial até os documentos disponíveis. <strong>Não é uma leitura completa de {mes}</strong> e pode mudar quando o que falta for importado: {estado.motivos.join('; ')}.</> : 'Entradas − Saídas, calculadas do mesmo jeito que no Resumo de Despesas, com todas as fontes esperadas presentes.'}
            </p>
          </section>
          <section className="retro__cartao" style={{ '--i': 1 } as React.CSSProperties} data-testid="retro-entradas"><h3>Entradas</h3><p className="retro__valor">{moeda(resumo.fluxo.entradasValor)}</p><p className="bc__nota">{resumo.fluxo.entradasQuantidade} lançamentos</p></section>
          <section className="retro__cartao" style={{ '--i': 2 } as React.CSSProperties} data-testid="retro-saidas"><h3>Saídas</h3><p className="retro__valor">{moeda(resumo.fluxo.saidasValor)}</p><p className="bc__nota">{resumo.fluxo.saidasQuantidade} lançamentos</p></section>
          <section className="retro__cartao retro__cartao--2" style={{ '--i': 3 } as React.CSSProperties} data-testid="retro-categorias">
            <h3>Categorias que mais pesaram</h3>
            {topo.length === 0 ? <p className="bc__nota">Sem despesas categorizadas neste mês.</p> : (
              <ul className="retro__lista">
                {topo.map((c) => (
                  <li key={c.categoria}>
                    <span>{c.categoria}</span><b>{moeda(c.valor)}</b>
                    <i className="retro__barra" style={{ width: `${(Math.round(Number(c.valor) * 100) / maiorCentavos) * 100}%` }} />
                  </li>
                ))}
              </ul>
            )}
            <p className="bc__nota" data-testid="retro-comparativo">{!previa && resumo.comparativo.disponivel ? `Comparado a ${formatarMesAno(resumo.comparativo.periodoAnterior)}: resultado ${mascarar(formatarMoedaExibicao(resumo.comparativo.resultadoDeltaValor))}.` : 'Comparativo com o mês anterior indisponível enquanto a leitura não está completa.'}</p>
          </section>
          <section className="retro__cartao retro__cartao--2" style={{ '--i': 4 } as React.CSSProperties} data-testid="retro-patrimonio">
            <h3>Evolução patrimonial</h3>
            {pontosPatrimonio.length === 0 ? <p className="bc__nota">Sem posição documentada em {mes}. O Aureon não estima patrimônio.</p> : (
              <ul className="retro__lista">
                {pontosPatrimonio.map(({ fonte, ponto }) => (
                  <li key={fonte}><span>{fonte}{ponto!.variacao ? ` · variação ${mascarar(formatarMoedaExibicao(ponto!.variacao.valor))}` : ponto!.semVariacao ? ` · ${ponto!.semVariacao.mensagem}` : ''}</span><b>{moeda(ponto!.total!)}</b></li>
                ))}
              </ul>
            )}
            <p className="bc__nota">Só posições dos documentos. A variação mistura mercado, aportes e proventos: não é rentabilidade e nunca soma fontes.</p>
          </section>
          <section className="retro__cartao" style={{ '--i': 5 } as React.CSSProperties} data-testid="retro-destaques">
            <h3>Destaques</h3>
            <ul className="retro__lista">
              <li><span>Dia de maior gasto{previa ? ' (dias com lançamento)' : ''}</span><b data-testid="retro-dia-maior">{dia ? `${dia.data.slice(8)}/${dia.data.slice(5, 7)} · ${mascarar(formatarMoedaExibicao(decimalDeCentavos(dia.centavos)))}` : '—'}</b></li>
              <li><span>Maior despesa</span><b>{resumo.maiorDespesa ? mascarar(formatarMoedaExibicao(resumo.maiorDespesa.valor)) : '—'}</b></li>
            </ul>
          </section>
          <section className="retro__cartao" style={{ '--i': 6 } as React.CSSProperties} data-testid="retro-pendencias">
            <h3>Pendências</h3>
            <p className="retro__valor">{decisoes.estado === 'pronto' ? decisoes.total : '…'}<small> decisões obrigatórias · {decisoes.estado === 'pronto' ? decisoes.paraConferir : '…'} a conferir</small></p>
            {decisoes.incompleto && <p className="bc__nota">Nem todas as pendências puderam ser lidas: isto não significa que não haja outras.</p>}
            <button type="button" className="botao-link" data-testid="retro-abrir-pendencias" onClick={() => { aoFechar(); navegar('pendencias') }}>Abrir a Central de Pendências →</button>
          </section>
          <section className="retro__cartao retro__cartao--2" style={{ '--i': 7 } as React.CSSProperties} data-testid="retro-cobertura">
            <h3>{previa ? 'O que falta para a leitura completa' : 'Cobertura documental'}</h3>
            {previa ? (
              <>
                {estado.documentosAusentes.length > 0 && (
                  <div data-testid="retro-falta-documento">
                    <p className="retro__sub">Falta documento</p>
                    <ul className="retro__lista">{estado.documentosAusentes.map((f) => <li key={f}><span>{f} <small>importe a fatura ou o extrato com lançamentos neste mês</small></span><b aria-hidden="true">⚠</b></li>)}</ul>
                  </div>
                )}
                {estado.emRevisao.length > 0 && (
                  <div data-testid="retro-em-revisao">
                    <p className="retro__sub">Em revisão</p>
                    <ul className="retro__lista">{estado.emRevisao.map((m) => <li key={m}><span>{m}</span><b aria-hidden="true">◔</b></li>)}</ul>
                    <button type="button" className="botao-link" onClick={() => { aoFechar(); navegar('pendencias') }}>Revisar na Central de Pendências →</button>
                  </div>
                )}
                {estado.outros.length > 0 && (
                  <ul className="retro__lista" data-testid="retro-outros">{estado.outros.map((m) => <li key={m}><span>{m}</span><b aria-hidden="true">…</b></li>)}</ul>
                )}
              </>
            ) : <ul className="retro__lista">{(resumo.fontesDoMes?.noMes ?? []).map((f) => <li key={f}><span>{f}</span><b aria-hidden="true">✓</b></li>)}</ul>}
            <p className="bc__nota">{previa ? 'Quando nada faltar e o mês terminar, a retrospectiva passa a “completa”.' : 'Completo = documentos de todas as fontes já importadas para o mês. Não promete que todas as pendências foram decididas.'}</p>
            {!previa && (estado.alertasGerais?.length ?? 0) > 0 && (
              <p className="bc__nota" data-testid="retro-cobertura-recusados">Documentos recusados ou sem mês identificado não entram nesta lista: {estado.alertasGerais!.join('; ')}. Resolva em Pendências.</p>
            )}
          </section>
          <div className="retro__cartao--fluxo" style={{ '--i': 8 } as React.CSSProperties}>
            <FluxoDoDinheiro periodo={periodo} modo="compacto" mesParcial={previa} larg={2} />
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
