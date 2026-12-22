import { useCallback, useState } from 'react'
import type { GrupoVigenciaSantanderIpc, PendenciasVigenciaSantanderIpc, ResultadoVigenciaSantanderIpc } from '../../../application/ipc-contract'
import { formatarMesAno, formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'

/**
 * Resolução da vigência dos extratos Santander (Pendências) — SEPARADA das pendências de itens. O backend
 * decide tudo (estado, elegibilidade, diferenças); aqui só se apresenta e se devolve a escolha com o token
 * opaco de estado. Nada de conta, hash, ID ou JSON na tela. O filtro por vigência ainda NÃO está ativo:
 * decidir não muda nenhum total. Após cada ação a tela relê o estado; se o servidor recusar por estado antigo
 * (ou a decisão tiver sido invalidada por extrato novo), pede NOVA revisão — nunca reaplica a escolha anterior.
 */

const ESTADOS: Record<string, string> = {
  vigente: 'Vigente',
  equivalente: 'Mesmo conteúdo do que está em uso',
  contido: 'Cobre menos dias (contido)',
  substituido: 'Substituído',
  conflito: 'Em conflito',
  registrado: 'Ainda não avaliado'
}

function formatarImportacao(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR')
}

function dia(data: string): string {
  const [, mes, d] = data.split('-')
  return `${d}/${mes}`
}

interface Props {
  dados: PendenciasVigenciaSantanderIpc
  /** Relê o estado atual (Pendências recarrega itens e vigência). */
  onAtualizar: () => Promise<void>
}

export function PendenciasVigenciaSantander({ dados, onAtualizar }: Props) {
  const { mascarar } = useValoresOcultos()
  const [escolha, setEscolha] = useState<Record<string, string>>({})
  const [reconhece, setReconhece] = useState<Record<string, boolean>>({})
  const [aberto, setAberto] = useState<Record<string, boolean>>({})
  const [confirmandoRevogacao, setConfirmandoRevogacao] = useState<Record<string, boolean>>({})
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [mensagens, setMensagens] = useState<Record<string, { texto: string; revisao: boolean }>>({})

  const limparGrupo = useCallback((grupo: string) => {
    setEscolha((a) => ({ ...a, [grupo]: '' }))
    setReconhece((a) => ({ ...a, [grupo]: false }))
    setConfirmandoRevogacao((a) => ({ ...a, [grupo]: false }))
  }, [])

  /** Nunca aplica em silêncio: qualquer recusa relê o estado e, se ele mudou, exige nova revisão. */
  const executar = useCallback(
    async (grupo: string, chamada: () => Promise<ResultadoVigenciaSantanderIpc>) => {
      setOcupado(grupo)
      setMensagens((a) => ({ ...a, [grupo]: { texto: '', revisao: false } }))
      try {
        const r = await chamada()
        limparGrupo(grupo)
        if (r.resultado === 'recusado') {
          setMensagens((a) => ({ ...a, [grupo]: { texto: r.mensagem, revisao: r.requerRevisao } }))
        }
      } catch {
        limparGrupo(grupo)
        setMensagens((a) => ({ ...a, [grupo]: { texto: 'Não foi possível falar com o aplicativo. Nada foi alterado. Confira o estado atual e tente de novo.', revisao: true } }))
      } finally {
        try {
          await onAtualizar()
        } finally {
          setOcupado(null)
        }
      }
    },
    [limparGrupo, onAtualizar]
  )

  if (dados.estado === 'erro') {
    return (
      <section className="pend-secao" data-testid="vigencia-santander">
        <header className="pend-secao__cab">
          <h2>Extratos Santander — qual vale</h2>
        </header>
        <p className="alerta alerta--erro" role="alert" data-testid="vigencia-erro">
          Não foi possível carregar as decisões de versão em uso dos extratos Santander. Isso não significa que não haja nenhuma.
        </p>
        <button type="button" className="botao-secundario" data-testid="vigencia-tentar-de-novo" onClick={() => void onAtualizar()}>
          Tentar de novo
        </button>
      </section>
    )
  }
  if (dados.grupos.length === 0) return null

  const total = dados.grupos.filter((g) => g.estado !== 'decidido').length

  return (
    <section className="pend-secao" data-testid="vigencia-santander" aria-label="Qual extrato Santander vale">
      <header className="pend-secao__cab">
        <h2 data-testid="vigencia-cabecalho">
          {total > 0
            ? `${total} ${total === 1 ? 'decisão de versão em uso precisa' : 'decisões de versão em uso precisam'} de você`
            : 'Decisões de versão em uso registradas'}
        </h2>
        <span className="pend-secao__origem">Extratos Santander</span>
      </header>
      <p className="pend-secao__nota" data-testid="vigencia-aviso-filtro">
        {!dados.filtroAtivo &&
          'O filtro de versão em uso ainda não está ativo: sua decisão não muda nenhum total, e nada é apagado.'}
        {dados.filtroAtivo &&
          dados.santanderIndeterminado &&
          'A verificação da versão em uso falhou agora: os totais de Home e Financeiro estão temporariamente SEM o Santander (indeterminados), até a verificação ser restabelecida. Sua decisão aqui continua sendo registrada normalmente e nada é apagado.'}
        {dados.filtroAtivo &&
          !dados.santanderIndeterminado &&
          'O filtro de versão em uso está ATIVO: sua decisão pode mudar os totais confirmados de Home e Financeiro. Enquanto um mês estiver em conflito, os totais usam uma versão provisória. Nada é apagado.'}
      </p>
      <ul className="pend-decisoes">
        {dados.grupos.map((g) => (
          <GrupoCard
            key={g.grupo}
            g={g}
            mascarar={mascarar}
            ocupado={ocupado === g.grupo}
            escolhaAtual={escolha[g.grupo] ?? ''}
            reconhecido={reconhece[g.grupo] ?? false}
            detalhes={aberto[g.grupo] ?? false}
            confirmandoRevogacao={confirmandoRevogacao[g.grupo] ?? false}
            mensagem={mensagens[g.grupo]}
            onEscolher={(ref) => {
              setEscolha((a) => ({ ...a, [g.grupo]: ref }))
              setReconhece((a) => ({ ...a, [g.grupo]: false }))
            }}
            onReconhecer={(v) => setReconhece((a) => ({ ...a, [g.grupo]: v }))}
            onDetalhes={() => setAberto((a) => ({ ...a, [g.grupo]: !(a[g.grupo] ?? false) }))}
            onConfirmarRevogacao={(v) => setConfirmandoRevogacao((a) => ({ ...a, [g.grupo]: v }))}
            executar={(chamada) => void executar(g.grupo, chamada)}
          />
        ))}
      </ul>
    </section>
  )
}

interface CardProps {
  g: GrupoVigenciaSantanderIpc
  mascarar: (v: string) => string
  ocupado: boolean
  escolhaAtual: string
  reconhecido: boolean
  detalhes: boolean
  confirmandoRevogacao: boolean
  mensagem: { texto: string; revisao: boolean } | undefined
  onEscolher: (ref: string) => void
  onReconhecer: (v: boolean) => void
  onDetalhes: () => void
  onConfirmarRevogacao: (v: boolean) => void
  executar: (chamada: () => Promise<ResultadoVigenciaSantanderIpc>) => void
}

function GrupoCard({ g, mascarar, ocupado, escolhaAtual, reconhecido, detalhes, confirmandoRevogacao, mensagem, onEscolher, onReconhecer, onDetalhes, onConfirmarRevogacao, executar }: CardProps) {
  const inativasSeEscolhido = (ref: string): Record<string, number> => {
    const r: Record<string, number> = {}
    for (const e of g.extratos) if (e.ref !== ref && e.correcoesManuais > 0) r[e.ref] = e.correcoesManuais
    return r
  }
  const inativas = escolhaAtual ? inativasSeEscolhido(escolhaAtual) : {}
  const totalInativas = Object.values(inativas).reduce((s, n) => s + n, 0)
  const rotulo = (ref: string) => g.extratos.find((e) => e.ref === ref)?.rotulo ?? ref
  const podeConfirmar = escolhaAtual !== '' && (totalInativas === 0 || reconhecido) && !ocupado

  const naoReconhecidasPorExtrato = g.extratos.filter((e) => e.estado !== 'vigente' && e.correcoesManuais > 0)
  const reconhecerInativas: Record<string, number> = {}
  for (const e of naoReconhecidasPorExtrato) reconhecerInativas[e.ref] = e.correcoesManuais
  const totalReconhecer = Object.values(reconhecerInativas).reduce((s, n) => s + n, 0)

  return (
    <li className="pend-decisao" data-testid={`vigencia-grupo-${g.grupo}`} data-estado={g.estado}>
      <div className="pend-decisao__topo">
      <h3>{formatarMesAno({ ano: g.ano, mes: g.mes })} — extratos Santander</h3>
      <p className="pend-decisao__resumo" data-testid={`vigencia-resumo-${g.grupo}`}>
        {g.estado === 'em-conflito' && `${g.extratos.length} extratos divergem entre si e o Aureon não escolheu qual vale.`}
        {g.estado === 'correcoes-inativas' && `${g.correcoesNaoReconhecidas} ${g.correcoesNaoReconhecidas === 1 ? 'correção sua está' : 'correções suas estão'} em extrato que não é o que está em uso.`}
        {g.estado === 'decidido' && 'Decisão registrada.'}
      </p>

      {g.decisaoInvalidadaPorNovoExtrato && (
        <p className="alerta alerta--erro" role="status" data-testid={`vigencia-revisao-${g.grupo}`}>
          Chegou um extrato novo depois da sua decisão anterior. Ela não vale mais e não foi reaplicada: revise e decida de novo.
        </p>
      )}
      {mensagem?.texto && (
        <p className="alerta alerta--erro" role="alert" data-testid={`vigencia-mensagem-${g.grupo}`} data-revisao={mensagem.revisao ? 'sim' : 'nao'}>
          {mensagem.texto}
          {mensagem.revisao && ' Reveja os dados atualizados abaixo antes de confirmar.'}
        </p>
      )}
      </div>

      <div className="pend-decisao__evidencia">
      <ul className="pend-evidencias" data-testid={`vigencia-extratos-${g.grupo}`}>
        {g.extratos.map((e) => (
          <li className="pend-evidencia" key={e.ref} data-testid={`vigencia-extrato-${g.grupo}-${e.ref}`}>
            <span>
              <b>{e.rotulo}</b> · {e.nomeArquivo ?? 'arquivo sem nome registrado'} · importado em {formatarImportacao(e.importadoEm)} · {e.movimentacoes} movimentações ·{' '}
              {e.coberturaAte ? `tabela de saldos até ${dia(e.coberturaAte)} (indício de cobertura)` : 'sem tabela de saldos (cobertura indeterminada)'} · {ESTADOS[e.estado] ?? e.estado}
              {e.correcoesManuais > 0 && ` · ${e.correcoesManuais} ${e.correcoesManuais === 1 ? 'correção sua' : 'correções suas'}`}
            </span>
          </li>
        ))}
      </ul>

      {g.totalDiasDivergentes > 0 && (
        <div className="pend-diferencas" data-testid={`vigencia-diferencas-${g.grupo}`}>
          <p className="pend-nota">
            {g.totalDiasDivergentes} {g.totalDiasDivergentes === 1 ? 'dia diverge' : 'dias divergem'} entre os extratos
            {g.totalDiasDivergentes > g.diasDivergentes.length && ` (mostrando ${g.diasDivergentes.length})`}.
          </p>
          <button type="button" className="botao-secundario" data-testid={`vigencia-detalhes-${g.grupo}`} onClick={onDetalhes}>
            {detalhes ? 'Ocultar detalhes' : 'Ver detalhes'}
          </button>
          {detalhes && (
            <ul className="pend-evidencias">
              {g.diasDivergentes.map((d) => (
                <li className="pend-evidencia" key={d.data} data-testid={`vigencia-dia-${g.grupo}-${d.data}`}>
                  <span>
                    <b>{dia(d.data)}</b>:{' '}
                    {d.porExtrato.map((p) => `${rotulo(p.ref)}: ${p.movimentacoes} mov., líquido ${mascarar(formatarMoedaExibicao(p.liquido))}`).join(' · ')}
                    {d.itens.length > 0 ? (
                      <ul>
                        {d.itens.map((i, k) => (
                          <li key={k}>
                            {i.descricao} — {mascarar(formatarMoedaExibicao(i.valor))}: {i.porExtrato.map((p) => `${rotulo(p.ref)} ×${p.quantidade}`).join(' · ')}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <em> (a diferença está no conteúdo dos lançamentos, sem item isolável)</em>
                    )}
                    {d.itensTruncados && <em> (há mais itens)</em>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      </div>

      <div className="pend-decisao__acao">
      {g.decisaoAtiva && (
        <div className="pend-registrada" data-testid={`vigencia-decisao-${g.grupo}`}>
          <p>
            {g.decisaoAtiva.tipo === 'escolher-documento'
              ? `Decisão registrada: usar o ${g.decisaoAtiva.ref ? rotulo(g.decisaoAtiva.ref) : 'extrato escolhido'}. Os demais ficam substituídos (nada foi apagado).`
              : `Decisão registrada: manter o ${g.decisaoAtiva.ref ? rotulo(g.decisaoAtiva.ref) : 'extrato em uso'} e deixar inativas as correções dos demais.`}
          </p>
          {!confirmandoRevogacao ? (
            <button type="button" className="botao-secundario" data-testid={`vigencia-revogar-${g.grupo}`} disabled={ocupado} onClick={() => onConfirmarRevogacao(true)}>
              Revogar decisão
            </button>
          ) : (
            <p>
              Revogar volta este mês ao estado pela regra; nada é apagado e suas correções continuam onde estão.{' '}
              <button
                type="button"
                className="botao-primario"
                data-testid={`vigencia-confirmar-revogacao-${g.grupo}`}
                disabled={ocupado}
                onClick={() => executar(() => window.aureon.vigenciaSantander.revogar({ grupo: g.grupo, impressao: g.impressao, decisao: g.decisaoAtiva!.id }))}
              >
                Confirmar revogação
              </button>{' '}
              <button type="button" className="botao-secundario" onClick={() => onConfirmarRevogacao(false)}>
                Cancelar
              </button>
            </p>
          )}
        </div>
      )}

      <fieldset className="pend-escolha" disabled={ocupado} data-testid={`vigencia-escolha-${g.grupo}`}>
        <legend>{g.decisaoAtiva ? 'Alterar a decisão' : 'Qual extrato vale?'}</legend>
        {g.extratos.map((e) => (
          <label key={e.ref} className={`pend-opcao${escolhaAtual === e.ref ? ' pend-opcao--sel' : ''}${!e.podeSerEscolhido ? ' pend-opcao--off' : ''}`}>
            <input
              type="radio"
              name={`escolha-${g.grupo}`}
              data-testid={`vigencia-opcao-${g.grupo}-${e.ref}`}
              checked={escolhaAtual === e.ref}
              disabled={!e.podeSerEscolhido}
              onChange={() => onEscolher(e.ref)}
            />{' '}
            <span>
              Usar o {e.rotulo}
              {!e.podeSerEscolhido &&
                (e.motivoNaoEscolhido === 'menor-cobertura' ? ' (cobre menos dias que outro extrato: tiraria movimentos dos totais)' : ' (ainda não avaliado)')}
            </span>
          </label>
        ))}
        {!escolhaAtual && <p className="pend-dica">Escolha um extrato para habilitar a confirmação.</p>}
        {escolhaAtual && (
          <div data-testid={`vigencia-impacto-${g.grupo}`}>
            <p>Ao usar o {rotulo(escolhaAtual)}, os demais ficam substituídos. Nada é apagado nem copiado entre lançamentos.</p>
            {totalInativas > 0 && (
              <>
                <p data-testid={`vigencia-inativas-${g.grupo}`}>
                  {totalInativas} {totalInativas === 1 ? 'correção sua fica inativa' : 'correções suas ficam inativas'} (continuam registradas):{' '}
                  {Object.entries(inativas).map(([ref, n]) => `${rotulo(ref)} (${n})`).join(', ')}.
                </p>
                <label>
                  <input type="checkbox" data-testid={`vigencia-reconhecimento-${g.grupo}`} checked={reconhecido} onChange={(ev) => onReconhecer(ev.target.checked)} /> Entendo que essas{' '}
                  {totalInativas} {totalInativas === 1 ? 'correção fica inativa' : 'correções ficam inativas'}.
                </label>
              </>
            )}
            <button
              type="button"
              className="botao-primario"
              data-testid={`vigencia-confirmar-${g.grupo}`}
              disabled={!podeConfirmar}
              onClick={() => executar(() => window.aureon.vigenciaSantander.aplicar({ tipo: 'escolher', grupo: g.grupo, impressao: g.impressao, extrato: escolhaAtual, correcoesReconhecidas: inativas }))}
            >
              Confirmar escolha
            </button>
          </div>
        )}
      </fieldset>

      {g.estado === 'correcoes-inativas' && !g.decisaoAtiva && totalReconhecer > 0 && (
        <fieldset className="pend-escolha" disabled={ocupado} data-testid={`vigencia-manter-${g.grupo}`}>
          <legend>Ou manter o extrato em uso atual</legend>
          <p>
            {totalReconhecer} {totalReconhecer === 1 ? 'correção sua fica inativa' : 'correções suas ficam inativas'} (continuam registradas):{' '}
            {Object.entries(reconhecerInativas).map(([ref, n]) => `${rotulo(ref)} (${n})`).join(', ')}.
          </p>
          <label>
            <input type="checkbox" data-testid={`vigencia-manter-reconhecimento-${g.grupo}`} checked={reconhecido && escolhaAtual === ''} onChange={(ev) => { onEscolher(''); onReconhecer(ev.target.checked) }} /> Entendo que essas {totalReconhecer}{' '}
            {totalReconhecer === 1 ? 'correção fica inativa' : 'correções ficam inativas'}.
          </label>
          <button
            type="button"
            className="botao-primario"
            data-testid={`vigencia-manter-confirmar-${g.grupo}`}
            disabled={!(reconhecido && escolhaAtual === '') || ocupado}
            onClick={() => executar(() => window.aureon.vigenciaSantander.aplicar({ tipo: 'reconhecer', grupo: g.grupo, impressao: g.impressao, correcoesReconhecidas: reconhecerInativas }))}
          >
            Manter o extrato em uso
          </button>
        </fieldset>
      )}
      </div>
    </li>
  )
}
