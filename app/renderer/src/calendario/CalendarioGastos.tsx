import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { DespesasPorDiaIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { BentoCard } from '../painel/BentoGrid'
import { decimalDeCentavos } from '../painel/tendencias'
import { MESES_COMPLETOS, formatarMesAno, formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { ROTULO_ESTADO, SEM_FILTRO, categoriasDoCalendario, fontesDoCalendario, foraFiltrado, itensFiltrados, montarGrade, type CelulaDia, type FiltroCalendario } from './calendario-puro'
import { ForaDoCalendario } from './ForaDoCalendario'
import { useLeituraVisual } from './useLeituraVisual'
import './calendario.css'

const SEMANA = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']

function curto(centavos: number): string {
  return centavos >= 100000 ? `${(centavos / 100000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil` : Math.round(centavos / 100).toLocaleString('pt-BR')
}

interface Props {
  periodo: PeriodoIpc
  /** `completo` (Despesas): filtros, valores nas células e gaveta do dia. `compacto` (Home): só a grade; clicar abre o completo. */
  modo: 'completo' | 'compacto'
  /** Releitura quando algo muda por trás (decisão, fatura excluída). */
  versao?: number
  /** `true` enquanto o resumo do mês diz que há fonte/vigência pendente: o aviso de parcial aparece junto (vem do estado já existente, nunca interpretado). */
  mesParcial?: boolean
  aoAbrirMes?: () => void
  aoVerMovimentacoes?: () => void
  larg?: 2 | 3
  alt?: 2
}

/**
 * Calendário de gastos. Apresenta o read-model `despesasPorDia`: intensidade = despesas de consumo do dia. Dia sem lançamento NÃO é "sem despesa": nenhuma fonte de
 * Despesas declara período por dia, então a cobertura do dia não é comprovada. Respeita "Ocultar valores" (números mascarados, forma mantida) e movimento reduzido (sem transição).
 */
export function CalendarioGastos({ periodo, modo, versao = 0, mesParcial = false, aoAbrirMes, aoVerMovimentacoes, larg, alt }: Props) {
  const leitura = useLeituraVisual<DespesasPorDiaIpc>(periodo, typeof window.aureon?.financeiro?.despesasPorDia === 'function' ? (p) => window.aureon.financeiro.despesasPorDia(p) : undefined, versao)
  return (
    <BentoCard testId="calendario-gastos" icone="▦" nome="Calendário de gastos" descricao={`${formatarMesAno(periodo)} · despesas de consumo por dia`} larg={larg} alt={alt} acao={modo === 'compacto' && aoAbrirMes ? { rotulo: 'Abrir em Despesas', aoClicar: aoAbrirMes } : undefined}>
      {leitura.estado === 'carregando' ? (
        <p className="bc__nota" data-testid="calendario-carregando">Carregando…</p>
      ) : leitura.estado !== 'pronto' ? (
        <p className="bc__nota" data-testid="calendario-indisponivel">Calendário indisponível agora. Isto não significa que não houve despesas.</p>
      ) : (
        <Corpo dados={leitura.dados} modo={modo} mesParcial={mesParcial} aoVerMovimentacoes={aoVerMovimentacoes} aoAbrirMes={aoAbrirMes} />
      )}
    </BentoCard>
  )
}

function Corpo({ dados, modo, mesParcial, aoVerMovimentacoes, aoAbrirMes }: { dados: DespesasPorDiaIpc; modo: 'completo' | 'compacto'; mesParcial: boolean; aoVerMovimentacoes?: () => void; aoAbrirMes?: () => void }) {
  const mesNome = MESES_COMPLETOS[dados.periodo.mes - 1]!.toLowerCase()
  const { ocultarValores, mascarar } = useValoresOcultos()
  const [filtro, setFiltro] = useState<FiltroCalendario>(SEM_FILTRO)
  const [selecionado, setSelecionado] = useState<number | null>(null)
  const grade = useMemo(() => montarGrade(dados, filtro, new Date()), [dados, filtro])
  const grid = useRef<HTMLDivElement>(null)
  const completo = modo === 'completo'
  const moeda = (c: number) => mascarar(formatarMoedaExibicao(decimalDeCentavos(c)))
  const cel = selecionado === null ? null : (grade.celulas.find((c) => c.dia === selecionado) ?? null)
  const foco = selecionado ?? grade.celulas.find((c) => c.estado !== 'futuro')?.dia ?? 1
  const fontesAusentes = dados.fontes.ausentesNoMes
  const categorias = categoriasDoCalendario(dados)
  const fontes = fontesDoCalendario(dados)
  const filtroAtivo = filtro.categoria !== null || filtro.fonte !== null
  const fora = useMemo(() => foraFiltrado(dados.foraDoCalendario.motivos, filtro), [dados, filtro])
  const dentro = { quantidade: grade.celulas.reduce((n, c) => n + c.quantidade, 0), centavos: grade.totalCentavos }

  const rotuloDia = (c: CelulaDia) =>
    `${c.dia} de ${mesNome}: ${c.estado === 'com-lancamento' ? (ocultarValores ? 'com lançamento, valor oculto' : `${moeda(c.centavos)} em despesas`) : ROTULO_ESTADO[c.estado]}`

  const aoTeclar = (e: KeyboardEvent<HTMLDivElement>) => {
    const passos: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
    const passo = passos[e.key]
    const atual = (e.target as HTMLElement).closest<HTMLElement>('[data-dia]')
    if (passo === undefined || !atual) return
    e.preventDefault()
    const alvo = grid.current?.querySelector<HTMLElement>(`[data-dia="${Number(atual.dataset['dia']) + passo}"]:not([disabled])`)
    alvo?.focus()
  }

  return (
    <div className={`cal cal--${modo}`} data-testid="calendario-corpo">
      {completo && (
        <div className="cal__filtros">
          <label>
            Categoria
            <select data-testid="calendario-filtro-categoria" value={filtro.categoria ?? ''} onChange={(e) => setFiltro({ ...filtro, categoria: e.target.value || null })}>
              <option value="">Todas</option>
              {categorias.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label>
            Fonte
            <select data-testid="calendario-filtro-fonte" value={filtro.fonte ?? ''} onChange={(e) => setFiltro({ ...filtro, fonte: e.target.value || null })}>
              <option value="">Todas</option>
              {fontes.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </label>
        </div>
      )}
      <div className="cal__grade" role="group" aria-label={`Despesas por dia, ${formatarMesAno(dados.periodo)}`} ref={grid} onKeyDown={aoTeclar} data-testid="calendario-grade">
        {SEMANA.map((s) => <span key={s} className="cal__sem" aria-hidden="true">{completo ? s : s[0]}</span>)}
        {Array.from({ length: grade.deslocamento }, (_, i) => <span key={`v${i}`} aria-hidden="true" />)}
        {grade.celulas.map((c) => (
          <button
            key={c.dia}
            type="button"
            className={`cal__dia cal__dia--${c.estado} cal__n${c.nivel}`}
            data-testid={`calendario-dia-${c.dia}`}
            data-dia={c.dia}
            data-estado={c.estado}
            data-nivel={c.nivel}
            disabled={c.estado === 'futuro'}
            tabIndex={c.dia === foco ? 0 : -1}
            aria-pressed={completo ? selecionado === c.dia : undefined}
            aria-label={rotuloDia(c)}
            title={rotuloDia(c)}
            onClick={() => (completo ? setSelecionado(selecionado === c.dia ? null : c.dia) : aoAbrirMes?.())}
          >
            <span className="cal__n">{c.dia}</span>
            {completo && c.estado === 'com-lancamento' && !ocultarValores && <span className="cal__v">{curto(c.centavos)}</span>}
            {completo && c.estado === 'sem-lancamento' && <span className="cal__v cal__v--fraco" aria-hidden="true">—</span>}
          </button>
        ))}
      </div>
      <ul className="cal__leg" aria-label="Legenda">
        <li><i className="cal__amostra cal__n3" />com lançamento (mais escuro = mais gasto)</li>
        <li><i className="cal__amostra cal__dia--sem-lancamento" />sem lançamento: cobertura do dia não comprovada</li>
        <li><i className="cal__amostra cal__dia--sem-cobertura" />sem cobertura: nenhum documento no mês</li>
        <li><i className="cal__amostra cal__dia--futuro" />futuro</li>
      </ul>
      <p className="bc__nota" data-testid="calendario-nota">
        {dados.temCobertura ? (
          <>
            Total no calendário: <strong data-testid="calendario-total">{moeda(grade.totalCentavos)}</strong>
            {filtroAtivo ? ' (filtro ativo)' : dados.foraDoCalendario.quantidade > 0 ? (completo ? ' — o restante do consumo do mês está em “Fora do calendário”, abaixo' : ` · fora do calendário: ${moeda(dados.foraDoCalendario.centavos)} (${dados.foraDoCalendario.quantidade})`) : ' — fecha com “Despesas por categoria”'}.
          </>
        ) : (
          'Nenhum documento cobre este mês. Isto não significa R$ 0,00 de despesa.'
        )}
        {(mesParcial || fontesAusentes.length > 0) && dados.temCobertura && (
          <span data-testid="calendario-aviso-parcial"> Mês parcial{fontesAusentes.length > 0 ? ` (sem documento de: ${fontesAusentes.join(', ')})` : ''}: valores podem estar incompletos.</span>
        )}
        {dados.semFinalidade.quantidade > 0 && completo && <span> PIX/TED sem finalidade (<span className="valor-inteiro">{moeda(dados.semFinalidade.centavos)}</span>) ficam fora do calendário.</span>}
      </p>
      {completo && dados.temCobertura && <ForaDoCalendario dados={dados} dentro={dentro} fora={fora} filtroAtivo={filtroAtivo} moeda={moeda} />}
      {completo && (
        <div className="cal__detalhe" data-testid="calendario-detalhe" aria-live="polite">
          {cel === null ? (
            <p className="bc__nota">Clique em um dia para ver as movimentações dele.</p>
          ) : (
            <>
              <h4>{cel.dia} de {mesNome} — {ROTULO_ESTADO[cel.estado]}</h4>
              {cel.estado === 'sem-cobertura' && <p className="bc__nota">Não há documento neste mês: não é possível dizer se houve despesa.</p>}
              {cel.estado === 'sem-lancamento' && <p className="bc__nota">Nenhum lançamento de consumo nos documentos importados{filtroAtivo ? ' para este filtro' : ''}. Pode haver gasto em um documento ainda não importado.</p>}
              {cel.estado === 'com-lancamento' && (
                <>
                  <p><strong>{moeda(cel.centavos)}</strong> em {cel.quantidade} {cel.quantidade === 1 ? 'lançamento' : 'lançamentos'}</p>
                  <ul className="cal__itens">
                    {itensFiltrados(dados.dias.find((d) => d.data === cel.data)?.itens ?? [], filtro).map((i, k) => (
                      <li key={k}><span>{i.descricao}<small>{i.categoria}{i.subcategoria ? ` › ${i.subcategoria}` : ''}{i.fonte ? ` · ${i.fonte}` : ''}</small></span><b>{moeda(i.centavos)}</b></li>
                    ))}
                  </ul>
                </>
              )}
              {aoVerMovimentacoes && <button type="button" className="botao-link" data-testid="calendario-ver-movimentacoes" onClick={aoVerMovimentacoes}>Ver as movimentações do mês →</button>}
            </>
          )}
        </div>
      )}
    </div>
  )
}
