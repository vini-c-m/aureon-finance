import { useCallback, useEffect, useState } from 'react'
import type { MotivoFalhaMovimentacaoManualIpc, MovimentacaoManualIpc, PeriodoIpc, ResultadoMovimentacaoManualIpc } from '../../../application/ipc-contract'
import { formatarDataExibicao, formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { CampoValorPrivado } from '../CampoValorPrivado'

/**
 * Movimentações adicionadas por você (M1/T1). O renderer só apresenta o DTO e envia ações: nenhum cálculo de dinheiro, nenhum id interno
 * (a movimentação é a `chave` opaca), nenhuma resolução de coincidência por semelhança. Nunca cria nada sozinho: é sempre um ato da pessoa, opcional, para quando um
 * documento não trouxe uma movimentação. Valor e sentido (entrada ou saída) são escolhidos por quem digita — o Aureon não infere sinal.
 */
const TEXTO_FALHA: Record<MotivoFalhaMovimentacaoManualIpc, string> = {
  'campo-invalido': 'Confira os campos: há um valor que não pôde ser aceito.',
  'nao-encontrada': 'Esta movimentação não foi encontrada.',
  'versao-antiga': 'Esta movimentação mudou desde que você a abriu. Os dados foram atualizados — confira e tente de novo.',
  'ja-cancelada': 'Esta movimentação já está cancelada.',
  'sem-coincidencia': 'Não há coincidência com extrato para decidir.',
  erro: 'Não foi possível concluir a ação. Nada foi presumido.'
}

const novaChave = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `mov-manual-${Date.now()}-${Math.random().toString(16).slice(2)}`)

const INSTITUICOES_SUGERIDAS = ['Santander', 'C6', 'Itaú', 'Banco do Brasil', 'BTG']

export interface FormularioMovimentacaoProps {
  /** Mês aberto (a data começa no dia 1 dele); sem mês, o campo data começa vazio. */
  periodo?: PeriodoIpc | null
  instituicaoPadrao?: string | null
  /** Extrato de onde veio o aviso de divergência (rastreio e âncora da conta). */
  documentoOrigemId?: string | null
  onSalvo: () => void
  onDescartar: () => void
}

/** Formulário de uma movimentação manual (valor positivo + sentido). Valores ocultos: nunca grava às cegas. */
export function FormularioMovimentacaoManual({ periodo = null, instituicaoPadrao = null, documentoOrigemId = null, onSalvo, onDescartar }: FormularioMovimentacaoProps) {
  const { ocultarValores } = useValoresOcultos()
  const [chave] = useState(novaChave)
  const [descricao, setDescricao] = useState('')
  const [valor, setValor] = useState('')
  const [sentido, setSentido] = useState<'entrada' | 'saida'>('saida')
  const [data, setData] = useState(periodo ? `${periodo.ano}-${String(periodo.mes).padStart(2, '0')}-01` : '')
  const [instituicao, setInstituicao] = useState(instituicaoPadrao ?? '')
  const [aviso, setAviso] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)

  async function salvar() {
    if (ocultarValores) return
    setOcupado(true)
    setAviso(null)
    try {
      const r = await window.aureon.movimentacoesManuais.cadastrar({ chave, descricao, valor, sentido, data, instituicao: instituicao.trim() === '' ? null : instituicao, documentoOrigemId })
      if (r.ok) onSalvo()
      else setAviso(TEXTO_FALHA[r.motivo])
    } catch {
      setAviso(TEXTO_FALHA.erro)
    } finally {
      setOcupado(false)
    }
  }

  return (
    <form data-navegacao-rapida-bloqueada="true"
      className="receita-manual__form"
      data-testid="movimentacao-manual-form"
      onSubmit={(e) => {
        e.preventDefault()
        void salvar()
      }}
    >
      <label className="receita-manual__campo">
        <span>O que foi</span>
        <input data-testid="movimentacao-manual-campo-descricao" type="text" value={descricao} onChange={(e) => setDescricao(e.target.value)} placeholder="Ex.: mercado, aluguel, reembolso" />
      </label>
      <label className="receita-manual__campo">
        <span>Foi uma…</span>
        <select data-testid="movimentacao-manual-campo-sentido" value={sentido} onChange={(e) => setSentido(e.target.value as 'entrada' | 'saida')}>
          <option value="saida">Saída (gastei ou paguei)</option>
          <option value="entrada">Entrada (recebi)</option>
        </select>
      </label>
      <CampoValorPrivado className="receita-manual__campo" rotulo="Valor (R$)" testId="movimentacao-manual-campo-valor" valor={valor} onChange={setValor} placeholder="0,00" />
      <label className="receita-manual__campo">
        <span>Data</span>
        <input data-testid="movimentacao-manual-campo-data" type="date" value={data} onChange={(e) => setData(e.target.value)} />
      </label>
      <label className="receita-manual__campo">
        <span>Banco ou conta (opcional)</span>
        <input data-testid="movimentacao-manual-campo-instituicao" type="text" list="movimentacao-manual-instituicoes" value={instituicao} onChange={(e) => setInstituicao(e.target.value)} />
      </label>
      <datalist id="movimentacao-manual-instituicoes">
        {INSTITUICOES_SUGERIDAS.map((i) => (
          <option key={i} value={i} />
        ))}
      </datalist>
      {ocultarValores && (
        <p className="modulo__nota" data-testid="movimentacao-manual-valores-ocultos-aviso">
          Valores ocultos: para conferir e salvar, use “Mostrar valores”.
        </p>
      )}
      {aviso && (
        <p className="home__nota" role="status" data-testid="movimentacao-manual-aviso">
          {aviso}
        </p>
      )}
      <div className="receita-manual__acoes">
        <button type="submit" className="botao-primario" data-testid="movimentacao-manual-salvar" disabled={ocupado || ocultarValores}>
          Adicionar movimentação
        </button>
        <button type="button" className="botao-secundario" data-testid="movimentacao-manual-descartar" onClick={onDescartar}>
          Descartar
        </button>
      </div>
    </form>
  )
}

