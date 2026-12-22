import type { ReactNode } from 'react'
import type { ResumoCarteiraMensalIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'
import type { DestinoInsight, Mascarar } from '../insights/tipos'
import { BentoCard } from './BentoGrid'
import { coberturaDosMeses, coberturaPatrimonial, type CoberturaDosMeses, type EstadoFontePatrimonial } from './cobertura'
import type { ItemRadar } from './radar'
import { decimalDeCentavos, type Serie } from './tendencias'
import './painel.css'

const MES_CURTO = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

/* ---------------------------------------- Radar ---------------------------------------- */
const GRUPO: Record<ItemRadar['nivel'], string> = { precisa: 'Precisa de você', conferir: 'Para conferir', info: 'Informativo' }

export function CartaoRadar({ itens, incompleto, lido, aoAbrir, larg, alt }: { itens: ItemRadar[]; incompleto: boolean; lido: boolean; aoAbrir: (d: DestinoInsight) => void; larg?: 2 | 3; alt?: 2 }) {
  let grupoAtual: ItemRadar['nivel'] | null = null
  return (
    <BentoCard testId="radar" icone="◎" nome="Radar financeiro" descricao="o que precisa de você, em ordem de prioridade" larg={larg} alt={alt} fundo={<div className="rdr-fundo" />}>
      {!lido ? (
        <p className="bc__nota">Carregando…</p>
      ) : itens.length === 0 ? (
        <p className="bc__nota" data-testid="radar-vazio">{incompleto ? 'Não foi possível verificar todas as pendências agora — isto não significa que não haja nenhuma.' : 'Nenhuma pendência neste recorte.'}</p>
      ) : (
        <ul className="rdr" data-testid="radar-lista">
          {itens.flatMap((it) => {
            const cab = it.nivel !== grupoAtual ? [<li key={`g-${it.nivel}`} className="rdr__grupo">{GRUPO[it.nivel]}</li>] : []
            grupoAtual = it.nivel
            return [
              ...cab,
              <li key={it.id}>
                <button type="button" className={`rdr__item rdr__item--${it.nivel}`} data-testid={`radar-${it.id}`} onClick={() => aoAbrir(it.destino)}>
                  <span className="rdr__ponto" aria-hidden="true" />
                  <span className="rdr__rot">
                    {it.rotulo}
                    {it.detalhe && <small>{it.detalhe}</small>}
                  </span>
                  {it.quantidade !== undefined ? <span className="rdr__n">{it.quantidade}</span> : <span aria-hidden="true">→</span>}
                </button>
              </li>
            ]
          })}
        </ul>
      )}
    </BentoCard>
  )
}

/* ------------------------------------ Cobertura (movimentações) ------------------------------------ */
export function CartaoCoberturaMovimentacoes({ cobertura, acao, larg, alt }: { cobertura: CoberturaDosMeses | null; acao?: { rotulo: string; aoClicar: () => void }; larg?: 2 | 3; alt?: 2 }) {
  return (
    <BentoCard testId="cobertura" icone="▤" nome="Cobertura documental" descricao="fontes de movimentação, mês a mês" acao={acao} larg={larg} alt={alt}>
      {!cobertura ? (
        <p className="bc__nota" data-testid="cobertura-indisponivel">Cobertura por fonte indisponível para este mês.</p>
      ) : cobertura.linhas.length === 0 ? (
        <p className="bc__nota">Nenhuma fonte de movimentação na base ainda.</p>
      ) : (
        <>
          <ul className="cob" data-testid="cobertura-linhas">
            {cobertura.linhas.map((l) => (
              <li key={l.fonte} data-testid={`cobertura-fonte-${l.fonte}`}>
                <span>{l.fonte}</span>
                <span className="cob__pts" role="img" aria-label={l.meses.map((m) => `${MES_CURTO[m.periodo.mes - 1]}: ${m.estado === 'presente' ? 'com lançamentos' : m.estado === 'ausente' ? 'sem lançamentos' : 'sem leitura'}`).join('; ')}>
                  {l.meses.map((m) => (
                    <i key={`${m.periodo.ano}-${m.periodo.mes}`} className={m.estado === 'presente' ? '' : m.estado === 'ausente' ? 'a' : 'x'} title={`${MES_CURTO[m.periodo.mes - 1]}/${String(m.periodo.ano).slice(2)}`} />
                  ))}
                </span>
              </li>
            ))}
          </ul>
          <p className="bc__nota">Cheio = há lançamentos no mês · tracejado = sem lançamentos naquele mês (ausência não é zero).</p>
          {cobertura.avisos.length > 0 && (
            <ul className="cob__avisos" data-testid="cobertura-avisos">
              {cobertura.avisos.map((a) => (
                <li key={a}>● {a}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </BentoCard>
  )
}

/* ------------------------------------ Cobertura (patrimônio) ------------------------------------ */
const ROTULO_ESTADO: Record<EstadoFontePatrimonial, { t: string; c: 'ok' | 'atencao' | 'sem' }> = {
  ok: { t: 'com posição', c: 'ok' },
  'sem-cobertura': { t: 'sem documento', c: 'sem' },
  ambigua: { t: 'data ambígua', c: 'atencao' },
  repetida: { t: 'documento repetido', c: 'atencao' },
  sobreposta: { t: 'sobreposição', c: 'atencao' }
}
export function CartaoCoberturaPatrimonio({ resumo, acao, larg, alt }: { resumo: ResumoCarteiraMensalIpc; acao?: { rotulo: string; aoClicar: () => void }; larg?: 2 | 3; alt?: 2 }) {
  const { linhas, btg } = coberturaPatrimonial(resumo)
  return (
    <BentoCard testId="cobertura-patrimonio" icone="▤" nome="Cobertura documental" descricao="o que cada fonte cobre neste mês" acao={acao} larg={larg} alt={alt}>
      <ul className="cob" data-testid="cobertura-patrimonio-linhas">
        {linhas.map((l) => (
          <li key={l.origem} data-testid={`cobertura-patrimonio-${l.origem}`}>
            <span>
              {l.origem === 'Ativos' ? 'Ativos (informado)' : `${l.origem} (conferência)`}
              <small className="bc__nota" style={{ display: 'block' }}>{l.detalhe}</small>
            </span>
            <span className={`cob__estado cob__estado--${ROTULO_ESTADO[l.estado].c}`}>{ROTULO_ESTADO[l.estado].t}</span>
          </li>
        ))}
      </ul>
      {btg.length > 0 && (
        <ul className="cob" data-testid="cobertura-patrimonio-btg">
          {btg.map((d, i) => (
            <li key={i}>
              <span>BTG · Sumário × posições lidas{btg.length > 1 ? ` (documento ${i + 1})` : ''}</span>
              <span className={`cob__estado cob__estado--${d.consolidavel ? 'ok' : 'atencao'}`}>{d.percentualLido === null ? 'não conferido' : `${d.percentualLido.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% lido`}</span>
            </li>
          ))}
        </ul>
      )}
    </BentoCard>
  )
}

export { coberturaDosMeses }

/* ------------------------------------ Tendências ------------------------------------ */
function Spark({ serie }: { serie: Serie }) {
  const w = 220
  const h = 40
  const v = serie.pontos.map((p) => p.centavos)
  const mn = Math.min(...v)
  const r = Math.max(...v) - mn || 1
  const xy = serie.pontos.map((p, k) => [(k / (serie.pontos.length - 1)) * w, h - 4 - ((p.centavos - mn) / r) * (h - 8)] as const)
  return (
    <svg viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <path d={xy.map(([x, y], k) => `${k ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')} />
      {xy.map(([x, y], k) => (
        <circle key={k} cx={x} cy={y} r={k === xy.length - 1 ? 3.5 : 2} fill="var(--cor-marca-forte)" />
      ))}
    </svg>
  )
}

export function CartaoTendencias({
  series,
  mascarar,
  acao,
  larg,
  alt
}: {
  series: Array<{ id: string; rotulo: string; serie: Serie | null; nota?: ReactNode }>
  mascarar: Mascarar
  acao?: { rotulo: string; aoClicar: () => void }
  larg?: 2 | 3
  alt?: 2
}) {
  return (
    <BentoCard testId="tendencias" icone="↗" nome="Tendências" descricao="só meses com dado comprovado" acao={acao} larg={larg} alt={alt}>
      {series.map(({ id, rotulo, serie, nota }) => {
        const ultimo = serie?.pontos[serie.pontos.length - 1]
        const anterior = serie && serie.pontos.length >= 2 ? serie.pontos[serie.pontos.length - 2] : null
        return (
          <div className="tnd" key={id} data-testid={`tendencia-${id}`}>
            <div className="tnd__l">
              <span>{rotulo}</span>
              {ultimo && <b>{mascarar(formatarMoedaExibicao(decimalDeCentavos(ultimo.centavos)))}</b>}
            </div>
            {serie && serie.pontos.length >= 2 ? (
              <>
                <Spark serie={serie} />
                <span className="bc__nota">
                  {serie.pontos.length} meses ({MES_CURTO[serie.pontos[0]!.periodo.mes - 1]}–{MES_CURTO[ultimo!.periodo.mes - 1]})
                  {anterior && ` · ${mascarar(`${ultimo!.centavos - anterior.centavos > 0 ? '+ ' : ''}${formatarMoedaExibicao(decimalDeCentavos(ultimo!.centavos - anterior.centavos))}`)} vs mês anterior`}
                  {serie.fora > 0 && ` · ${serie.fora} ${serie.fora === 1 ? 'mês ficou' : 'meses ficaram'} de fora (sem cobertura integral)`}
                </span>
              </>
            ) : (
              <span className="bc__nota" data-testid={`tendencia-${id}-sem`}>
                {serie === null ? 'Carregando…' : 'Menos de 2 meses com dado comprovado: sem tendência.'}
                {serie && serie.fora > 0 && ` ${serie.fora} ${serie.fora === 1 ? 'mês ficou' : 'meses ficaram'} de fora (sem cobertura integral).`}
              </span>
            )}
            {nota && <span className="bc__nota tnd__nota">{nota}</span>}
          </div>
        )
      })}
    </BentoCard>
  )
}

/* ------------------------------------ Informado × conferência ------------------------------------ */
export function CartaoInformadoConferencia({ resumo, mascarar, acao, larg, alt }: { resumo: ResumoCarteiraMensalIpc; mascarar: Mascarar; acao?: { rotulo: string; aoClicar: () => void }; larg?: 2 | 3; alt?: 2 }) {
  const total = resumo.patrimonioTotal.disponivel ? resumo.patrimonioTotal.total : null
  return (
    <BentoCard testId="informado-conferencia" icone="⚖" nome="Informado × conferência" descricao="só a fonte Ativos compõe o patrimônio informado" acao={acao} larg={larg} alt={alt}>
      {/* O papel de cada fonte é visto no traço (sólido = base do total; tracejado = conferência, nunca somada). */}
      <div className="inf inf--papeis">
        <div className="inf__base">
          <span className="inf__informado">Patrimônio informado · fonte Ativos</span>
          <b data-testid="informado-valor">{total ? mascarar(formatarMoedaExibicao(total)) : 'indisponível'}</b>
        </div>
        {resumo.fontes
          .filter((f) => f.origem !== 'Ativos')
          .map((f) => (
            <div key={f.origem} className="inf__conferencia" data-testid={`conferencia-${f.origem}`}>
              <span>{f.origem === 'BTG' ? 'BTG Renda Fixa/Fundos' : f.origem} · conferência</span>
              <b>{f.temCobertura && f.totalDentroDaFonte !== null ? mascarar(formatarMoedaExibicao(f.totalDentroDaFonte)) : f.temCobertura ? 'sem total' : 'sem documento'}</b>
            </div>
          ))}
        <p className="bc__nota">As demais servem para conferir e aparecem à parte, sem somar.</p>
      </div>
    </BentoCard>
  )
}
