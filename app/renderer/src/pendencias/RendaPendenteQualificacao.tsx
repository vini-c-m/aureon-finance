import { AvisoSuspensaoBtg } from '../AvisoSuspensaoBtg'
import { useCallback, useState } from 'react'
import type { PendenciaQualificacaoRendaIpc, PendenciasQualificacaoRendaIpc } from '../../../application/ipc-contract'
import { formatarDataExibicao, formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { BotaoRevisarDepois, useAdiadas } from './RevisarDepois'

/**
 * O JCP sem qualificação COMPROVADO pelo razão do próprio extrato já entra em Meus Proventos sem passar por aqui; esta lista só
 * recebe o que o documento não comprova.
 * F13 (G1a — decisão do usuário): linhas "JUROS S/ CAPITAL S/ {ativo}" sem qualificação
 * comprovadamente ambíguas entre à vista e aluguel (o próprio corpus real já mostrou um caso de cada lado com valores
 * idênticos em meses diferentes). Nunca escolhidas automaticamente por nome de ativo ou repetição de valor — só por
 * decisão humana explícita, com evidência obrigatória. o crédito já conta como JCP enquanto pendente; a decisão registra só o mecanismo.
 * Dados vêm do pai (mesmo padrão de `PendenciasVigenciaBtg`): participa da contagem de
 * "decisões pendentes" e do estado "Tudo certo" — diferente de `ConciliacaoPagamentosCartao`/`RevisaoFluxosContaBtg`,
 * que são revisões nunca bloqueantes.
 */

/**
 * A pessoa não precisa mais redigir uma "evidência" — escolhe uma opção simples (e, se quiser, acrescenta uma observação). O Aureon grava a
 * decisão econômica (à vista ou aluguel) e o MOTIVO escolhido como a evidência rastreável; a distinção econômica e a auditoria seguem as mesmas.
 * Se nenhuma opção couber, "Revisar depois" deixa a pendência aberta (nada é decidido por palpite).
 */
type Decisao = 'a-vista' | 'aluguel'
const OPCOES_MOTIVO: Record<Decisao, ReadonlyArray<{ id: string; rotulo: string; texto: string }>> = {
  'a-vista': [
    { id: 'minha-carteira', rotulo: 'As ações eram minhas, na minha carteira', texto: 'Ações próprias em carteira na data do crédito (confirmado pelo usuário)' },
    { id: 'extrato-corretora', rotulo: 'Conferi no extrato ou informe da corretora', texto: 'Conferido no extrato ou informe da corretora (confirmado pelo usuário)' },
    { id: 'outro-comprovante', rotulo: 'Tenho outro comprovante', texto: 'Outro comprovante do usuário indica pagamento à vista' }
  ],
  aluguel: [
    { id: 'emprestadas', rotulo: 'As ações estavam emprestadas (aluguel)', texto: 'Ações emprestadas em aluguel na data do crédito (confirmado pelo usuário)' },
    { id: 'extrato-corretora', rotulo: 'Conferi no extrato ou informe da corretora', texto: 'Conferido no extrato ou informe da corretora (confirmado pelo usuário)' },
    { id: 'outro-comprovante', rotulo: 'Tenho outro comprovante', texto: 'Outro comprovante do usuário indica pagamento de aluguel' }
  ]
}

const ativo = (p: PendenciaQualificacaoRendaIpc) => (p.ativo.tipo === 'ticker' ? p.ativo.ticker : p.ativo.identificacao)
const reais = (v: string) => formatarMoedaExibicao(v)

interface Props {
  dados: PendenciasQualificacaoRendaIpc
  onAtualizar: () => Promise<void>
}

export function RendaPendenteQualificacao({ dados, onAtualizar }: Props) {
  const { mascarar } = useValoresOcultos()
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [decisaoEscolhida, setDecisaoEscolhida] = useState<Record<string, 'a-vista' | 'aluguel' | undefined>>({})
  const [motivo, setMotivo] = useState<Record<string, string | undefined>>({})
  const [observacao, setObservacao] = useState<Record<string, string>>({})
  const adiadas = useAdiadas()
  const [mensagens, setMensagens] = useState<Record<string, string>>({})

  const api = window.aureon?.rendasRecebidas

  const confirmar = useCallback(
    async (p: PendenciaQualificacaoRendaIpc) => {
      const decisao = decisaoEscolhida[p.ref]
      const opcao = decisao ? OPCOES_MOTIVO[decisao].find((o) => o.id === motivo[p.ref]) : undefined
      const nota = (observacao[p.ref] ?? '').trim()
      const texto = opcao ? (nota !== '' ? `${opcao.texto}. Observação: ${nota}` : opcao.texto) : ''
      if (!decisao || !opcao || !api?.decidirQualificacao) return
      setOcupado(p.ref)
      setMensagens((a) => ({ ...a, [p.ref]: '' }))
      try {
        const r = await api.decidirQualificacao({ ref: p.ref, decisao, evidencia: texto })
        if (r.resultado === 'recusado') {
          setMensagens((a) => ({ ...a, [p.ref]: r.mensagem }))
          return
        }
      } catch {
        setMensagens((a) => ({ ...a, [p.ref]: 'Não foi possível falar com o aplicativo. Nada foi alterado. Confira o estado atual e tente de novo.' }))
        return
      } finally {
        setOcupado(null)
      }
      await onAtualizar()
    },
    [api, decisaoEscolhida, motivo, observacao, onAtualizar]
  )

  if (dados.estado === 'erro') {
    return (
      <section className="pend-secao" data-testid="renda-pendente-qualificacao-erro">
        <p className="alerta alerta--erro" role="alert">
          Não foi possível ler as linhas de renda pendentes de qualificação. Isso não significa que não haja nenhuma.
        </p>
        <button type="button" className="botao-secundario" onClick={() => void onAtualizar()}>
          Tentar de novo
        </button>
      </section>
    )
  }
  if (dados.pendentes.length === 0) return <AvisoSuspensaoBtg cobertura={dados.coberturaBtg} />
  const n = dados.pendentes.length

  return (
    <section className="pend-secao" data-testid="renda-pendente-qualificacao" aria-label="Juros sobre capital próprio BTG a confirmar">
      <header className="pend-secao__cab">
        <h2 data-testid="renda-pendente-qualificacao-cabecalho">
          {n} {n === 1 ? 'crédito de juros sobre capital próprio a confirmar' : 'créditos de juros sobre capital próprio a confirmar'}
        </h2>
        <span className="pend-secao__origem">Rendas BTG</span>
      </header>
      <p className="pend-decisao__resumo" data-testid="renda-pendente-qualificacao-explicacao">
        {n === 1 ? 'Este crédito parece' : 'Estes créditos parecem'} juros sobre capital próprio (JCP), mas o Aureon não conseguiu confirmar no próprio
        extrato (aba Renda Variável). O valor <b>já está contado como JCP</b> em Meus Proventos e nas Receitas identificadas. Se quiser registrar de onde
        {n === 1 ? 'ele veio' : 'cada um veio'}, informe o mecanismo: ações da sua carteira (<b>à vista</b>) ou ações suas emprestadas (<b>aluguel</b>). A
        resposta não muda o total. Nada é apagado.
      </p>
      <AvisoSuspensaoBtg cobertura={dados.coberturaBtg} />
      <ul className="pend-decisoes">
        {dados.pendentes.map((p) => {
          const decisao = decisaoEscolhida[p.ref]
          const msg = mensagens[p.ref]
          return (
            <li className="pend-decisao" key={p.ref} data-testid={`renda-pendente-qualificacao-${p.ref}`}>
              <div className="pend-decisao__topo">
                <h3>
                  {ativo(p)} — {formatarDataExibicao(p.dataCredito)}
                </h3>
                <p className="pend-decisao__resumo">{mascarar(reais(p.valor))}</p>
              </div>
              <fieldset className="pend-linha__acao">
                <label>
                  <input
                    type="radio"
                    name={`decisao-${p.ref}`}
                    data-testid={`renda-pendente-qualificacao-${p.ref}-a-vista`}
                    checked={decisao === 'a-vista'}
                    onChange={() => { setDecisaoEscolhida((a) => ({ ...a, [p.ref]: 'a-vista' })); setMotivo((a) => ({ ...a, [p.ref]: undefined })) }}
                  />{' '}
                  À vista (ações da minha carteira)
                </label>
                <label>
                  <input
                    type="radio"
                    name={`decisao-${p.ref}`}
                    data-testid={`renda-pendente-qualificacao-${p.ref}-aluguel`}
                    checked={decisao === 'aluguel'}
                    onChange={() => { setDecisaoEscolhida((a) => ({ ...a, [p.ref]: 'aluguel' })); setMotivo((a) => ({ ...a, [p.ref]: undefined })) }}
                  />{' '}
                  Aluguel (ações minhas emprestadas)
                </label>
                {decisao && (
                  <>
                    <label>
                      Como você confirmou?{' '}
                      <select
                        data-testid={`renda-pendente-qualificacao-${p.ref}-motivo`}
                        value={motivo[p.ref] ?? ''}
                        onChange={(e) => setMotivo((a) => ({ ...a, [p.ref]: e.target.value || undefined }))}
                      >
                        <option value="">Escolha…</option>
                        {OPCOES_MOTIVO[decisao].map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.rotulo}
                          </option>
                        ))}
                      </select>
                    </label>
                    <input
                      type="text"
                      aria-label={`Observação opcional para ${ativo(p)}`}
                      placeholder="Observação (opcional)"
                      data-testid={`renda-pendente-qualificacao-${p.ref}-observacao`}
                      value={observacao[p.ref] ?? ''}
                      onChange={(e) => setObservacao((a) => ({ ...a, [p.ref]: e.target.value }))}
                    />
                  </>
                )}
                <button
                  type="button"
                  className="botao-primario"
                  data-testid={`renda-pendente-qualificacao-${p.ref}-confirmar`}
                  disabled={!decisao || !motivo[p.ref] || ocupado !== null}
                  onClick={() => void confirmar(p)}
                >
                  Confirmar decisão
                </button>
                <BotaoRevisarDepois tipo="jcp" refPendencia={p.ref} adiada={adiadas.adiada('jcp', p.ref)} alternar={adiadas.alternar} testId={`renda-pendente-qualificacao-${p.ref}-depois`} desabilitado={ocupado !== null} />
              </fieldset>
              {msg && (
                <p className="alerta alerta--erro" role="alert" data-testid={`renda-pendente-qualificacao-${p.ref}-mensagem`}>
                  {msg}
                </p>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