export function MovimentacoesManuais({ periodo, mascarar, onAlterado }: { periodo: PeriodoIpc; mascarar: (t: string) => string; onAlterado: () => void }) {
  const [lista, setLista] = useState<MovimentacaoManualIpc[] | null>(null)
  const [erroLeitura, setErroLeitura] = useState(false)
  const [formularioAberto, setFormularioAberto] = useState(false)
  const [aviso, setAviso] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const [cancelando, setCancelando] = useState<string | null>(null)
  const [motivo, setMotivo] = useState('')

  const carregar = useCallback(async () => {
    try {
      setLista(await window.aureon.movimentacoesManuais.listar(periodo))
      setErroLeitura(false)
    } catch {
      setErroLeitura(true) // nunca "nenhuma movimentação" como conclusão
    }
  }, [periodo])

  useEffect(() => {
    setLista(null)
    setFormularioAberto(false)
    setAviso(null)
    void carregar()
  }, [carregar])

  /** Toda ação: executa, RELÊ a lista (estado revalidado) e o resumo do mês; nunca presume o desfecho. */
  async function executar(acao: () => Promise<ResultadoMovimentacaoManualIpc>, aoOk?: () => void) {
    setOcupado(true)
    setAviso(null)
    try {
      const r = await acao()
      if (r.ok) aoOk?.()
      else setAviso(TEXTO_FALHA[r.motivo])
    } catch {
      setAviso(TEXTO_FALHA.erro)
    } finally {
      await carregar()
      onAlterado()
      setOcupado(false)
    }
  }

  return (
    <section className="modulo fin-manual" data-testid="movimentacoes-manuais" data-navegacao-rapida-bloqueada={formularioAberto || ocupado || cancelando !== null}>
      <div className="modulo__cab">
        <h2>Movimentações adicionadas por você</h2>
        {!formularioAberto && (
          <button type="button" className="botao-secundario" data-testid="movimentacoes-manuais-nova" disabled={ocupado} onClick={() => setFormularioAberto(true)}>
            + Adicionar movimentação manualmente
          </button>
        )}
      </div>
      <p className="movimentacoes__nota-compacta" data-testid="movimentacoes-manuais-nota">
        Use só quando um documento <b>não trouxe</b> uma movimentação. O Aureon nunca adiciona nada sozinho. Se um extrato trouxer a mesma movimentação depois, a sua deixa de contar e nada é apagado.
      </p>

      {erroLeitura && (
        <p className="home__nota" role="status" data-testid="movimentacoes-manuais-erro">
          Não foi possível carregar as movimentações adicionadas por você. Isso não significa que não existam.
        </p>
      )}
      {aviso && (
        <p className="home__nota" role="status" data-testid="movimentacoes-manuais-aviso">
          {aviso}
        </p>
      )}

      {formularioAberto && (
        <FormularioMovimentacaoManual
          periodo={periodo}
          onSalvo={() => {
            setFormularioAberto(false)
            void carregar()
            onAlterado()
          }}
          onDescartar={() => setFormularioAberto(false)}
        />
      )}

      {lista !== null && lista.length === 0 && !erroLeitura && (
        <p className="movimentacoes__nota-compacta" data-testid="movimentacoes-manuais-vazio">
          Nenhuma movimentação adicionada neste mês.
        </p>
      )}

      <ul className="distribuicao-categorias" data-testid="movimentacoes-manuais-lista">
        {(lista ?? []).map((m) => (
          <li key={m.chave} data-testid={`movimentacao-manual-${m.chave}`} data-sentido={m.sentido} data-fora-dos-totais={m.possivelmenteJaVeioNoExtrato ? 'sim' : 'nao'}>
            <div className="distribuicao-categorias__cabecalho">
              <span data-testid={`movimentacao-manual-${m.chave}-descricao`}>{m.descricao}</span>
              <span data-testid={`movimentacao-manual-${m.chave}-valor`}>
                {m.sentido === 'saida' ? '− ' : '+ '}
                {mascarar(formatarMoedaExibicao(m.valor))}
              </span>
            </div>
            <p className="movimentacoes__nota-compacta">
              {formatarDataExibicao(m.data)}
              {m.instituicao ? ` · ${m.instituicao}` : ''} · <b>Adicionada por você</b>
            </p>
            {m.possivelmenteJaVeioNoExtrato && (
              <div data-testid={`movimentacao-manual-${m.chave}-coincidencia`}>
                <p className="movimentacoes__nota-compacta">
                  <b>Possivelmente já veio no extrato.</b> Um extrato trouxe uma movimentação com a mesma data, valor e sentido; por isso a sua não está sendo somada.
                </p>
                <div className="receita-manual__acoes">
                  <button
                    type="button"
                    className="botao-secundario"
                    data-testid={`movimentacao-manual-${m.chave}-sao-diferentes`}
                    disabled={ocupado}
                    onClick={() => void executar(() => window.aureon.movimentacoesManuais.saoDiferentes({ chave: m.chave, versaoEsperada: m.versao }))}
                  >
                    São diferentes (voltar a somar)
                  </button>
                </div>
              </div>
            )}
            <div className="receita-manual__acoes">
              {cancelando === m.chave ? (
                <>
                  <input
                    className="receita-manual__campo"
                    data-testid={`movimentacao-manual-${m.chave}-motivo`}
                    type="text"
                    placeholder="Por que cancelar?"
                    value={motivo}
                    onChange={(e) => setMotivo(e.target.value)}
                  />
                  <button
                    type="button"
                    className="botao-primario"
                    data-testid={`movimentacao-manual-${m.chave}-confirmar-cancelamento`}
                    disabled={ocupado || motivo.trim() === ''}
                    onClick={() =>
                      void executar(
                        () => window.aureon.movimentacoesManuais.cancelar({ chave: m.chave, versaoEsperada: m.versao, motivo }),
                        () => {
                          setCancelando(null)
                          setMotivo('')
                        }
                      )
                    }
                  >
                    Confirmar cancelamento
                  </button>
                  <button type="button" className="botao-secundario" onClick={() => setCancelando(null)}>
                    Manter
                  </button>
                </>
              ) : (
                <button type="button" className="botao-secundario" data-testid={`movimentacao-manual-${m.chave}-cancelar`} disabled={ocupado} onClick={() => setCancelando(m.chave)}>
                  Cancelar movimentação
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Ação opcional no aviso de divergência do extrato: abre o formulário já ligado ao documento. Nunca adiciona nada sozinha. */
export function AdicionarManualNaDivergencia({ documentoOrigemId, instituicaoPadrao }: { documentoOrigemId: string | null; instituicaoPadrao: string }) {
  const [aberto, setAberto] = useState(false)
  const [salvas, setSalvas] = useState(0)
  return (
    <div className="documento-estado__acoes" data-testid="divergencia-adicionar-manual">
      {salvas > 0 && (
        <span className="documento-estado__nota" data-testid="divergencia-manual-salva">
          {salvas === 1 ? '1 movimentação adicionada por você.' : `${salvas} movimentações adicionadas por você.`} Ela aparece em Despesas, em “Movimentações adicionadas por você”.
        </span>
      )}
      {aberto ? (
        <FormularioMovimentacaoManual
          instituicaoPadrao={instituicaoPadrao}
          documentoOrigemId={documentoOrigemId}
          onSalvo={() => {
            setAberto(false)
            setSalvas((n) => n + 1)
          }}
          onDescartar={() => setAberto(false)}
        />
      ) : (
        <button type="button" className="botao-secundario" data-testid="divergencia-adicionar-manual-botao" onClick={() => setAberto(true)}>
          Adicionar movimentação manualmente
        </button>
      )}
    </div>
  )
}
