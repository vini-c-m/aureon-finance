import { useCallback, useEffect, useState } from 'react'
import type { BemManualIpc, HistoricoBemManualIpc, ListagemBensManuaisIpc, MotivoFalhaBemManualIpc, ResultadoBemManualIpc } from '../../../application/ipc-contract'
import { formatarDataExibicao, formatarMoedaExibicao, formatarMomentoExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { CampoValorPrivado } from '../CampoValorPrivado'
import { Explicacao } from '../comunicacao/Explicacao'
import { LeituraIndisponivel } from '../comunicacao/LeituraIndisponivel'

/**
 * Bens declarados manualmente (requisito obrigatório da 1.0, "cadastro manual de patrimônio sem documento").
 * O renderer só apresenta o DTO e envia ações: nenhum cálculo (o subtotal declarado e a participação vêm prontos do backend), nenhum
 * id interno (o bem é a `chave` opaca) e nenhuma soma com fontes documentais — é uma FONTE SEPARADA, declarada pelo usuário.
 * Valores (inclusive o histórico) passam pelo controle de privacidade existente.
 */
const ROTULO_HISTORICO: Record<HistoricoBemManualIpc['rotulo'], string> = {
  registro: 'Bem registrado',
  descricao: 'Descrição alterada',
  tipo: 'Tipo alterado',
  valor: 'Valor alterado',
  data: 'Data de referência alterada',
  estado: 'Situação alterada'
}

const TEXTO_FALHA: Record<MotivoFalhaBemManualIpc, string> = {
  'campo-invalido': 'Confira os campos: há um valor que não pôde ser aceito.',
  'nao-encontrado': 'Este bem não foi encontrado.',
  'versao-antiga': 'Este bem mudou desde que você o abriu. Os dados foram atualizados — confira e tente de novo.',
  'bem-removido': 'Este bem foi removido e não pode mais ser alterado.',
  'chave-reutilizada-com-dados-diferentes': 'Esta solicitação já foi feita com outros dados. Recarregue o formulário.',
  erro: 'Não foi possível concluir a ação. Nada foi presumido.'
}

const SUGESTOES_TIPO = ['Imóvel', 'Terreno', 'Veículo', 'Participação societária', 'Outro']
const novaChave = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `bem-${Date.now()}-${Math.random().toString(16).slice(2)}`)
const hoje = () => new Date().toISOString().slice(0, 10)

interface Formulario {
  chave: string
  editando: BemManualIpc | null
  descricao: string
  tipo: string
  valor: string
  data: string
}

const formularioVazio = (): Formulario => ({ chave: novaChave(), editando: null, descricao: '', tipo: '', valor: '', data: hoje() })

