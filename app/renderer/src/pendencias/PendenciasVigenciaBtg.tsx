import { useCallback, useState } from 'react'
import type { ConflitoVigenciaBtgIpc, PendenciasVigenciaBtgIpc } from '../../../application/ipc-contract'

/**
 * Conflitos de vigência dos extratos da Conta Corrente BTG (Pendências, QA-BTG-01). O backend decide tudo (conflito,
 * elegibilidade da adoção); aqui só se apresenta e se devolve a decisão com o token opaco de estado. Um extrato em conflito
 * NUNCA soma nos proventos: enquanto houver conflito o período não é "completo". Nada é apagado por nenhuma das decisões.
 */

const MOTIVOS: Record<ConflitoVigenciaBtgIpc['motivo'], string> = {
  'emissao-empatada': 'Este extrato cobre o mesmo período de um extrato em uso e foi emitido no mesmo minuto: o Aureon não sabe qual vale.',
  'sobreposicao-parcial': 'Este extrato cobre parte do período de um extrato em uso (não exatamente o mesmo período): o Aureon não mistura extratos.',
  'sobreposicao-multipla': 'Este extrato cobre períodos de mais de um extrato em uso: o Aureon não mistura extratos.',
  'emenda-de-saldo-incompativel-com-vizinhos': 'Este extrato é uma reemissão de um período já em uso, mas o saldo não encadeia com os extratos vizinhos: o Aureon não o adotou sozinho.',
  'continuidade-de-chave-nao-comprovada': 'Falta comprovar a continuidade desta conta com os documentos já importados. Os totais BTG estão suspensos.',
  outro: 'O Aureon não conseguiu decidir sozinho se este extrato vale.'
}

const MOTIVOS_NAO_ADOTAR: Record<NonNullable<ConflitoVigenciaBtgIpc['motivoNaoAdotar']>, string> = {
  'conflito-inexistente': 'O conflito não existe mais.',
  'estado-antigo': 'Os extratos mudaram: atualize a tela.',
  'sobreposicao-parcial-com-vigente': 'Não pode ser adotado: não cobre por inteiro o extrato em uso, e adotá-lo deixaria dias sem cobertura.',
  'emenda-de-saldo-incompativel': 'Não pode ser adotado: o saldo não encadeia com os extratos vizinhos.',
  'continuidade-nao-comprovada': 'Não pode ser adotado sem comprovar a continuidade da conta com o histórico.'
}

/** A pergunta em linguagem simples, por tipo de conflito. Nenhum valor ou posição provisória é criado; só explica o que o backend já decidiu. */
const PERGUNTA: Record<ConflitoVigenciaBtgIpc['motivo'], string> = {
  'emissao-empatada': 'Recebemos duas versões do extrato BTG deste período e não dá para saber qual vale. Escolha qual usar.',
  'sobreposicao-parcial': 'Recebemos duas versões do extrato BTG que cobrem períodos parecidos, mas não iguais, e elas não batem. Escolha qual usar.',
  'sobreposicao-multipla': 'Este extrato BTG cobre o período de mais de um extrato que já temos, e eles não batem. Escolha qual usar.',
  'emenda-de-saldo-incompativel-com-vizinhos': 'Recebemos uma nova versão do extrato BTG deste período, mas o saldo dela não encaixa com os extratos vizinhos. Escolha qual usar.',
  'continuidade-de-chave-nao-comprovada': 'Não conseguimos confirmar que este extrato BTG é da mesma conta dos anteriores. Confirme antes de usá-lo.',
  outro: 'Recebemos duas versões do extrato BTG deste período e o Aureon não conseguiu decidir sozinho. Escolha qual usar.'
}

function data(iso: string): string {
  const [a, m, d] = iso.split('-')
  return `${d}/${m}/${a}`
}

