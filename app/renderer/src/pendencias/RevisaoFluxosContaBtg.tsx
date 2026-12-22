import { AvisoSuspensaoBtg } from '../AvisoSuspensaoBtg'
import { useCallback, useEffect, useState } from 'react'
import type { FluxoRevisaoIpc, NaturezaFluxoIpc, RevisaoFluxosContaIpc } from '../../../application/ipc-contract'
import { formatarDataExibicao, formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { avisarPendenciasMudaram } from '../home/useDecisoesPendentes'

/**
 * Revisão dos movimentos da Conta Corrente BTG. O backend decide tudo (o que cada decisão permite, o efeito derivado
 * as correspondências candidatas); aqui só se apresenta e se devolve a escolha do usuário com a impressão do estado que ele viu.
 * Nada aqui cria lançamento, soma valores ou publica rentabilidade: é o registro auditável e reversível da decisão humana,
 * sempre vinculado ao conjunto de contas (escopo) marcado. Uma correspondência candidata é coincidência, nunca prova.
 */

const MEIOS: Record<string, string> = {
  pix: 'PIX',
  cip: 'Transferência (TED/CIP)',
  'transferencia-btg-envio': 'Envio para outra conta BTG',
  'transferencia-btg-recebimento': 'Recebimento de outra conta BTG'
}

const ROTULO_NATUREZA: Record<NaturezaFluxoIpc, string> = {
  'aporte-externo': 'Aporte (dinheiro que veio de fora)',
  'retirada-externa': 'Retirada (dinheiro que saiu para fora)',
  'transferencia-interna': 'Transferência entre as contas marcadas',
  'transferencia-entre-titulares': 'Transferência entre titulares',
  'nao-identificado': 'Não sei identificar'
}

const MOTIVO_RECUSA: Record<string, string> = {
  'interna-exige-contraparte-provada-no-escopo': 'Só vale quando o outro lado aparece em uma das contas marcadas.',
  'contraparte-dentro-do-escopo': 'O outro lado está dentro das contas marcadas, então não é dinheiro de fora.',
  'temporariamente-suspenso': 'Evidência temporariamente suspensa; decisão preservada.',
  'meio-sem-contraparte-possivel': 'Este tipo de movimento não tem outro lado a classificar.'
}

const MOTIVO_NAO_RESOLVIDO: Record<string, string> = {
  'temporariamente-suspenso': 'A evidência ou sua contraparte está temporariamente suspensa; a decisão foi preservada.',
  'sem-decisao': 'Sem decisão: continua não resolvido e não entra em nenhum cálculo.',
  'nao-identificado': 'Marcado como não identificado: continua não resolvido.',
  'sem-prova-de-contraparte': 'Falta a prova do outro lado nas contas marcadas: continua não resolvido.',
  'contradiz-evidencia-de-contraparte': 'Um extrato mais novo contradiz esta decisão: revise antes de confiar nela.'
}

function efeitoTexto(f: FluxoRevisaoIpc): string {
  switch (f.efeito.tipo) {
    case 'externo-entrada':
      return 'Neste conjunto de contas, seria tratado como dinheiro que entrou de fora (aporte).'
    case 'externo-saida':
      return 'Neste conjunto de contas, seria tratado como dinheiro que saiu para fora (retirada).'
    case 'interno':
      return 'Neste conjunto de contas, é movimento interno: não é aporte nem retirada.'
    case 'nao-resolvido':
      return MOTIVO_NAO_RESOLVIDO[f.efeito.motivo ?? 'sem-decisao'] ?? 'Continua não resolvido.'
  }
}

const reais = (centavos: number) => formatarMoedaExibicao((centavos / 100).toFixed(2))

function mesAno(iso: string): string {
  const [a, m] = iso.split('-')
  return a && m ? `${m}/${a}` : iso
}

function quando(iso: string): string {
  const [dia, hora] = iso.split(/[T ]/)
  return `${formatarDataExibicao(dia ?? iso)}${hora ? ` ${hora.slice(0, 5)}` : ''}`
}

function novaChave(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
}

type Estado = { tipo: 'carregando' } | { tipo: 'erro' } | { tipo: 'pronto'; dados: Extract<RevisaoFluxosContaIpc, { estado: 'ok' }> }
type Acao = { tipo: 'decidir'; natureza: NaturezaFluxoIpc } | { tipo: 'desfazer' }

export function RevisaoFluxosContaBtg() {
  const { mascarar } = useValoresOcultos()
  const [estado, setEstado] = useState<Estado>({ tipo: 'carregando' })
  const [escopo, setEscopo] = useState<string[] | undefined>(undefined)
  const [soSemDecisao, setSoSemDecisao] = useState(false)
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [confirmando, setConfirmando] = useState<Record<string, Acao | undefined>>({})
  const [mensagens, setMensagens] = useState<Record<string, string>>({})

  const api = window.aureon?.fluxosConta

  const carregar = useCallback(
    async (escopoPedido?: string[]) => {
      if (!api?.revisao) return
      try {
        const r = await api.revisao(escopoPedido ? { escopo: escopoPedido } : undefined)
        setEstado(r.estado === 'ok' ? { tipo: 'pronto', dados: r } : { tipo: 'erro' })
      } catch {
        setEstado({ tipo: 'erro' })
      }
    },
    [api]
  )

  useEffect(() => {
    void carregar(escopo)
  }, [carregar, escopo])

  if (!api?.revisao) return null
  if (estado.tipo === 'carregando') return null
  if (estado.tipo === 'erro') {
    return (
      <section className="pend-secao" data-testid="fluxos-conta-erro">
        <p className="alerta alerta--erro" role="alert">
          Não foi possível ler os movimentos da Conta BTG. Isso não significa que não haja nenhum.
        </p>
        <button type="button" className="botao-secundario" onClick={() => void carregar(escopo)}>
          Tentar de novo
        </button>
      </section>
    )
  }

  const dados = estado.dados
  if (dados.contas.length === 0) return <AvisoSuspensaoBtg cobertura={dados.coberturaBtg} />

  const alternarConta = (ref: string) => {
    const atual = new Set(dados.escopo)
    if (atual.has(ref)) {
      if (atual.size === 1) return // o escopo nunca fica vazio
      atual.delete(ref)
    } else atual.add(ref)
    setConfirmando({})
    setMensagens({})
    setEscopo([...atual].sort())
  }

  const executar = async (f: FluxoRevisaoIpc, acao: Acao) => {
    setOcupado(f.ref)
    setMensagens((m) => ({ ...m, [f.ref]: '' }))
    try {
      const base = { fluxoRef: f.ref, escopo: dados.escopo, impressao: f.impressao, chaveSolicitacao: novaChave() }
      const r = acao.tipo === 'decidir' ? await api.decidir({ ...base, natureza: acao.natureza }) : await api.desfazer(base)
      if (r.resultado === 'recusado') setMensagens((m) => ({ ...m, [f.ref]: r.mensagem }))
      else avisarPendenciasMudaram() // a contagem "sem decisão" entra no selo, na faixa e na Home
    } catch {
      setMensagens((m) => ({ ...m, [f.ref]: 'Não foi possível falar com o aplicativo. Nada foi alterado. Confira o estado atual e tente de novo.' }))
    } finally {
      setConfirmando((c) => ({ ...c, [f.ref]: undefined }))
      try {
        await carregar(escopo)
      } finally {
        setOcupado(null)
      }
    }
  }

  const fluxos = soSemDecisao ? dados.fluxos.filter((f) => f.natureza === null && !f.comprovadoPorDocumentos) : dados.fluxos
  const nomesEscopo = dados.contas.filter((c) => c.noEscopo).map((c) => c.rotulo).join(' + ')

  return (
    <section className="pend-secao" data-testid="fluxos-conta" aria-label="Movimentos da Conta BTG para revisar">
      <header className="pend-secao__cab">
        <h2 data-testid="fluxos-conta-cabecalho">Movimentos da Conta BTG para revisar</h2>
        <span className="pend-secao__origem">Conta Corrente BTG</span>
      </header>
      <p className="pend-decisao__resumo" data-testid="fluxos-conta-explicacao">
        Aqui você registra o que cada transferência foi. O Aureon só resolve sozinho o que os <b>documentos provam dos dois lados</b> (a transferência entre contas do mesmo titular); o resto ele <b>nunca decide sozinho</b>,
        e a sua decisão <b>não cria lançamento, não soma valores e não calcula rentabilidade</b>: é só o registro, que você pode desfazer. Sem decisão nem prova, o movimento fica <b>não resolvido</b> (nunca vale zero).
      </p>

      <fieldset className="pend-decisao" data-testid="fluxos-conta-escopo">
        <legend>Contas consideradas</legend>
        <p className="pend-dica">
          Cada decisão vale <b>só para o conjunto de contas marcado</b>. O mesmo movimento pode ser uma retirada para uma conta isolada e uma transferência interna para duas contas juntas.
        </p>
        <ul className="pend-linhas">
          {dados.contas.map((c) => (
            <li className="pend-linha" key={c.ref}>
              <label>
                <input type="checkbox" data-testid={`fluxos-conta-escopo-${c.ref}`} checked={c.noEscopo} disabled={ocupado !== null || (c.noEscopo && dados.escopo.length === 1)} onChange={() => alternarConta(c.ref)} />{' '}
                {c.rotulo}
                <span className="pend-dica">
                  {' '}
                  — extratos de {mesAno(c.coberturaInicio)} a {mesAno(c.coberturaFim)} · {c.totalFluxos} {c.totalFluxos === 1 ? 'movimento' : 'movimentos'} para revisar
                </span>
              </label>
            </li>
          ))}
        </ul>
        <p className="pend-dica" data-testid="fluxos-conta-escopo-atual">
          Cobertura atual: {nomesEscopo}.
        </p>
      </fieldset>

      <AvisoSuspensaoBtg cobertura={dados.coberturaBtg} />
      <p className="pend-dica" data-testid="fluxos-conta-resumo">
        {dados.resumo.total} {dados.resumo.total === 1 ? 'movimento' : 'movimentos'} · {dados.resumo.semDecisao} sem decisão · {dados.resumo.comDecisao} com decisão
        {dados.resumo.comprovadosPorDocumentos > 0 && ` · ${dados.resumo.comprovadosPorDocumentos} resolvidos pelos documentos`}
        {dados.resumo.movimentosDeAplicacao > 0 &&
          ` · ${dados.resumo.movimentosDeAplicacao} ${dados.resumo.movimentosDeAplicacao === 1 ? 'movimento de fundo ou renda fixa não precisa' : 'movimentos de fundos e renda fixa não precisam'} de decisão`}
      </p>
      <label className="pend-dica">
        <input type="checkbox" data-testid="fluxos-conta-so-sem-decisao" checked={soSemDecisao} onChange={(e) => setSoSemDecisao(e.target.checked)} /> Mostrar só os sem decisão
      </label>

      {fluxos.length === 0 ? (
        <p className="pend-dica" data-testid="fluxos-conta-vazio">
          {dados.fluxos.length === 0 ? 'Nenhum movimento deste conjunto de contas precisa de decisão.' : 'Todos os movimentos deste conjunto de contas já têm decisão.'}
        </p>
      ) : (
        <ul className="pend-decisoes">
          {fluxos.map((f) => {
            const acao = confirmando[f.ref]
            const msg = mensagens[f.ref]
            const ativa = f.natureza !== null
            return (
              <li className="pend-decisao" key={f.ref} data-testid={`fluxo-${f.ref}`} data-estado={ativa ? 'decidido' : undefined}>
                <div className="pend-decisao__topo">
                  <h3>
                    {formatarDataExibicao(f.data)} · {MEIOS[f.meio] ?? f.meio}
                  </h3>
                  <p className="pend-decisao__resumo" data-testid={`fluxo-${f.ref}-valor`}>
                    {f.sentido === 'entrada' ? 'Entrada' : 'Saída'} de {mascarar(reais(f.valorCentavos))}
                  </p>
                </div>
                <p className="pend-dica">
                  {f.conta} · extrato de {formatarDataExibicao(f.origem.periodoInicio)} a {formatarDataExibicao(f.origem.periodoFim)}, linha {f.origem.linha}
                </p>

                <p data-testid={`fluxo-${f.ref}-situacao`}>
                  {ativa ? (
                    <>
                      <b>Decisão: {ROTULO_NATUREZA[f.natureza as NaturezaFluxoIpc]}.</b>{' '}
                    </>
                  ) : f.comprovadoEntreTitulares ? (
                    <>
                      <b>Comprovado pelos documentos:</b> o outro lado é uma conta de outro titular (nome, valor, sentido e data conferem nos dois extratos). Só deixa de contar como entrada ou saída quando as duas contas estão na seleção.{' '}
                    </>
                  ) : f.comprovadoPorDocumentos ? (
                    <>
                      <b>Comprovado pelos documentos:</b> o outro lado é uma conta do mesmo titular em outra instituição (nome, valor e data conferem nos dois extratos).{' '}
                    </>
                  ) : null}
                  {efeitoTexto(f)}
                </p>

                <ul className="pend-linhas" data-testid={`fluxo-${f.ref}-candidatas`}>
                  {f.candidatas.length === 0 ? (
                    <li className="pend-linha">
                      <span className="pend-linha__evidencia">Nenhuma correspondência encontrada nos extratos importados: o outro lado deste movimento não está documentado.</span>
                    </li>
                  ) : (
                    f.candidatas.map((c, i) => (
                      <li className="pend-linha" key={i}>
                        <span className="pend-linha__evidencia">
                          Possível correspondência ({c.confianca === 'media' ? 'confiança média' : 'confiança baixa'}): {c.contraparte}, com a mesma data e o mesmo valor.{' '}
                          {c.alternativasNoOutroLado > 1
                            ? `Há ${c.alternativasNoOutroLado} lançamentos iguais do outro lado, então não dá para saber qual é. `
                            : ''}
                          É uma coincidência, não uma prova.
                        </span>
                      </li>
                    ))
                  )}
                </ul>

                {acao === undefined ? (
                  <div className="pend-linha__acao" role="group" aria-label="Decisão">
                    {f.opcoes
                      .filter((o) => o.motivoRecusa !== 'natureza-incompativel-com-o-sentido')
                      .map((o) => (
                        <button
                          type="button"
                          key={o.natureza}
                          className={o.natureza === f.natureza ? 'botao-primario' : 'botao-secundario'}
                          data-testid={`fluxo-${f.ref}-${o.natureza}`}
                          disabled={!o.permitida || ocupado !== null || o.natureza === f.natureza}
                          aria-pressed={o.natureza === f.natureza}
                          onClick={() => setConfirmando((c) => ({ ...c, [f.ref]: { tipo: 'decidir', natureza: o.natureza } }))}
                        >
                          {ROTULO_NATUREZA[o.natureza]}
                        </button>
                      ))}
                    {ativa && (
                      <button type="button" className="botao-secundario" data-testid={`fluxo-${f.ref}-desfazer`} disabled={ocupado !== null} onClick={() => setConfirmando((c) => ({ ...c, [f.ref]: { tipo: 'desfazer' } }))}>
                        Desfazer decisão
                      </button>
                    )}
                    {f.opcoes
                      .filter((o) => !o.permitida && o.motivoRecusa !== null && o.motivoRecusa !== 'natureza-incompativel-com-o-sentido')
                      .map((o) => (
                        <span className="pend-dica" key={o.natureza} data-testid={`fluxo-${f.ref}-${o.natureza}-motivo`}>
                          {ROTULO_NATUREZA[o.natureza]}: {MOTIVO_RECUSA[o.motivoRecusa as string] ?? 'Não disponível.'}
                        </span>
                      ))}
                  </div>
                ) : (
                  <div className="pend-linha__acao" data-testid={`fluxo-${f.ref}-confirmacao`}>
                    <p>
                      {acao.tipo === 'decidir'
                        ? `Registrar “${ROTULO_NATUREZA[acao.natureza]}” para ${nomesEscopo}? A decisão vale só para este conjunto de contas, não altera o extrato e pode ser desfeita.`
                        : `Desfazer a decisão deste movimento para ${nomesEscopo}? Ele volta a ficar sem decisão (não resolvido). O histórico é mantido.`}
                    </p>
                    <button type="button" className="botao-primario" data-testid={`fluxo-${f.ref}-confirmar`} disabled={ocupado !== null} onClick={() => void executar(f, acao)}>
                      Confirmar
                    </button>
                    <button type="button" className="botao-secundario" data-testid={`fluxo-${f.ref}-cancelar`} disabled={ocupado !== null} onClick={() => setConfirmando((c) => ({ ...c, [f.ref]: undefined }))}>
                      Cancelar
                    </button>
                  </div>
                )}
                {msg ? (
                  <p className="alerta alerta--erro" role="alert" data-testid={`fluxo-${f.ref}-mensagem`}>
                    {msg}
                  </p>
                ) : null}

                {f.historico.length > 0 && (
                  <details data-testid={`fluxo-${f.ref}-historico`}>
                    <summary>Histórico desta decisão ({f.historico.length})</summary>
                    <ul className="pend-linhas">
                      {f.historico.map((h, i) => (
                        <li className="pend-linha" key={i}>
                          <span className="pend-linha__evidencia">
                            {quando(h.alteradoEm)} — {h.estado === 'ativa' ? `Decisão registrada: ${ROTULO_NATUREZA[h.natureza]}` : 'Decisão desfeita'}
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
      )}
    </section>
  )
}
