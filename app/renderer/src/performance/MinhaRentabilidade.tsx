import { AvisoSuspensaoBtg } from '../AvisoSuspensaoBtg'
import { useEffect, useState } from 'react'
import type { ContaRentabilidadeIpc, MinhaRentabilidadeIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { VerDetalhes } from '../patrimonio/VerDetalhes'
import { formatarPercentual, rotuloCompetencia } from './leituras'

/**
 * Minha Rentabilidade. Escopo ÚNICO: Fundos do BTG, calculada pelo backend só com prova (mês
 * sem fluxo e conferindo com o retorno publicado). O renderer apenas apresenta: percentuais, valores e mensagens de indisponibilidade
 * chegam prontos. Nunca soma fontes, nunca estima e nunca mostra a rentabilidade como "da carteira inteira".
 */
type Estado = { tipo: 'carregando' } | { tipo: 'erro' } | { tipo: 'pronto'; dados: MinhaRentabilidadeIpc }

export function MinhaRentabilidade() {
  const { mascarar } = useValoresOcultos()
  const [estado, setEstado] = useState<Estado>({ tipo: 'carregando' })
  const [escolhidos, setEscolhidos] = useState<Record<string, string>>({})

  useEffect(() => {
    let cancelado = false
    Promise.resolve()
      .then(() => window.aureon.performance.minhaRentabilidade())
      .then((dados) => !cancelado && setEstado({ tipo: 'pronto', dados }))
      .catch(() => !cancelado && setEstado({ tipo: 'erro' }))
    return () => {
      cancelado = true
    }
  }, [])

  const titulo = (
    <div className="performance__marg">
      <h2>Minha Rentabilidade — Fundos do BTG</h2>
      <p>Calculada só quando o documento permite provar o resultado do mês.</p>
    </div>
  )

  const corpo = (() => {
    if (estado.tipo === 'carregando') return <p data-testid="minha-rentabilidade-carregando">Carregando…</p>
    if (estado.tipo === 'erro') {
      return (
        <p role="status" data-testid="minha-rentabilidade-erro">
          Não foi possível carregar a rentabilidade. Isso não significa que ela seja zero ou inexistente.
        </p>
      )
    }
    const d = estado.dados
    if (d.estado === 'identidade-bloqueada') {
      return (
        <div className="performance__vazio" data-testid="minha-rentabilidade-identidade-bloqueada">
          A identidade da conta está bloqueada; a rentabilidade não é calculada até resolver essa pendência.
        </div>
      )
    }
    if (d.estado === 'ausente') {
      return (
        <div className="performance__vazio" data-testid="minha-rentabilidade-ausente">
          Nenhum documento de Fundos do BTG com retorno foi importado. Sem ele não há como calcular a rentabilidade.
        </div>
      )
    }
    return (
      <>
        <p className="performance__nota" data-testid="minha-rentabilidade-escopo">
          Abrange somente os <b>Fundos do BTG</b>. <b>Rentabilidade da carteira inteira: indisponível</b> — {d.foraDoEscopo.join(', ')} não têm fonte que separe
          aporte e resgate de compra e venda, então nada é estimado para eles. Variação de saldo (Patrimônio › Evolução) não é rentabilidade.
        </p>
        {d.contas.map((c) => (
          <Conta key={c.origemId} conta={c} escolhido={escolhidos[c.origemId] ?? null} aoEscolher={(m) => setEscolhidos((e) => ({ ...e, [c.origemId]: m }))} mascarar={mascarar} />
        ))}
      </>
    )
  })()

  return (
    <section className="performance__sec" id="minha-rentabilidade" data-testid="performance-minha-rentabilidade">
      {titulo}
      <div className="performance__corpo">
        {estado.tipo === 'pronto' && <AvisoSuspensaoBtg cobertura={estado.dados.coberturaBtg} />}
        {corpo}
      </div>
    </section>
  )
}

function Conta({
  conta,
  escolhido,
  aoEscolher,
  mascarar
}: {
  conta: ContaRentabilidadeIpc
  escolhido: string | null
  aoEscolher: (competencia: string) => void
  mascarar: (t: string) => string
}) {
  const meses = [...conta.meses].sort((a, b) => a.competencia.localeCompare(b.competencia))
  const mes = meses.find((m) => m.competencia === escolhido) ?? meses[meses.length - 1]
  if (!mes) return null
  const acum = mes.acumuladoNoAno

  return (
    <div className="performance__origem" data-testid="minha-rentabilidade-conta">
      <p className="performance__nota">Conta {conta.contaMascarada}</p>
      <div className="performance__gav" role="group" aria-label="Mês da rentabilidade">
        {meses.map((m) => (
          <button
            key={m.competencia}
            type="button"
            className={m.competencia === mes.competencia ? 'sel' : ''}
            aria-pressed={m.competencia === mes.competencia}
            data-testid={`minha-rentabilidade-mes-${m.competencia}`}
            onClick={() => aoEscolher(m.competencia)}
          >
            {rotuloCompetencia(m.competencia)}
            {m.estado === 'indisponivel' ? ' (indisponível)' : ''}
          </button>
        ))}
      </div>

      {mes.estado === 'calculada' && mes.percentual !== null ? (
        <div data-testid="minha-rentabilidade-calculada">
          <div className="n" data-testid="minha-rentabilidade-percentual">
            {formatarPercentual(mes.percentual)} <span>em {rotuloCompetencia(mes.competencia)}</span>
          </div>
          <p className="performance__nota" data-testid="minha-rentabilidade-base">
            Saldo inicial {mascarar(formatarMoedaExibicao(mes.saldoInicial!))} → saldo final {mascarar(formatarMoedaExibicao(mes.saldoFinal!))} · resultado{' '}
            {mascarar(formatarMoedaExibicao(mes.ganho!))}. Sem aplicação nem resgate no mês e conferido com o retorno publicado pelo BTG.
          </p>
          {acum && (
            <p className="performance__nota" data-testid="minha-rentabilidade-acumulado">
              Acumulado no ano: <b>{formatarPercentual(acum.percentual)}</b> em {acum.meses} {acum.meses === 1 ? 'mês' : 'meses'} seguidos (
              {rotuloCompetencia(acum.desde)} a {rotuloCompetencia(acum.ate)})
              {acum.inicioEmJaneiro ? '.' : ` — histórico incompleto: não começa em janeiro, então não é o acumulado do ano inteiro.`}
            </p>
          )}
        </div>
      ) : (
        <div className="performance__vazio" data-testid="minha-rentabilidade-indisponivel">
          <b>Rentabilidade indisponível em {rotuloCompetencia(mes.competencia)}.</b>
          <ul>
            {mes.motivos.map((m) => (
              <li key={m.motivo}>
                {m.mensagem} ({m.quantidade})
              </li>
            ))}
          </ul>
        </div>
      )}

      <VerDetalhes testId="minha-rentabilidade-detalhes">
        <table className="ver-detalhes__tabela" data-testid="minha-rentabilidade-detalhes-tabela">
          <caption className="patrimonio__nota-compacta">Por fundo em {rotuloCompetencia(mes.competencia)}</caption>
          <thead>
            <tr>
              <th scope="col">Fundo</th>
              <th scope="col">Calculado</th>
              <th scope="col">Publicado pelo BTG</th>
            </tr>
          </thead>
          <tbody>
            {mes.fundos.map((f) => (
              <tr key={f.nomeFundo}>
                <td>{f.nomeFundo}</td>
                <td>{f.estado === 'calculada' && f.percentual !== null ? formatarPercentual(f.percentual) : (f.mensagem ?? 'Indisponível')}</td>
                <td>{f.publicado !== null ? formatarPercentual(f.publicado) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </VerDetalhes>
    </div>
  )
}
