import { useMemo, useState, type KeyboardEvent } from 'react'
import type { FluxoDoDinheiroIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { BentoCard } from '../painel/BentoGrid'
import { decimalDeCentavos } from '../painel/tendencias'
import { formatarMesAno, formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { useLeituraVisual } from '../calendario/useLeituraVisual'
import { ROTULO_EXCLUSAO, montarSankey, type NoSankey } from './sankey-puro'
import './fluxo.css'
import { Explicacao } from '../comunicacao/Explicacao'

const pct = (parte: number, todo: number) => (todo > 0 ? `${Math.round((parte / todo) * 100)}%` : '—')
const cortar = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)

const EXPLICACAO: Record<string, string> = {
  'o:salario': 'Entradas reconhecidas como salário por regra determinística.',
  'o:estornos': 'Estornos e devoluções identificados: contam como Entrada no mês deles, sem abater a compra e sem virar salário ou rendimento.',
  'o:demais-entradas': 'Outras entradas com origem identificada (por exemplo, reembolsos). Inclui o que já está nas Entradas do mês; nada é somado à parte.',
  'o:entradas-sem-finalidade': 'PIX/TED recebidos sem finalidade identificada. Entram no total de Entradas, mas não viram receita identificada.',
  diferenca: 'Saídas acima das entradas do período coberto. É só a conta aritmética, não uma origem comprovada: pode ser saldo anterior ou entrada ainda sem documento.',
  'd:saidas-sem-finalidade': 'PIX/TED enviados sem finalidade identificada: contam como saída, mas nunca como despesa de consumo.',
  'd:saidas-sem-categoria': 'Saídas do mês que ainda não têm categoria. Continuam nas Saídas; nada é inferido.',
  resultado: 'Entradas − Saídas quando positivo. Não é economia nem investimento: é só o saldo do fluxo do mês.'
}

interface Props {
  periodo: PeriodoIpc
  modo: 'completo' | 'compacto'
  versao?: number
  mesParcial?: boolean
  aoAbrirMes?: () => void
  larg?: 2 | 3
  alt?: 2
}

/**
 * Fluxo do dinheiro: AGREGADO do mês — de onde vieram as entradas e como as saídas se distribuem. Não liga nenhuma entrada a nenhuma despesa. Transferências próprias
 * pagamento de fatura, aportes e resgates ficam fora das faixas (só listados). Estornos são uma origem própria das Entradas. Respeita "Ocultar valores" (números mascarados, forma mantida) e movimento reduzido.
 */
export function FluxoDoDinheiro({ periodo, modo, versao = 0, mesParcial = false, aoAbrirMes, larg, alt }: Props) {
  const leitura = useLeituraVisual<FluxoDoDinheiroIpc>(periodo, typeof window.aureon?.financeiro?.fluxoDoDinheiro === 'function' ? (p) => window.aureon.financeiro.fluxoDoDinheiro(p) : undefined, versao)
  return (
    <BentoCard testId="fluxo-dinheiro" icone="⇉" nome="Fluxo do dinheiro" descricao={`${formatarMesAno(periodo)} · agregado do mês, não rastreia o dinheiro`} larg={larg} alt={alt} acao={modo === 'compacto' && aoAbrirMes ? { rotulo: 'Abrir em Despesas', aoClicar: aoAbrirMes } : undefined}>
      {leitura.estado === 'carregando' ? (
        <p className="bc__nota" data-testid="fluxo-carregando">Carregando…</p>
      ) : leitura.estado !== 'pronto' ? (
        <p className="bc__nota" data-testid="fluxo-indisponivel">Fluxo indisponível agora. Isto não significa que não houve movimentações.</p>
      ) : (
        <Corpo dados={leitura.dados} modo={modo} mesParcial={mesParcial} />
      )}
    </BentoCard>
  )
}

function Corpo({ dados, modo, mesParcial }: { dados: FluxoDoDinheiroIpc; modo: 'completo' | 'compacto'; mesParcial: boolean }) {
  const { ocultarValores, mascarar } = useValoresOcultos()
  const [selecionado, setSelecionado] = useState<string | null>(null)
  const [sobre, setSobre] = useState<string | null>(null)
  const sankey = useMemo(() => montarSankey(dados), [dados])
  const completo = modo === 'completo'
  const moeda = (c: number) => mascarar(formatarMoedaExibicao(decimalDeCentavos(c)))
  const ativo = sobre ?? selecionado

  if (!dados.temCobertura) return <p className="bc__nota" data-testid="fluxo-sem-dados">Nenhum documento cobre este mês: o fluxo não pode ser montado. Isto não significa R$ 0,00.</p>
  if (dados.entradasCentavos === 0 && dados.saidasCentavos === 0) return <p className="bc__nota" data-testid="fluxo-vazio">Sem entradas nem saídas no fluxo deste mês.</p>
  if (!sankey) return <p className="bc__nota" data-testid="fluxo-nao-fecha">Fluxo indisponível: os valores do mês não fecham em centavos. Nada foi estimado.</p>

  const g = sankey.geometria
  const noAtivo = ativo === null ? null : (ativo === 'centro' ? null : (sankey.nos.find((n) => n.id === ativo) ?? null))
  const relacionado = (id: string) => ativo === null || ativo === 'centro' || ativo === id
  const aria = (n: NoSankey) => `${n.rotulo}: ${ocultarValores ? 'valor oculto' : moeda(n.centavos)}, ${pct(n.centavos, sankey.totalCentavos)} do fluxo do mês`
  const alternar = (id: string) => setSelecionado(selecionado === id ? null : id)
  const aoTeclar = (e: KeyboardEvent, id: string) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      alternar(id)
    }
  }
  const rotuloNo = (n: NoSankey, lado: 'e' | 'd') => {
    const mostrarValor = completo && n.h >= 24
    const x = lado === 'e' ? n.x - 8 : n.x + g.largNo + 8
    const anchor = lado === 'e' ? 'end' : 'start'
    const yMeio = n.y + n.h / 2
    if (n.h < (completo ? 11 : 13)) return null
    return (
      <>
        <text className="fx__rotulo" x={x} y={yMeio + (mostrarValor ? -2 : 4)} textAnchor={anchor}>{cortar(n.rotulo, completo ? 24 : 16)}</text>
        {mostrarValor && <text className="fx__valor" x={x} y={yMeio + 12} textAnchor={anchor}>{moeda(n.centavos)} · {pct(n.centavos, sankey.totalCentavos)}</text>}
      </>
    )
  }

  return (
    <div className={`fx fx--${modo}`} data-testid="fluxo-corpo">
      {(mesParcial || dados.fontes.ausentesNoMes.length > 0) && (
        <p className="bc__nota fx__aviso" data-testid="fluxo-aviso-parcial">Fluxo parcial{dados.fontes.ausentesNoMes.length > 0 ? ` (sem documento de: ${dados.fontes.ausentesNoMes.join(', ')})` : ''}: as faixas refletem só os documentos disponíveis.</p>
      )}
      <svg className="fx__svg" viewBox={`0 0 ${g.W} ${g.H}`} role="group" aria-label={`Fluxo do dinheiro de ${formatarMesAno(dados.periodo)}: agregado mensal de origens e destinos, sem ligar uma entrada a uma despesa`} data-testid="fluxo-svg">
        {sankey.faixas.map((f) => (
          <path key={f.noId} className={`fx__faixa${relacionado(f.noId) ? '' : ' fx__faixa--apagada'}`} d={f.d} stroke={f.cor} strokeWidth={f.largura} strokeDasharray={f.tracejada ? '7 5' : undefined} fill="none" data-testid={`fluxo-faixa-${f.noId}`} data-largura={f.largura.toFixed(3)} />
        ))}
        {sankey.nos.map((n) => (
          <g
            key={n.id}
            className={`fx__no${relacionado(n.id) ? '' : ' fx__no--apagado'}${selecionado === n.id ? ' fx__no--sel' : ''}`}
            role="button"
            tabIndex={0}
            aria-pressed={selecionado === n.id}
            aria-label={aria(n)}
            data-testid={`fluxo-no-${n.id}`}
            onClick={() => alternar(n.id)}
            onKeyDown={(e) => aoTeclar(e, n.id)}
            onMouseEnter={() => setSobre(n.id)}
            onMouseLeave={() => setSobre(null)}
            onFocus={() => setSobre(n.id)}
            onBlur={() => setSobre(null)}
          >
            <rect x={n.x} y={n.y} width={g.largNo} height={Math.max(n.h, 2)} rx={2} fill={n.cor} />
            {rotuloNo(n, n.tipo === 'origem' || n.tipo === 'diferenca' ? 'e' : 'd')}
          </g>
        ))}
        <g className="fx__no" role="button" tabIndex={0} aria-label={`Fluxo do mês: ${ocultarValores ? 'valor oculto' : moeda(sankey.totalCentavos)}`} data-testid="fluxo-no-centro" onClick={() => alternar('centro')} onKeyDown={(e) => aoTeclar(e, 'centro')} onMouseEnter={() => setSobre('centro')} onMouseLeave={() => setSobre(null)} onFocus={() => setSobre('centro')} onBlur={() => setSobre(null)}>
          <rect x={sankey.centro.x} y={sankey.centro.y} width={sankey.centro.w} height={sankey.centro.h} rx={2} fill="var(--cor-marca)" />
          <text className="fx__valor" x={sankey.centro.x + sankey.centro.w / 2} y={sankey.centro.y - 8} textAnchor="middle">{completo ? `Fluxo do mês · ${moeda(sankey.totalCentavos)}` : 'Fluxo do mês'}</text>
        </g>
      </svg>
      <p className="bc__nota" data-testid="fluxo-nota">
        <strong>Não liga uma entrada a uma despesa específica.</strong>{' '}
        <Explicacao rotulo="Como ler o fluxo do dinheiro" testId="fluxo-explicacao">
          <p>Agregado do mês: mostra quanto entrou por tipo e como as saídas se distribuem. Não liga uma entrada a uma despesa específica.</p>
          <p>As cores da esquerda são origens das entradas; as da direita, destinos das saídas.</p>
        </Explicacao>
      </p>
      {completo && (
        <div className="fx__detalhe" data-testid="fluxo-detalhe" aria-live="polite">
          {noAtivo ? (
            <>
              <h4>{noAtivo.rotulo}</h4>
              <p><strong>{moeda(noAtivo.centavos)}</strong> · {pct(noAtivo.centavos, sankey.totalCentavos)} do fluxo{noAtivo.quantidade !== null ? ` · ${noAtivo.quantidade} ${noAtivo.quantidade === 1 ? 'lançamento' : 'lançamentos'}` : ''}</p>
              <p className="bc__nota">{EXPLICACAO[noAtivo.id] ?? 'Despesas de consumo desta categoria no mês, as mesmas de “Despesas por categoria”.'}</p>
            </>
          ) : ativo === 'centro' ? (
            <p>Entradas {moeda(dados.entradasCentavos)} − Saídas {moeda(dados.saidasCentavos)} = <strong>{moeda(dados.resultadoCentavos)}</strong>.</p>
          ) : (
            <p className="bc__nota">Passe o mouse ou use Enter numa faixa: à esquerda, origens das entradas; à direita, destinos das saídas.</p>
          )}
        </div>
      )}
      {completo && (
        <>
          <p className="fx__fora" data-testid="fluxo-fora">
            <span>Fora do fluxo, por regra homologada:</span>{' '}
            {dados.foraDoFluxo.length === 0 ? <em>nenhum movimento neste mês</em> : dados.foraDoFluxo.map((x) => <span key={x.motivo} className="fx__chip">{ROTULO_EXCLUSAO[x.motivo] ?? x.motivo}: {moeda(x.centavos)}</span>)}
            {dados.ambiguos.quantidade > 0 && <span className="fx__chip">Ambíguos fora dos totais: {dados.ambiguos.quantidade}</span>}
          </p>
          <details className="fx__tabela">
            <summary>Ver como tabela</summary>
            <table>
              <thead><tr><th>Lado</th><th>Item</th><th className="n">Valor</th><th className="n">% do fluxo</th></tr></thead>
              <tbody>
                {sankey.nos.map((n) => (
                  <tr key={n.id}><td>{n.tipo === 'origem' || n.tipo === 'diferenca' ? 'Origem' : 'Destino'}</td><td>{n.rotulo}</td><td className="n">{moeda(n.centavos)}</td><td className="n">{pct(n.centavos, sankey.totalCentavos)}</td></tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </div>
  )
}