export function BensManuais({ onAlterado }: { onAlterado?: () => void } = {}) {
  const { mascarar, ocultarValores } = useValoresOcultos()
  const [lista, setLista] = useState<ListagemBensManuaisIpc | null>(null)
  const [erroLeitura, setErroLeitura] = useState(false)
  const [formulario, setFormulario] = useState<Formulario | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const [historicoAberto, setHistoricoAberto] = useState<string | null>(null)
  const [confirmandoRemocao, setConfirmandoRemocao] = useState<string | null>(null)

  const carregar = useCallback(async () => {
    try {
      setLista(await window.aureon.bensManuais.listar())
      setErroLeitura(false)
    } catch {
      setErroLeitura(true) // nunca "nenhum bem" como conclusão
    }
  }, [])

  useEffect(() => {
    void carregar()
  }, [carregar])

  /** Toda ação: executa, RELÊ a lista (estado revalidado pelo servidor); nunca presume o desfecho. */
  async function executar(acao: () => Promise<ResultadoBemManualIpc>, aoOk?: () => void) {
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
      onAlterado?.()
      setOcupado(false)
    }
  }

  function salvar() {
    // Com valores ocultos o valor não está visível: nunca grava às cegas (use "Mostrar valores").
    if (!formulario || ocultarValores) return
    const f = formulario
    if (f.editando) {
      const versaoEsperada = f.editando.versao
      void executar(
        () => window.aureon.bensManuais.editar({ chave: f.editando!.chave, versaoEsperada, descricao: f.descricao, tipo: f.tipo, valor: f.valor, data: f.data }),
        () => setFormulario(null)
      )
    } else {
      void executar(() => window.aureon.bensManuais.cadastrar({ chave: f.chave, descricao: f.descricao, tipo: f.tipo, valor: f.valor, data: f.data }), () => setFormulario(null))
    }
  }

  function editar(b: BemManualIpc) {
    setAviso(null)
    setFormulario({ chave: b.chave, editando: b, descricao: b.descricao, tipo: b.tipo, valor: b.valor.replace('.', ','), data: b.data })
  }

  const campo = (rotulo: string, id: string, valor: string, aoMudar: (v: string) => void, extra?: { type?: string; list?: string; placeholder?: string }) => (
    <label className="bem-manual__campo">
      <span>{rotulo}</span>
      <input data-testid={`bem-manual-campo-${id}`} type={extra?.type ?? 'text'} list={extra?.list} placeholder={extra?.placeholder} value={valor} onChange={(e) => aoMudar(e.target.value)} />
    </label>
  )

  const ativos = (lista?.bens ?? []).filter((b) => b.estado === 'ativo')
  const removidos = (lista?.bens ?? []).filter((b) => b.estado === 'removido')

  return (
    <section className="modulo bens-manuais" aria-label="Bens declarados manualmente" data-testid="bens-manuais" data-navegacao-rapida-bloqueada={formulario !== null || ocupado || confirmandoRemocao !== null}>
      <div className="modulo__cab">
        <h2>Bens declarados manualmente</h2>
        {!formulario && (
          <button type="button" className="botao-secundario" data-testid="bens-manuais-novo" disabled={ocupado} onClick={() => setFormulario(formularioVazio())}>
            + Cadastrar bem
          </button>
        )}
      </div>
      {/* Sem caixa alta; o que muda a leitura (fora do total) fica visível, o porquê no "i". */}
      <p className="modulo__nota" data-testid="bens-manuais-nota">
        Bens que não estão em nenhum documento importado (imóvel, terreno, veículo, participação em empresa). Cada bem é declarado por você e não entra no patrimônio informado nem se soma a ele.
        <Explicacao rotulo="Como o valor declarado é usado">
          <p>É uma fonte separada. O Aureon não corrige nem estima o valor: ele é o que você informou na data de referência.</p>
        </Explicacao>
      </p>

      {erroLeitura && (
        <LeituraIndisponivel
          papel="status"
          testId="bens-manuais-erro"
          titulo="Não foi possível carregar os bens declarados."
          naoSignifica="Isso não significa que não existam"
        />
      )}
      {aviso && (
        <p className="home__nota" role="status" data-testid="bens-manuais-aviso">
          {aviso}
        </p>
      )}

      {formulario && (
        <form
          className="bem-manual__form"
          data-testid="bem-manual-form"
          onSubmit={(e) => {
            e.preventDefault()
            salvar()
          }}
        >
          {campo('Descrição', 'descricao', formulario.descricao, (v) => setFormulario({ ...formulario, descricao: v }))}
          {campo('Tipo do bem', 'tipo', formulario.tipo, (v) => setFormulario({ ...formulario, tipo: v }), { list: 'bem-manual-tipos' })}
          <datalist id="bem-manual-tipos">
            {SUGESTOES_TIPO.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
          <CampoValorPrivado rotulo="Valor declarado (R$)" testId="bem-manual-campo-valor" valor={formulario.valor} onChange={(v) => setFormulario({ ...formulario, valor: v })} placeholder="0,00" />
          {campo('Data de referência do valor', 'data', formulario.data, (v) => setFormulario({ ...formulario, data: v }), { type: 'date' })}
          {ocultarValores && (
            <p className="modulo__nota" data-testid="bem-manual-valores-ocultos-aviso">
              Valores ocultos: para conferir, editar ou salvar, use “Mostrar valores”.
            </p>
          )}
          <div className="bem-manual__acoes">
            <button type="submit" className="botao-primario" data-testid="bem-manual-salvar" disabled={ocupado || ocultarValores}>
              {formulario.editando ? 'Salvar alterações' : 'Cadastrar bem'}
            </button>
            <button type="button" className="botao-secundario" data-testid="bem-manual-descartar" onClick={() => setFormulario(null)}>
              Descartar
            </button>
          </div>
        </form>
      )}

      {lista !== null && ativos.length === 0 && !erroLeitura && (
        <p className="estado-vazio__texto" data-testid="bens-manuais-vazio">
          Nenhum bem declarado ainda.
        </p>
      )}

      {lista !== null && lista.subtotalDeclarado !== null && (
        <p className="bem-manual__subtotal" data-testid="bens-manuais-subtotal">
          Subtotal declarado (não é patrimônio total): <b>{mascarar(formatarMoedaExibicao(lista.subtotalDeclarado))}</b> · {ativos.length} {ativos.length === 1 ? 'bem' : 'bens'}
        </p>
      )}

      <ul className="bem-manual__lista" data-testid="bens-manuais-lista">
        {ativos.map((b) => (
          <li key={b.chave} data-testid={`bem-manual-${b.chave}`} data-estado={b.estado}>
            <div className="bem-manual__linha">
              <div className="bem-manual__texto">
                <span className="bem-manual__nome" data-testid={`bem-manual-${b.chave}-descricao`}>
                  {b.descricao}
                </span>
                <span className="bem-manual__meta">
                  {b.tipo} <span aria-hidden="true">•</span> valor em {formatarDataExibicao(b.data)} <span aria-hidden="true">•</span> <b>Declarado por você</b>
                  {b.participacaoPercentual !== null && (
                    <>
                      {' '}
                      <span aria-hidden="true">•</span> <span data-testid={`bem-manual-${b.chave}-participacao`}>{formatarPercentual(b.participacaoPercentual)} do subtotal declarado</span>
                    </>
                  )}
                </span>
              </div>
              <span className="bem-manual__valor" data-testid={`bem-manual-${b.chave}-valor`}>
                {mascarar(formatarMoedaExibicao(b.valor))}
              </span>
            </div>
            <div className="bem-manual__acoes">
              <button type="button" className="botao-secundario" data-testid={`bem-manual-${b.chave}-editar`} disabled={ocupado} onClick={() => editar(b)}>
                Editar
              </button>
              {confirmandoRemocao === b.chave ? (
                <>
                  <button
                    type="button"
                    className="botao-primario"
                    data-testid={`bem-manual-${b.chave}-confirmar-remocao`}
                    disabled={ocupado}
                    onClick={() =>
                      void executar(
                        () => window.aureon.bensManuais.remover({ chave: b.chave, versaoEsperada: b.versao }),
                        () => setConfirmandoRemocao(null)
                      )
                    }
                  >
                    Confirmar remoção
                  </button>
                  <button type="button" className="botao-secundario" onClick={() => setConfirmandoRemocao(null)}>
                    Manter
                  </button>
                </>
              ) : (
                <button type="button" className="botao-secundario botao-perigo" data-testid={`bem-manual-${b.chave}-remover`} disabled={ocupado} onClick={() => setConfirmandoRemocao(b.chave)}>
                  Remover bem
                </button>
              )}
              <button
                type="button"
                className="botao-link"
                data-testid={`bem-manual-${b.chave}-historico-toggle`}
                aria-expanded={historicoAberto === b.chave}
                onClick={() => setHistoricoAberto(historicoAberto === b.chave ? null : b.chave)}
              >
                {historicoAberto === b.chave ? 'Ocultar histórico' : 'Ver histórico'}
              </button>
            </div>
            {historicoAberto === b.chave && <Historico itens={b.historico} chave={b.chave} mascarar={mascarar} />}
          </li>
        ))}
      </ul>

      {removidos.length > 0 && (
        <details className="bem-manual__removidos" data-testid="bens-manuais-removidos">
          <summary>Removidos ({removidos.length}) — não entram em nenhum subtotal</summary>
          <ul className="bem-manual__lista">
            {removidos.map((b) => (
              <li key={b.chave} data-testid={`bem-manual-${b.chave}`} data-estado={b.estado}>
                <div className="bem-manual__linha">
                  <div className="bem-manual__texto">
                    <span className="bem-manual__nome">{b.descricao}</span>
                    <span className="bem-manual__meta">
                      {b.tipo} <span aria-hidden="true">•</span> REMOVIDO{b.motivoRemocao ? ` (${b.motivoRemocao})` : ''}
                    </span>
                  </div>
                  <span className="bem-manual__valor">{mascarar(formatarMoedaExibicao(b.valor))}</span>
                </div>
                <Historico itens={b.historico} chave={b.chave} mascarar={mascarar} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

function Historico({ itens, chave, mascarar }: { itens: HistoricoBemManualIpc[]; chave: string; mascarar: (t: string) => string }) {
  return (
    <ul className="bem-manual__historico" data-testid={`bem-manual-${chave}-historico`}>
      {itens.map((h, i) => (
        <li key={i}>
          {ROTULO_HISTORICO[h.rotulo]}
          {h.anterior !== null || h.novo !== null ? `: ${exibir(h, h.anterior, mascarar)} → ${exibir(h, h.novo, mascarar)}` : ''} · {formatarMomentoExibicao(h.quando)}
        </li>
      ))}
    </ul>
  )
}

/** Valor do histórico: dinheiro passa pela máscara de privacidade; nulo é "—". Só apresentação. */
function exibir(h: HistoricoBemManualIpc, v: string | null, mascarar: (t: string) => string): string {
  if (v === null) return '—'
  return h.dinheiro ? mascarar(formatarMoedaExibicao(v)) : v
}

function formatarPercentual(n: number): string {
  return `${n.toFixed(2).replace('.', ',')}%`
}
