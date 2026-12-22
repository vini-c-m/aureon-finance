import { useCallback, useState } from 'react'
import type { GrupoFaturaItauIpc, MotivoSemResolucaoFaturaItauIpc, PendenciasFaturasItauIpc, ResultadoFaturaItauIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { CorrespondenciaOcrCard } from './CorrespondenciaOcrCard'

/**
 * Resolução de faturas Itaú (Pendências) — SEPARADA das pendências de itens e da vigência Santander. O backend decide tudo (estado,
 * elegibilidade, impressão); aqui só se apresenta e se devolve a escolha com o token opaco de estado. Nada de cartão, identidade,
 * hash ou JSON na tela. NENHUM filtro é aplicado e nenhum total muda: uma fatura reemitida continua somada; a escolha só registra qual
 * documento um futuro filtro manteria. Depois de cada ação a tela relê o estado; recusa por estado antigo (ou escolha invalidada por
 * documento novo) exige NOVA revisão — nunca reaplica a escolha anterior.
 */

const ESTADOS: Record<string, string> = {
  equivalente: 'Mesmo conteúdo de outra fatura do grupo',
  'conteudo-distinto': 'Conteúdo diferente (contido em outra ou contendo outra)',
  conflito: 'Em conflito de conteúdo'
}

const EXPLICACAO_SEM_RESOLUCAO: Record<MotivoSemResolucaoFaturaItauIpc, string> = {
  'sem-escopo': 'Importada antes desta verificação ou sem a chave da instalação: não é possível saber a que fatura pertence. Reapresente o arquivo original para avaliá-la.',
  bloqueado: 'O documento traz datas ou cartões contraditórios (por exemplo, duas emissões distintas). Não é avaliado.',
  'periodo-ausente': 'O documento não declara o vencimento: não há referência para comparar com outras faturas.',
  'identidade-ausente': 'O documento não traz o cartão no cabeçalho: não há identidade para comparar com outras faturas.',
  'identidade-colidente': 'Os dígitos parciais do cartão e o vencimento coincidem com outra fatura, mas os portadores não se corroboram. Falta um identificador estável da fatura para saber se é o mesmo cartão.',
  'identidade-insuficiente': 'Os dígitos parciais do cartão e o vencimento coincidem com outra fatura, mas não há portador nos lançamentos para corroborar. Falta um identificador estável da fatura.'
}

function formatarImportacao(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR')
}

function dataBr(iso: string): string {
  const [a, m, d] = iso.split('-')
  return `${d}/${m}/${a}`
}

/** Só aparece quando o próprio documento não prova o vencimento. */
function InformarMesItau({ linha, documentoRef, sugestao, onAtualizar }: { linha: string; documentoRef: string; sugestao?: { ano: number; mes: number }; onAtualizar: () => Promise<void> }) {
  const [digitado, setValor] = useState<string | null>(null)
  const sugerido = sugestao ? `${sugestao.ano}-${String(sugestao.mes).padStart(2, '0')}` : ''
  const valor = digitado ?? sugerido
  const [ocupado, setOcupado] = useState(false)
  const [aviso, setAviso] = useState<string | null>(null)
  async function salvar() {
    const m = /^(\d{4})-(\d{2})$/.exec(valor)
    if (!m) return
    setOcupado(true)
    setAviso(null)
    try {
      const r = await window.aureon.faturasItau.informarMes(documentoRef, { ano: Number(m[1]), mes: Number(m[2]) })
      if (r.aplicado) await onAtualizar()
      else setAviso(r.motivo === 'possivel-mesma-fatura' ? 'Compras desta fatura já estão em outra fatura deste mês. Nada foi somado: confira se é a mesma fatura. Se for, não há o que fazer. Se o mês estiver errado, informe outro. Se for mesmo outra fatura, adicione manualmente as compras que faltam.' : 'Esta fatura não aceita mês informado. Nada foi alterado.')
    } catch {
      setAviso('Não foi possível salvar. Nada foi alterado.')
    } finally {
      setOcupado(false)
    }
  }
  return (
    <span data-testid={`faturas-itau-informar-mes-${linha}`}>
      <br />
      <label>
        Mês do vencimento: <input type="month" value={valor} onChange={(e) => setValor(e.target.value)} disabled={ocupado} aria-label="Mês do vencimento" />
      </label>{' '}
      <button type="button" className="botao-secundario" disabled={ocupado || valor === ''} onClick={() => void salvar()}>Confirmar mês</button>
      {digitado === null && sugerido !== '' && <><br /><span data-testid={`faturas-itau-mes-sugestao-${linha}`}>Sugerido pela sequência das faturas deste cartão. Confira antes de confirmar.</span></>}
      {aviso && <><br /><span role="alert">{aviso}</span></>}
    </span>
  )
}

interface Props {
  dados: PendenciasFaturasItauIpc
  /** Relê o estado atual (Pendências recarrega itens, vigência Santander e faturas). */
  onAtualizar: () => Promise<void>
}

export function PendenciasFaturasItau({ dados, onAtualizar }: Props) {
  const { mascarar } = useValoresOcultos()
  const [escolha, setEscolha] = useState<Record<string, string>>({})
  const [reconhece, setReconhece] = useState<Record<string, boolean>>({})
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
    async (grupo: string, chamada: () => Promise<ResultadoFaturaItauIpc>) => {
      setOcupado(grupo)
      setMensagens((a) => ({ ...a, [grupo]: { texto: '', revisao: false } }))
      try {
        const r = await chamada()
        limparGrupo(grupo)
        if (r.resultado === 'recusado') setMensagens((a) => ({ ...a, [grupo]: { texto: r.mensagem, revisao: r.requerRevisao } }))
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
      <section className="pend-secao" data-testid="faturas-itau">
        <header className="pend-secao__cab">
          <h2>Faturas Itaú — resolução</h2>
        </header>
        <p className="alerta alerta--erro" role="alert" data-testid="faturas-itau-erro">
          Não foi possível carregar a resolução das faturas Itaú. Isso não significa que não haja nenhuma pendência.
        </p>
        <button type="button" className="botao-secundario" data-testid="faturas-itau-tentar-de-novo" onClick={() => void onAtualizar()}>
          Tentar de novo
        </button>
      </section>
    )
  }
  if (dados.grupos.length === 0 && dados.semResolucao.length === 0 && dados.correspondenciasOcr.length === 0) return null

  const total = dados.grupos.filter((g) => g.estado !== 'decidido').length + dados.correspondenciasOcr.filter((c) => c.estado === 'pendente').length

  return (
    <section className="pend-secao" data-testid="faturas-itau" aria-label="Resolução das faturas Itaú">
      <header className="pend-secao__cab">
        <h2 data-testid="faturas-itau-cabecalho">
          {total > 0 ? `${total} ${total === 1 ? 'grupo de faturas Itaú precisa' : 'grupos de faturas Itaú precisam'} de você` : 'Resolução de faturas Itaú'}
        </h2>
        <span className="pend-secao__origem">Faturas Itaú</span>
      </header>
      <p className="pend-secao__nota" data-testid="faturas-itau-aviso-filtro">
        {!dados.filtroAtivo &&
          'Nenhum filtro de faturas está ativo: sua escolha não muda nenhum total (uma fatura reemitida continua somada), não copia nem apaga classificações e nada é apagado.'}
        {dados.filtroAtivo &&
          dados.itauIndeterminado &&
          'A verificação de versão em uso das faturas Itaú falhou agora: os totais de Home e Financeiro estão temporariamente SEM o Itaú (indeterminados), até a verificação ser restabelecida. Sua escolha aqui continua sendo registrada normalmente e nada é apagado.'}
        {dados.filtroAtivo &&
          !dados.itauIndeterminado &&
          'O filtro de faturas Itaú está ATIVO: sua escolha pode mudar os totais confirmados de Home e Financeiro. Nada é apagado.'}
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
            confirmandoRevogacao={confirmandoRevogacao[g.grupo] ?? false}
            mensagem={mensagens[g.grupo]}
            onEscolher={(ref) => {
              setEscolha((a) => ({ ...a, [g.grupo]: ref }))
              setReconhece((a) => ({ ...a, [g.grupo]: false }))
            }}
            onReconhecer={(v) => setReconhece((a) => ({ ...a, [g.grupo]: v }))}
            onConfirmarRevogacao={(v) => setConfirmandoRevogacao((a) => ({ ...a, [g.grupo]: v }))}
            executar={(chamada) => void executar(g.grupo, chamada)}
          />
        ))}
      </ul>

      {dados.correspondenciasOcr.length > 0 && (
        <ul className="pend-decisoes" data-testid="faturas-itau-correspondencias-ocr">
          {dados.correspondenciasOcr.map((c) => (
            <CorrespondenciaOcrCard
              key={c.correspondencia}
              c={c}
              mascarar={mascarar}
              ocupado={ocupado === c.correspondencia}
              mensagem={mensagens[c.correspondencia]}
              executar={(chamada) => void executar(c.correspondencia, chamada)}
            />
          ))}
        </ul>
      )}

      {dados.semResolucao.length > 0 && (
        <div className="pend-decisao pend-decisao--info" data-testid="faturas-itau-sem-resolucao">
          <div className="pend-decisao__topo">
          <h3>Faturas Itaú fora da escolha — evidência insuficiente</h3>
          <p className="pend-decisao__resumo">
            Estas faturas não provam identidade ou vencimento de forma confiável e nunca são escolhidas nem deduplicadas automaticamente. Ficam indeterminadas até haver evidência suficiente.
          </p>
          </div>
          <ul className="pend-evidencias pend-decisao__evidencia">
            {dados.semResolucao.map((d) => (
              <li className="pend-evidencia" key={d.ref} data-testid={`faturas-itau-fora-${d.ref}`} data-motivo={d.motivo}>
                <span>
                  <b>{d.nomeArquivo ?? 'arquivo sem nome registrado'}</b> · importado em {formatarImportacao(d.importadoEm)}
                  {d.vencimento && ` · vencimento declarado ${dataBr(d.vencimento)}`}
                  {d.itens !== null && ` · ${d.itens} lançamentos`}
                  {d.correcoesManuais > 0 && ` · ${d.correcoesManuais} ${d.correcoesManuais === 1 ? 'correção sua' : 'correções suas'}`}
                  <br />
                  <em>{EXPLICACAO_SEM_RESOLUCAO[d.motivo]}</em>
                  {d.mesInformado && <><br /><b data-testid={`faturas-itau-mes-informado-${d.ref}`}>Mês informado: {String(d.mesInformado.mes).padStart(2, '0')}/{d.mesInformado.ano}</b></>}
                  {d.documentoRef && !d.mesInformado && <InformarMesItau linha={d.ref} documentoRef={d.documentoRef} sugestao={d.mesSugerido} onAtualizar={onAtualizar} />}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

interface CardProps {
  g: GrupoFaturaItauIpc
  mascarar: (v: string) => string
  ocupado: boolean
  escolhaAtual: string
  reconhecido: boolean
  confirmandoRevogacao: boolean
  mensagem: { texto: string; revisao: boolean } | undefined
  onEscolher: (ref: string) => void
  onReconhecer: (v: boolean) => void
  onConfirmarRevogacao: (v: boolean) => void
  executar: (chamada: () => Promise<ResultadoFaturaItauIpc>) => void
}

function GrupoCard({ g, mascarar, ocupado, escolhaAtual, reconhecido, confirmandoRevogacao, mensagem, onEscolher, onReconhecer, onConfirmarRevogacao, executar }: CardProps) {
  const rotulo = (ref: string) => g.documentos.find((d) => d.ref === ref)?.rotulo ?? ref
  const inativas: Record<string, number> = {}
  if (escolhaAtual) for (const d of g.documentos) if (d.ref !== escolhaAtual && d.correcoesManuais > 0) inativas[d.ref] = d.correcoesManuais
  const totalInativas = Object.values(inativas).reduce((s, n) => s + n, 0)
  const podeConfirmar = escolhaAtual !== '' && (totalInativas === 0 || reconhecido) && !ocupado

  return (
    <li className="pend-decisao" data-testid={`faturas-itau-grupo-${g.grupo}`} data-estado={g.estado}>
      <div className="pend-decisao__topo">
      <h3>Faturas Itaú — vencimento declarado {dataBr(g.vencimento)}</h3>
      <p className="pend-decisao__resumo" data-testid={`faturas-itau-resumo-${g.grupo}`}>
        {g.estado === 'equivalentes' && `${g.documentos.length} faturas com o mesmo conteúdo: o mesmo documento enviado de novo com arquivos diferentes.`}
        {g.estado === 'conteudo-distinto' && `${g.documentos.length} faturas do mesmo vencimento com conteúdos diferentes (uma está contida em outra).`}
        {g.estado === 'em-conflito' && `${g.documentos.length} faturas divergem entre si e o Aureon não escolheu qual vale.`}
        {g.estado === 'escolha-invalidada' && 'A escolha anterior foi invalidada.'}
        {g.estado === 'decidido' && 'Escolha registrada.'}
      </p>

      {g.decisaoInvalidadaPorNovoDocumento && (
        <p className="alerta alerta--erro" role="status" data-testid={`faturas-itau-revisao-${g.grupo}`}>
          Chegou uma fatura nova depois da sua escolha anterior. Ela não vale mais e não foi reaplicada: revise e escolha de novo.
        </p>
      )}
      {mensagem?.texto && (
        <p className="alerta alerta--erro" role="alert" data-testid={`faturas-itau-mensagem-${g.grupo}`} data-revisao={mensagem.revisao ? 'sim' : 'nao'}>
          {mensagem.texto}
          {mensagem.revisao && ' Reveja os dados atualizados abaixo antes de confirmar.'}
        </p>
      )}
      </div>

      <div className="pend-decisao__evidencia">
      <ul className="pend-evidencias" data-testid={`faturas-itau-documentos-${g.grupo}`}>
        {g.documentos.map((d) => (
          <li className="pend-evidencia" key={d.ref} data-testid={`faturas-itau-documento-${g.grupo}-${d.ref}`}>
            <span>
              <b>{d.rotulo}</b> · {d.nomeArquivo ?? 'arquivo sem nome registrado'} · importada em {formatarImportacao(d.importadoEm)} · {d.itens} lançamentos · total {mascarar(formatarMoedaExibicao(d.total))}
              {d.emissaoDeclarada && ` · emissão declarada ${dataBr(d.emissaoDeclarada)} (informativa)`} · {ESTADOS[d.estado] ?? d.estado}
              {d.correcoesManuais > 0 && ` · ${d.correcoesManuais} ${d.correcoesManuais === 1 ? 'correção sua' : 'correções suas'}`}
            </span>
          </li>
        ))}
      </ul>

      </div>

      <div className="pend-decisao__acao">
      {g.decisaoAtiva && (
        <div className="pend-registrada" data-testid={`faturas-itau-decisao-${g.grupo}`}>
          <p>
            Escolha registrada: usar a {g.decisaoAtiva.ref ? rotulo(g.decisaoAtiva.ref) : 'fatura escolhida'}. As demais não são apagadas.
            {g.correcoesEmDocumentosNaoEscolhidos !== null && g.correcoesEmDocumentosNaoEscolhidos > 0 && (
              <span data-testid={`faturas-itau-decisao-inativas-${g.grupo}`}>
                {' '}
                {g.correcoesEmDocumentosNaoEscolhidos} {g.correcoesEmDocumentosNaoEscolhidos === 1 ? 'correção sua está' : 'correções suas estão'} em fatura não escolhida (reconhecida; continua registrada).
              </span>
            )}
          </p>
          {!confirmandoRevogacao ? (
            <button type="button" className="botao-secundario" data-testid={`faturas-itau-revogar-${g.grupo}`} disabled={ocupado} onClick={() => onConfirmarRevogacao(true)}>
              Revogar escolha
            </button>
          ) : (
            <p>
              Revogar volta este grupo a sem escolha; nada é apagado e suas correções continuam onde estão.{' '}
              <button
                type="button"
                className="botao-primario"
                data-testid={`faturas-itau-confirmar-revogacao-${g.grupo}`}
                disabled={ocupado}
                onClick={() => executar(() => window.aureon.faturasItau.revogar({ grupo: g.grupo, impressao: g.impressao, decisao: g.decisaoAtiva!.id }))}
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

      <fieldset className="pend-escolha" disabled={ocupado} data-testid={`faturas-itau-escolha-${g.grupo}`}>
        <legend>{g.decisaoAtiva ? 'Alterar a escolha' : 'Qual fatura vale?'}</legend>
        {g.documentos.map((d) => (
          <label key={d.ref} className={`pend-opcao${escolhaAtual === d.ref ? ' pend-opcao--sel' : ''}${!d.podeSerEscolhido ? ' pend-opcao--off' : ''}`}>
            <input
              type="radio"
              name={`escolha-${g.grupo}`}
              data-testid={`faturas-itau-opcao-${g.grupo}-${d.ref}`}
              checked={escolhaAtual === d.ref}
              disabled={!d.podeSerEscolhido}
              onChange={() => onEscolher(d.ref)}
            />{' '}
            <span>
              Usar a {d.rotulo}
              {!d.podeSerEscolhido && ' (tem menos lançamentos que outra fatura do grupo: tiraria compras dos totais de um futuro filtro)'}
            </span>
          </label>
        ))}
        {!escolhaAtual && <p className="pend-dica">Escolha uma fatura para habilitar a confirmação.</p>}
        {escolhaAtual && (
          <div data-testid={`faturas-itau-impacto-${g.grupo}`}>
            <p>Ao usar a {rotulo(escolhaAtual)}, as demais ficam sem escolha. Nada é apagado nem copiado entre lançamentos.</p>
            {totalInativas > 0 && (
              <>
                <p data-testid={`faturas-itau-inativas-${g.grupo}`}>
                  {totalInativas} {totalInativas === 1 ? 'correção sua fica em fatura não escolhida' : 'correções suas ficam em faturas não escolhidas'} (continuam registradas):{' '}
                  {Object.entries(inativas).map(([ref, n]) => `${rotulo(ref)} (${n})`).join(', ')}.
                </p>
                <label>
                  <input type="checkbox" data-testid={`faturas-itau-reconhecimento-${g.grupo}`} checked={reconhecido} onChange={(ev) => onReconhecer(ev.target.checked)} /> Entendo que{' '}
                  {totalInativas === 1 ? 'essa correção ficaria inativa' : `essas ${totalInativas} correções ficariam inativas`} num futuro filtro.
                </label>
              </>
            )}
            <button
              type="button"
              className="botao-primario"
              data-testid={`faturas-itau-confirmar-${g.grupo}`}
              disabled={!podeConfirmar}
              onClick={() => executar(() => window.aureon.faturasItau.aplicar({ grupo: g.grupo, impressao: g.impressao, documento: escolhaAtual, correcoesReconhecidas: inativas }))}
            >
              Confirmar escolha
            </button>
          </div>
        )}
      </fieldset>
      </div>
    </li>
  )
}
