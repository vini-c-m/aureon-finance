import { ValorContagemMoeda } from '../animacoes/ValorContagem'
import { useEffect, useMemo, useState } from 'react'
import { AvisoSuspensaoBtg } from '../AvisoSuspensaoBtg'
import type { FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { chaveMes } from '../analise/selecoes'
import { formatarMesAno, formatarMoedaExibicao } from '../format'
import { FontesDoMes } from '../financeiro/FontesDoMes'
import { criarLeitorMensal } from '../financeiro/leituras-mensais'
import { escolherMesPelasLeituras } from '../financeiro/mes-padrao'
import { GraficoFluxoMensal, temValores, valoresDoMes, type LeituraMensal } from '../charts/GraficoFluxoMensal'

/**
 * Fluxo financeiro (contexto 2 da Home V3-C.1). Fonte canônica: `financeiro.resumoMensal(periodo)` — a mesma do
 * Financeiro, com `estadoMensal` — nunca soma no renderer nem uma segunda semântica de fluxo. Entradas ≠ receitas
 * e Saídas ≠ despesas: é o fluxo OBSERVADO (sem pagamentos de fatura, transferências próprias e
 * aportes/resgates; estornos contam como Entrada). Mês parcial/indeterminado/sem cobertura nunca é apresentado como valor confirmado nem como zero.
 */

const MESES_VISIVEIS = 6
const ROTULO_FLUXO_OBSERVADO = 'Fluxo observado nos documentos, sem pagamentos de fatura, transferências entre contas próprias e aportes/resgates. Estornos contam como Entrada.'

export function HomeFluxo({
  periodos,
  erroMeses,
  comprasSemCompetencia,
  movimentacoesConfirmadas,
  mascarar,
  ler: lerExterno,
  onMesChange,
  mesInicial
}: {
  periodos: PeriodoIpc[]
  erroMeses: boolean
  comprasSemCompetencia: number
  movimentacoesConfirmadas: number
  mascarar: (t: string) => string
  /** Leitor mensal compartilhado com a faixa de Insights (mesma leitura, com cache). Sem ele, o gráfico cria o seu. */
  ler?: (p: PeriodoIpc) => Promise<FinanceiroMensalIpc>
  /** Avisa qual mês está escolhido no gráfico (a faixa de Insights da Home segue este mês). */
  onMesChange?: (p: PeriodoIpc | null) => void
  /** Mês a restaurar ao voltar de um destaque. */
  mesInicial?: PeriodoIpc | null
}) {
  const visiveis = useMemo(() => periodos.slice(-MESES_VISIVEIS), [periodos])
  const lerInterno = useMemo(() => criarLeitorMensal((p) => window.aureon.financeiro.resumoMensal(p)), [])
  const ler = lerExterno ?? lerInterno
  const [leituras, setLeituras] = useState<Record<string, LeituraMensal>>({})
  const [selecionado, setSelecionado] = useState<string | null>(mesInicial ? chaveMes(mesInicial) : null)

  useEffect(() => {
    let cancelado = false
    setLeituras({})
    for (const p of visiveis) {
      void ler(p)
        .then((r) => !cancelado && setLeituras((a) => ({ ...a, [chaveMes(p)]: r })))
        .catch(() => !cancelado && setLeituras((a) => ({ ...a, [chaveMes(p)]: 'erro' })))
    }
    return () => {
      cancelado = true
    }
  }, [visiveis, ler])

  const n = visiveis.length
  // Mês restaurado que já saiu da janela dos 6 mais recentes volta ao mais recente (nunca fica sem mês escolhido).
  // Sem mês escolhido, a Home abre no último mês COMPLETO entre os visíveis — a MESMA regra e os mesmos meses de Despesas. Enquanto faltar a leitura de
  // um mês mais recente, nenhum mês é mostrado como escolhido ("Carregando…"): nada de mostrar um e "pular" para outro. Sem nenhum completo, o último "Disponível" e, por
  // fim, o mais recente.
  const padrao = useMemo(() => {
    const maisRecentesPrimeiro = [...visiveis].reverse().map((periodo) => ({ periodo, leitura: leituras[chaveMes(periodo)] }))
    const escolha = escolherMesPelasLeituras(maisRecentesPrimeiro, new Date())
    return escolha ? chaveMes(escolha.periodo) : null
  }, [visiveis, leituras])
  const ativo = selecionado && visiveis.some((p) => chaveMes(p) === selecionado) ? selecionado : padrao
  const iAtivo = visiveis.findIndex((p) => chaveMes(p) === ativo)
  const periodoAtivo = iAtivo >= 0 ? visiveis[iAtivo]! : null
  useEffect(() => {
    onMesChange?.(periodoAtivo)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ativo])
  const nomeMes = (p: PeriodoIpc) => formatarMesAno(p)
  const textoValor = (v: string | null) => (v === null ? '—' : mascarar(formatarMoedaExibicao(v)))
  const resumoSel = iAtivo >= 0 ? valoresDoMes(leituras[chaveMes(visiveis[iAtivo]!)]) : null

  return (
    <section className="home3__bl home3-fluxo" aria-label="Fluxo financeiro" data-testid="home-fluxo">
      <div className="home3__gh">
        <h3>Fluxo financeiro</h3>
        <span className="home3__leg">
          <i className="home3__sq home3__sq--e" />Entradas
          <i className="home3__sq home3__sq--s" />Saídas
        </span>
      </div>

      {n === 0 ? (
        <p className="home3__vazio" data-testid="home-fluxo-sem-meses">
          {erroMeses ? 'Lista de meses indisponível ou parcial — isto não é zero.' : 'Nenhum mês com leitura mensal ainda.'}
          {movimentacoesConfirmadas > 0 &&
            ` Há ${movimentacoesConfirmadas} ${movimentacoesConfirmadas === 1 ? 'movimentação confirmada' : 'movimentações confirmadas'} sem mês definido — isto não significa ausência de movimentações.`}
        </p>
      ) : (
        <>
          <div className="home3-fluxo__res" data-testid="home-fluxo-resumo">
            <div className="home3-fluxo__mes">
              {iAtivo >= 0 ? nomeMes(visiveis[iAtivo]!) : ''}
              {resumoSel && resumoSel.e === 'Parcial' && <span className="home3__marca"> · parcial</span>}
            </div>
            {(() => {
              const l = iAtivo >= 0 ? leituras[chaveMes(visiveis[iAtivo]!)] : undefined
              return l && l !== 'erro' ? <><FontesDoMes fontes={l.fontesDoMes} testId="home-fluxo-fontes-do-mes" /><AvisoSuspensaoBtg cobertura={l.coberturaBtg} /></> : null
            })()}
            {resumoSel && temValores(resumoSel.e) ? (
              <div className="home3-fluxo__vals">
                <div>
                  <span className="home3__rot">Entradas observadas</span>
                  <b className="home3__num home3__num--ent" data-testid="home-fluxo-entradas"><ValorContagemMoeda decimal={resumoSel.entradas} texto={textoValor(resumoSel.entradas)} animar={resumoSel.e === 'Disponível'} /></b>
                  {(() => {
                    const l = iAtivo >= 0 ? leituras[chaveMes(visiveis[iAtivo]!)] : undefined
                    const e = l && l !== 'erro' ? l.fluxo.estornos : undefined
                    return e && e.quantidade > 0 ? <span className="home3__mut" data-testid="home-fluxo-estornos"> · inclui {textoValor(e.valor)} de estornos e devoluções</span> : null
                  })()}
                </div>
                <div>
                  <span className="home3__rot">Saídas observadas</span>
                  <b className="home3__num" data-testid="home-fluxo-saidas"><ValorContagemMoeda decimal={resumoSel.saidas} texto={textoValor(resumoSel.saidas)} animar={resumoSel.e === 'Disponível'} /></b>
                </div>
                {resumoSel.entradasSemFinalidade && resumoSel.entradasSemFinalidade.quantidade > 0 && (
                  <div data-testid="home-fluxo-entradas-sem-finalidade">
                    <span className="home3__rot">Entradas sem finalidade identificada</span>
                    <b className="home3__num">{textoValor(resumoSel.entradasSemFinalidade.valor)}</b>
                    <span className="home3__mut"> · {resumoSel.entradasSemFinalidade.quantidade} PIX/TED, já incluídos nas entradas</span>
                  </div>
                )}
                {resumoSel.saidasSemFinalidade && resumoSel.saidasSemFinalidade.quantidade > 0 && (
                  <div data-testid="home-fluxo-saidas-sem-finalidade">
                    <span className="home3__rot">Saídas sem finalidade identificada</span>
                    <b className="home3__num">{textoValor(resumoSel.saidasSemFinalidade.valor)}</b>
                    <span className="home3__mut"> · {resumoSel.saidasSemFinalidade.quantidade} PIX/TED, já incluídos nas saídas</span>
                  </div>
                )}
              </div>
            ) : (
              <div className="home3-fluxo__vals">
                <b className="home3__mut" data-testid="home-fluxo-estado-sel">
                  {resumoSel === null || resumoSel.e === 'Carregando…' ? 'Carregando…' : `${resumoSel.e} — não é zero`}
                </b>
              </div>
            )}
          </div>

          <GraficoFluxoMensal
            periodos={visiveis}
            periodosContexto={periodos}
            leituras={leituras}
            ativo={ativo}
            aoSelecionar={(p) => setSelecionado(chaveMes(p))}
            mascarar={mascarar}
            idMes={(chave) => `home-fluxo-mes-${chave}`}
          />

          <details className="home3-fluxo__escopo" data-testid="home-fluxo-escopo">
            <summary>O que este fluxo inclui</summary>
            <p>
              {ROTULO_FLUXO_OBSERVADO} Entradas não são receitas e saídas não são despesas classificadas. Os meses seguem o mês
              autorizada, não a data da compra.
              {periodos.length > n && ` Mostrando os ${n} meses mais recentes de ${periodos.length}.`}
              {erroMeses && ' Lista de meses indisponível ou parcial — um mês ausente não é zero.'}
            </p>
          </details>
        </>
      )}
      {comprasSemCompetencia > 0 && (
        <p className="home3__nota" data-testid="home-fluxo-sem-competencia">
          {comprasSemCompetencia} {comprasSemCompetencia === 1 ? 'compra documental' : 'compras documentais'} sem mês definido ficam fora de qualquer mês —
          isto não significa ausência de movimentações.
        </p>
      )}
    </section>
  )
}
