import { useCallback, useEffect, useState } from 'react'
import type { ConciliacaoCartaoIpc, FaturaConciliacaoIpc, PagamentoConciliacaoIpc, SuspeitaConciliacaoIpc } from '../../../application/ipc-contract'
import { formatarDataExibicao, formatarMoedaExibicao, formatarMomentoExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { avisarClassificacaoMudou, avisarPendenciasMudaram } from '../home/useDecisoesPendentes'

/**
 * Conciliação dos pagamentos de cartão com as faturas importadas (Pacote 1). O backend calcula candidatas e situação; aqui só se
 * apresenta e se devolve a escolha do usuário com a impressão do estado visto. Coincidência de valor é uma PISTA, nunca prova. Nada aqui cria
 * lançamento nem muda Entradas, Saídas ou Resultado: a decisão registra qual fatura cada pagamento quitou e deixa a cobertura auditável.
 */

const EMISSOR: Record<string, string> = { c6: 'C6', itau: 'Itaú', santander: 'Santander' }
const reais = (centavos: number) => formatarMoedaExibicao((centavos / 100).toFixed(2))

function novaChave(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
}

type Dados = Extract<ConciliacaoCartaoIpc, { estado: 'ok' }>
type Estado = { tipo: 'carregando' } | { tipo: 'erro' } | { tipo: 'pronto'; dados: Dados }
type Acao = { tipo: 'vincular'; faturaRef: string } | { tipo: 'nao-importada' } | { tipo: 'desfazer' } | { tipo: 'marcar' }

function rotuloFatura(f: FaturaConciliacaoIpc, mascarar: (v: string) => string): string {
  const venc = f.vencimento ? `vencimento ${formatarDataExibicao(f.vencimento)}` : 'sem vencimento no documento'
  return `Fatura ${EMISSOR[f.emissor] ?? f.emissor} · ${venc} · ${f.lancamentos} ${f.lancamentos === 1 ? 'lançamento' : 'lançamentos'} · compras ${mascarar(reais(f.comprasCentavos))}`
}

const SITUACAO: Record<PagamentoConciliacaoIpc['situacao'], string> = {
  conciliado: 'Conferido por você com uma fatura.',
  'fatura-vinculada-indisponivel': 'A fatura que você vinculou não está mais disponível (fora de uso ou fora da leitura). Revise este pagamento.',
  'fatura-nao-importada': 'Você declarou que a fatura deste pagamento não foi importada: as compras dele não aparecem nas Despesas.',
  'conciliado-automatico': 'Vinculado automaticamente à única fatura com este valor (com segunda evidência). Se não for ela, escolha outra ou declare que não foi importada.',
  ambiguo: 'Há mais de uma fatura possível, ou só uma pista fraca: o Aureon não escolhe sozinho.',
  'sem-fatura': 'Nenhuma fatura importada tem o valor deste pagamento. As compras dele podem não estar nas Despesas.'
}

export function ConciliacaoPagamentosCartao() {
  const { mascarar } = useValoresOcultos()
  const [estado, setEstado] = useState<Estado>({ tipo: 'carregando' })
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [confirmando, setConfirmando] = useState<Record<string, Acao | undefined>>({})
  const [escolhida, setEscolhida] = useState<Record<string, string>>({})
  const [mensagens, setMensagens] = useState<Record<string, string>>({})

  const api = window.aureon?.conciliacaoCartao

  const carregar = useCallback(async () => {
    if (!api?.obter) return
    try {
      const r = await api.obter()
      setEstado(r.estado === 'ok' ? { tipo: 'pronto', dados: r } : { tipo: 'erro' })
    } catch {
      setEstado({ tipo: 'erro' })
    }
  }, [api])

  useEffect(() => {
    void carregar()
  }, [carregar])

  if (!api?.obter) return null
  if (estado.tipo === 'carregando') return null
  if (estado.tipo === 'erro') {
    return (
      <section className="pend-secao" data-testid="conciliacao-cartao-erro">
        <p className="alerta alerta--erro" role="alert">
          Não foi possível ler a conferência de pagamentos de cartão. Isso não significa que esteja tudo conferido.
        </p>
        <button type="button" className="botao-secundario" onClick={() => void carregar()}>
          Tentar de novo
        </button>
      </section>
    )
  }

  const d = estado.dados
  if (d.pagamentos.length === 0 && d.suspeitas.length === 0) return null
  const faturaPorRef = new Map(d.faturas.map((f) => [f.ref, f]))

  const executarPagamento = async (p: PagamentoConciliacaoIpc, acao: Acao) => {
    setOcupado(p.ref)
    setMensagens((m) => ({ ...m, [p.ref]: '' }))
    try {
      const base = { pagamentoRef: p.ref, impressao: p.impressao, chaveSolicitacao: novaChave() }
      const r =
        acao.tipo === 'vincular'
          ? await api.vincular({ ...base, decisao: 'vinculada', faturaRef: acao.faturaRef })
          : acao.tipo === 'nao-importada'
            ? await api.vincular({ ...base, decisao: 'fatura-nao-importada', faturaRef: null })
            : await api.desfazer(base)
      if (r.resultado === 'recusado') setMensagens((m) => ({ ...m, [p.ref]: r.mensagem }))
      else avisarPendenciasMudaram() // vincular/desfazer muda a leitura de integridade do cartão no mês: Resumo, selo e Central relêem
    } catch {
      setMensagens((m) => ({ ...m, [p.ref]: 'Não foi possível falar com o aplicativo. Nada foi alterado. Confira o estado atual e tente de novo.' }))
    } finally {
      setConfirmando((c) => ({ ...c, [p.ref]: undefined }))
      try {
        await carregar()
      } finally {
        setOcupado(null)
      }
    }
  }

  const marcarSuspeita = async (s: SuspeitaConciliacaoIpc) => {
    setOcupado(s.ref)
    setMensagens((m) => ({ ...m, [s.ref]: '' }))
    try {
      // Correção de classificação JÁ existente (auditada), "só desta vez": uma coincidência de valor nunca vira regra aprendida.
      const r = await window.aureon.classificacao.corrigir({
        entidadeDefinitivaId: s.entidadeDefinitivaId,
        versaoEsperada: s.versaoClassificacao,
        tipoEconomico: { acao: 'definir', valor: 'PagamentoFatura' },
        soDestaVez: true
      })
      if (!r.sucesso) setMensagens((m) => ({ ...m, [s.ref]: r.mensagem ?? 'Não foi possível aplicar a correção. Nada foi alterado.' }))
      else avisarClassificacaoMudou() // o tipo econômico mudou para PagamentoFatura: totais do mês e contagens relêem
    } catch {
      setMensagens((m) => ({ ...m, [s.ref]: 'Não foi possível falar com o aplicativo. Nada foi alterado.' }))
    } finally {
      setConfirmando((c) => ({ ...c, [s.ref]: undefined }))
      try {
        await carregar()
      } finally {
        setOcupado(null)
      }
    }
  }

  return (
    <section className="pend-secao" data-testid="conciliacao-cartao" aria-label="Pagamentos de cartão e faturas">
      <header className="pend-secao__cab">
        <h2 data-testid="conciliacao-cartao-cabecalho">Pagamentos de cartão e faturas</h2>
        <span className="pend-secao__origem">Conferência</span>
      </header>
      <p className="pend-decisao__resumo" data-testid="conciliacao-cartao-explicacao">
        O pagamento de uma fatura sai do extrato, mas <b>não é somado como despesa</b>: as compras da própria fatura é que contam, para não contar o mesmo gasto duas vezes. Isso só funciona se a fatura
        estiver importada. Aqui você confirma qual fatura cada pagamento quitou. Um valor igual é só uma <b>pista, não uma prova</b>, e nada aqui altera Entradas, Saídas ou Resultado.
      </p>
      <p className="pend-dica" data-testid="conciliacao-cartao-resumo">
        {d.resumo.pagamentos} {d.resumo.pagamentos === 1 ? 'pagamento' : 'pagamentos'} · {d.resumo.conciliados} conferidos · {d.resumo.automaticos} vinculados automaticamente · {d.resumo.ambiguos} com pista · {d.resumo.semFatura} sem fatura
        de mesmo valor · {d.resumo.faturaNaoImportada} com fatura declarada como não importada · {d.faturas.length} {d.faturas.length === 1 ? 'fatura lida' : 'faturas lidas'}
      </p>
      {d.resumo.semFatura + d.resumo.indisponiveis > 0 && (
        <p className="alerta" role="status" data-testid="conciliacao-cartao-alerta">
          {d.resumo.semFatura + d.resumo.indisponiveis} {d.resumo.semFatura + d.resumo.indisponiveis === 1 ? 'pagamento não tem' : 'pagamentos não têm'} fatura conferida: as compras {d.resumo.semFatura + d.resumo.indisponiveis === 1 ? 'dele podem' : 'deles podem'} não estar nas Despesas.
          Se a fatura existe, importe-a; se você sabe que ela não será importada, declare isso no pagamento.
        </p>
      )}

      {d.suspeitas.length > 0 && (
        <div data-testid="conciliacao-cartao-suspeitas">
          <h3>Saídas que podem ser pagamento de fatura</h3>
          <p className="pend-dica">
            Estas saídas não têm natureza definida e têm o mesmo valor de uma fatura lida. Se forem o pagamento dela, hoje contam como Saída E as compras da fatura também contam (dupla contagem).
          </p>
          <ul className="pend-decisoes">
            {d.suspeitas.map((s) => {
              const f = faturaPorRef.get(s.faturaRef)
              const acao = confirmando[s.ref]
              return (
                <li className="pend-decisao" key={s.ref} data-testid={`conciliacao-suspeita-${s.ref}`}>
                  <div className="pend-decisao__topo">
                    <h3>
                      {formatarDataExibicao(s.data)} · {s.instituicao}
                    </h3>
                    <p className="pend-decisao__resumo">Saída de {mascarar(reais(s.centavos))}</p>
                  </div>
                  <p className="pend-dica">
                    Mesmo valor de: {f ? rotuloFatura(f, mascarar) : 'uma fatura lida'} ({s.confianca === 'media' ? 'pista de confiança média' : 'pista fraca'}). É uma coincidência, não uma prova.
                  </p>
                  {acao === undefined ? (
                    <div className="pend-linha__acao">
                      <button type="button" className="botao-secundario" data-testid={`conciliacao-suspeita-${s.ref}-marcar`} disabled={ocupado !== null} onClick={() => setConfirmando((c) => ({ ...c, [s.ref]: { tipo: 'marcar' } }))}>
                        É pagamento de fatura
                      </button>
                    </div>
                  ) : (
                    <div className="pend-linha__acao" data-testid={`conciliacao-suspeita-${s.ref}-confirmacao`}>
                      <p>Marcar esta saída como pagamento de fatura? Ela deixa de contar como despesa (as compras da fatura continuam contando). Vale só para este lançamento, não ensina nenhuma regra e pode ser corrigido em Despesas.</p>
                      <button type="button" className="botao-primario" data-testid={`conciliacao-suspeita-${s.ref}-confirmar`} disabled={ocupado !== null} onClick={() => void marcarSuspeita(s)}>
                        Confirmar
                      </button>
                      <button type="button" className="botao-secundario" disabled={ocupado !== null} onClick={() => setConfirmando((c) => ({ ...c, [s.ref]: undefined }))}>
                        Cancelar
                      </button>
                    </div>
                  )}
                  {mensagens[s.ref] ? (
                    <p className="alerta alerta--erro" role="alert">
                      {mensagens[s.ref]}
                    </p>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <ul className="pend-decisoes" data-testid="conciliacao-cartao-pagamentos">
        {d.pagamentos.map((p) => {
          const acao = confirmando[p.ref]
          const msg = mensagens[p.ref]
          const f = p.faturaRef ? faturaPorRef.get(p.faturaRef) : undefined
          const outra = escolhida[p.ref] ?? ''
          const decidido = p.decisao !== null
          return (
            <li className="pend-decisao" key={p.ref} data-testid={`pagamento-${p.ref}`} data-estado={decidido ? 'decidido' : undefined}>
              <div className="pend-decisao__topo">
                <h3>
                  {formatarDataExibicao(p.data)} · Pagamento de fatura · {p.instituicao}
                </h3>
                <p className="pend-decisao__resumo" data-testid={`pagamento-${p.ref}-valor`}>
                  Saída de {mascarar(reais(p.centavos))}
                </p>
              </div>
              <p data-testid={`pagamento-${p.ref}-situacao`}>{SITUACAO[p.situacao]}</p>
              {f && (
                <p className="pend-dica" data-testid={`pagamento-${p.ref}-fatura`}>
                  Fatura vinculada: {rotuloFatura(f, mascarar)}.{' '}
                  {p.valorConfereComVinculo === false ? <b>O valor do pagamento é diferente do total lido dessa fatura (pagamento parcial, ou outra fatura).</b> : 'O valor confere com o total lido.'}
                </p>
              )}

              {!decidido && p.candidatas.length > 0 && (
                <ul className="pend-linhas" data-testid={`pagamento-${p.ref}-candidatas`}>
                  {p.candidatas.map((c) => {
                    const cf = faturaPorRef.get(c.faturaRef)
                    return (
                      <li className="pend-linha" key={c.faturaRef}>
                        <span className="pend-linha__evidencia">
                          Pista ({c.confianca === 'media' ? 'confiança média' : 'confiança baixa'}): {cf ? rotuloFatura(cf, mascarar) : 'fatura lida'} tem o mesmo valor
                          {c.emissorCompativel === true ? ', e o rótulo do extrato aponta para este emissor' : c.emissorCompativel === false ? ', MAS o rótulo do extrato aponta para outro emissor' : ''}
                          {c.dataProximaDoVencimento === true ? '; a data está perto do vencimento' : c.dataProximaDoVencimento === false ? '; a data está longe do vencimento' : ''}.{' '}
                          {c.alternativasDoPagamento > 1 ? `Há ${c.alternativasDoPagamento} faturas com este valor. ` : ''}
                          {c.alternativasDaFatura > 1 ? `Há ${c.alternativasDaFatura} pagamentos com este valor. ` : ''}É uma coincidência, não uma prova.
                        </span>
                        {acao === undefined && (
                          <span className="pend-linha__acao">
                            <button
                              type="button"
                              className="botao-secundario"
                              data-testid={`pagamento-${p.ref}-vincular-${c.faturaRef}`}
                              disabled={ocupado !== null}
                              onClick={() => setConfirmando((x) => ({ ...x, [p.ref]: { tipo: 'vincular', faturaRef: c.faturaRef } }))}
                            >
                              Este pagamento quitou esta fatura
                            </button>
                          </span>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}

              {acao === undefined ? (
                <div className="pend-linha__acao" role="group" aria-label="Decisão">
                  {!decidido && d.faturas.length > 0 && (
                    <>
                      <label className="pend-dica">
                        Outra fatura{' '}
                        <select data-testid={`pagamento-${p.ref}-outra`} value={outra} disabled={ocupado !== null} onChange={(e) => setEscolhida((x) => ({ ...x, [p.ref]: e.target.value }))}>
                          <option value="">Escolher…</option>
                          {d.faturas.map((fa) => (
                            <option key={fa.ref} value={fa.ref}>
                              {rotuloFatura(fa, mascarar)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        type="button"
                        className="botao-secundario"
                        data-testid={`pagamento-${p.ref}-vincular-outra`}
                        disabled={ocupado !== null || outra === ''}
                        onClick={() => setConfirmando((x) => ({ ...x, [p.ref]: { tipo: 'vincular', faturaRef: outra } }))}
                      >
                        Vincular à fatura escolhida
                      </button>
                    </>
                  )}
                  {!decidido && (
                    <button type="button" className="botao-secundario" data-testid={`pagamento-${p.ref}-nao-importada`} disabled={ocupado !== null} onClick={() => setConfirmando((x) => ({ ...x, [p.ref]: { tipo: 'nao-importada' } }))}>
                      A fatura deste pagamento não foi importada
                    </button>
                  )}
                  {decidido && (
                    <button type="button" className="botao-secundario" data-testid={`pagamento-${p.ref}-desfazer`} disabled={ocupado !== null} onClick={() => setConfirmando((x) => ({ ...x, [p.ref]: { tipo: 'desfazer' } }))}>
                      Desfazer decisão
                    </button>
                  )}
                </div>
              ) : (
                <div className="pend-linha__acao" data-testid={`pagamento-${p.ref}-confirmacao`}>
                  <p>
                    {acao.tipo === 'vincular'
                      ? `Registrar que este pagamento quitou ${faturaPorRef.get(acao.faturaRef) ? rotuloFatura(faturaPorRef.get(acao.faturaRef) as FaturaConciliacaoIpc, mascarar) : 'a fatura escolhida'}?${
                          !p.candidatas.some((c) => c.faturaRef === acao.faturaRef) ? ' O valor do pagamento é diferente do total lido dessa fatura: confirme só se você sabe que é desta fatura (por exemplo, pagamento parcial).' : ''
                        }`
                      : acao.tipo === 'nao-importada'
                        ? 'Declarar que a fatura deste pagamento não foi importada? As compras dele continuam fora das Despesas, e isso fica registrado como lacuna conhecida.'
                        : 'Desfazer a decisão deste pagamento? Ele volta a ficar sem conferência. O histórico é mantido.'}{' '}
                    Nada disso altera Entradas, Saídas ou Resultado.
                  </p>
                  <button type="button" className="botao-primario" data-testid={`pagamento-${p.ref}-confirmar`} disabled={ocupado !== null} onClick={() => void executarPagamento(p, acao)}>
                    Confirmar
                  </button>
                  <button type="button" className="botao-secundario" data-testid={`pagamento-${p.ref}-cancelar`} disabled={ocupado !== null} onClick={() => setConfirmando((x) => ({ ...x, [p.ref]: undefined }))}>
                    Cancelar
                  </button>
                </div>
              )}
              {msg ? (
                <p className="alerta alerta--erro" role="alert" data-testid={`pagamento-${p.ref}-mensagem`}>
                  {msg}
                </p>
              ) : null}
              {p.historico.length > 0 && (
                <details data-testid={`pagamento-${p.ref}-historico`}>
                  <summary>Histórico desta decisão ({p.historico.length})</summary>
                  <ul className="pend-linhas">
                    {p.historico.map((h, i) => (
                      <li className="pend-linha" key={i}>
                        <span className="pend-linha__evidencia">
                          {formatarMomentoExibicao(h.alteradoEm)} — {h.estado === 'revogada' ? 'Decisão desfeita' : h.decisao === 'vinculada' ? 'Vinculado a uma fatura' : 'Declarado: fatura não importada'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
          )
        })}
      </ul>

      {d.faturas.length > 0 && (
        <details data-testid="conciliacao-cartao-faturas">
          <summary>Faturas lidas ({d.faturas.length})</summary>
          <ul className="pend-linhas">
            {d.faturas.map((fa) => (
              <li className="pend-linha" key={fa.ref} data-testid={`fatura-${fa.ref}`}>
                <span className="pend-linha__evidencia">
                  {rotuloFatura(fa, mascarar)} —{' '}
                  {fa.situacaoPagamento === 'sem-pagamento-vinculado'
                    ? 'nenhum pagamento vinculado (a conta que a paga pode não estar importada)'
                    : fa.situacaoPagamento === 'pago-conforme-total'
                      ? `paga: ${fa.pagamentosVinculados} ${fa.pagamentosVinculados === 1 ? 'pagamento' : 'pagamentos'} vinculado(s), valor confere`
                      : fa.situacaoPagamento === 'pago-parcialmente'
                        ? `pagamento(s) vinculado(s) somam ${mascarar(reais(fa.pagoCentavos))}, abaixo do total lido`
                        : `pagamento(s) vinculado(s) somam ${mascarar(reais(fa.pagoCentavos))}, acima do total lido`}
                  .
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