function emissao(iso: string): string {
  // `emitidoEm` vem da Capa (hora local do documento): exibição fiel, sem conversão de fuso.
  const [dia, hora] = iso.split(/[T ]/)
  return `${data(dia ?? iso)}${hora ? ` ${hora.slice(0, 5)}` : ''}`
}

interface Props {
  dados: PendenciasVigenciaBtgIpc
  onAtualizar: () => Promise<void>
  /** Chamado após uma decisão CONFIRMADA pelo servidor (para atualizar contagens fora desta tela). */
  onDecidido?: () => void
}

export function PendenciasVigenciaBtg({ dados, onAtualizar, onDecidido }: Props) {
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [confirmando, setConfirmando] = useState<Record<string, 'adotar' | 'descartar' | undefined>>({})
  const [mensagens, setMensagens] = useState<Record<string, { texto: string; revisao: boolean }>>({})

  const decidir = useCallback(
    async (c: ConflitoVigenciaBtgIpc, decisao: 'adotar' | 'descartar') => {
      setOcupado(c.ref)
      setMensagens((a) => ({ ...a, [c.ref]: { texto: '', revisao: false } }))
      try {
        const r = await window.aureon.vigenciaBtg.aplicar({ ref: c.ref, impressao: c.impressao, decisao })
        if (r.resultado !== 'recusado') onDecidido?.()
        if (r.resultado === 'recusado') setMensagens((a) => ({ ...a, [c.ref]: { texto: r.mensagem, revisao: r.requerRevisao } }))
      } catch {
        setMensagens((a) => ({ ...a, [c.ref]: { texto: 'Não foi possível falar com o aplicativo. Nada foi alterado. Confira o estado atual e tente de novo.', revisao: true } }))
      } finally {
        setConfirmando((a) => ({ ...a, [c.ref]: undefined }))
        try {
          await onAtualizar()
        } finally {
          setOcupado(null)
        }
      }
    },
    [onAtualizar, onDecidido]
  )

  if (dados.estado === 'erro') {
    return (
      <section className="pend-secao" data-testid="pendencias-btg-erro">
        <p className="alerta alerta--erro" role="alert">
          Não foi possível ler os conflitos de versão em uso dos extratos BTG. Isso não significa que não haja nenhum.
        </p>
        <button type="button" className="botao-secundario" onClick={() => void onAtualizar()}>
          Tentar de novo
        </button>
      </section>
    )
  }
  if (dados.conflitos.length === 0) return null
  const n = dados.conflitos.length

  return (
    <section className="pend-secao" data-testid="pendencias-btg" aria-label="Extratos BTG em conflito de versão">
      <header className="pend-secao__cab">
        <h2 data-testid="pendencias-btg-cabecalho">
          {n} {n === 1 ? 'extrato BTG em conflito de versão' : 'extratos BTG em conflito de versão'}
        </h2>
        <span className="pend-secao__origem">Extratos BTG</span>
      </header>
      <p className="pend-decisao__resumo" data-testid="pendencias-btg-explicacao">
        Estes extratos da Conta Corrente BTG não entram em nenhum total: o Aureon nunca soma documentos conflitantes nem escolhe sozinho uma emissão. Enquanto houver conflito, os
        proventos dos períodos afetados <b>não estão completos</b>. Sua decisão não apaga nada.
      </p>
      <ul className="pend-decisoes">
        {dados.conflitos.map((c) => {
          const msg = mensagens[c.ref]
          const acao = confirmando[c.ref]
          return (
            <li className="pend-decisao" key={c.ref} data-testid={`pendencias-btg-${c.ref}`}>
              <div className="pend-decisao__topo">
                <h3>
                  {c.conta}: {data(c.periodoInicio)} a {data(c.periodoFim)}
                </h3>
                <p className="pend-decisao__resumo">Emitido em {emissao(c.emitidoEm)}</p>
              </div>
              <p className="pend-decisao__pergunta" data-testid={`pendencias-btg-${c.ref}-pergunta`}>
                <b>{PERGUNTA[c.motivo]}</b>
              </p>
              <p className="pend-decisao__resumo" data-testid={`pendencias-btg-${c.ref}-impacto`}>
                Até você escolher, os proventos de {data(c.periodoInicio)} a {data(c.periodoFim)} ficam <b>incompletos</b> — e nenhum valor provisório é usado no lugar.
              </p>
              <p data-testid={`pendencias-btg-${c.ref}-motivo`}>{MOTIVOS[c.motivo]}</p>
              <p className="pend-decisao__resumo">O que cada versão contém:</p>
              <ul className="pend-linhas">
                <li className="pend-linha">
                  <span className="pend-linha__evidencia" data-testid={`pendencias-btg-${c.ref}-creditos`}>
                    {c.creditosNoExtrato === 0
                      ? 'Nenhum crédito de provento identificado neste extrato.'
                      : `${c.creditosNoExtrato} ${c.creditosNoExtrato === 1 ? 'crédito de provento identificado' : 'créditos de proventos identificados'} neste extrato — não contabilizados.`}
                  </span>
                </li>
                {c.vigentesSobrepostos.map((v, i) => (
                  <li className="pend-linha" key={i}>
                    <span className="pend-linha__evidencia">
                      Extrato que está em uso: {data(v.periodoInicio)} a {data(v.periodoFim)}, emitido em {emissao(v.emitidoEm)}
                    </span>
                  </li>
                ))}
                {c.vigentesSobrepostos.length > 0 && (
                  <li className="pend-linha">
                    <span className="pend-linha__evidencia">
                      {c.diasDivergentes === 0 ? 'Nenhum dia com conteúdo diferente na região em comum.' : `${c.diasDivergentes} ${c.diasDivergentes === 1 ? 'dia' : 'dias'} com conteúdo diferente na região em comum.`}
                    </span>
                  </li>
                )}
              </ul>

              {acao === undefined ? (
                <div className="pend-linha__acao">
                  <button type="button" className="botao-primario" data-testid={`pendencias-btg-${c.ref}-adotar`} disabled={!c.podeAdotar || ocupado !== null} onClick={() => setConfirmando((a) => ({ ...a, [c.ref]: 'adotar' }))}>
                    Usar este extrato
                  </button>
                  <button type="button" className="botao-secundario" data-testid={`pendencias-btg-${c.ref}-descartar`} disabled={ocupado !== null} onClick={() => setConfirmando((a) => ({ ...a, [c.ref]: 'descartar' }))}>
                    Manter o que já está em uso
                  </button>
                  {!c.podeAdotar && c.motivoNaoAdotar && (
                    <span className="pend-dica" data-testid={`pendencias-btg-${c.ref}-nao-adotar`}>
                      {MOTIVOS_NAO_ADOTAR[c.motivoNaoAdotar]}
                    </span>
                  )}
                </div>
              ) : (
                <div className="pend-linha__acao" data-testid={`pendencias-btg-${c.ref}-confirmacao`}>
                  <p>
                    {acao === 'adotar'
                      ? 'Adotar este extrato substitui o extrato em uso sobreposto por inteiro (ele fica preservado como substituído) e passa a contar nos proventos. Confirma?'
                      : 'Descartar este extrato o mantém preservado, mas fora de todos os totais; os proventos que só ele contém continuarão sem entrar. Confirma?'}
                  </p>
                  <button type="button" className="botao-primario" data-testid={`pendencias-btg-${c.ref}-confirmar`} disabled={ocupado !== null} onClick={() => void decidir(c, acao)}>
                    Confirmar
                  </button>
                  <button type="button" className="botao-secundario" disabled={ocupado !== null} onClick={() => setConfirmando((a) => ({ ...a, [c.ref]: undefined }))}>
                    Cancelar
                  </button>
                </div>
              )}
              {msg?.texto && (
                <p className="alerta alerta--erro" role="alert" data-testid={`pendencias-btg-${c.ref}-mensagem`}>
                  {msg.texto}
                </p>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
