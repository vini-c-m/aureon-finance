import { useCallback, useEffect, useState } from 'react'
import type {
  CandidatoReceitaManualIpc,
  EstadoCoincidenciaIpc,
  HistoricoReceitaManualIpc,
  MotivoFalhaReceitaManualIpc,
  PeriodoIpc,
  ReceitaManualIpc,
  ResultadoReceitaManualIpc
} from '../../../application/ipc-contract'
import { formatarDataExibicao, formatarMoedaExibicao, formatarMomentoExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { CampoValorPrivado } from '../CampoValorPrivado'

/**
 * Outras receitas (cadastro manual) — Finanças Pessoais. O renderer só apresenta o
 * DTO e envia ações: nenhum cálculo de dinheiro, nenhum id interno (a receita é a \`chave\` opaca; o candidato, um \`token\`),
 * nenhuma resolução de coincidência por semelhança. Toda ação é seguida de releitura da lista (estado revalidado pelo
 * servidor) e do resumo do mês. Valores e descrições dos candidatos passam pelo controle de privacidade existente.
 * Nunca cria receita sozinho — nem para "TED CONTA SALARIO": o cadastro é sempre um ato do usuário.
 */
const ROTULO_ESTADO: Record<EstadoCoincidenciaIpc, string> = {
  'sem-candidato': 'Sem coincidência documental',
  'pendente-decisao': 'Coincidência pendente de decisão',
  'vinculado-documental': 'Vinculada ao crédito documental',
  'confirmado-distinto': 'Confirmada como fato distinto',
  'verificacao-indisponivel': 'Verificação indisponível'
}

const TEXTO_ESTADO: Record<EstadoCoincidenciaIpc, string> = {
  'sem-candidato': 'Nenhum crédito documental acessível tem a mesma data e o mesmo valor. Entra na soma das receitas identificadas.',
  'pendente-decisao': 'Há crédito(s) documental(is) com a mesma data e o mesmo valor. Decida cada um: enquanto houver decisão pendente, esta receita NÃO entra na soma.',
  'vinculado-documental': 'Você declarou que esta receita é o mesmo fato de um crédito documental. O crédito documental já conta; esta receita NÃO entra na soma (evita contar duas vezes).',
  'confirmado-distinto': 'Você confirmou que esta receita é um fato distinto de todos os créditos documentais coincidentes. Entra na soma.',
  'verificacao-indisponivel': 'Não foi possível verificar se há crédito documental coincidente (fonte indisponível). Enquanto isso, esta receita NÃO entra na soma.'
}

const ROTULO_HISTORICO: Record<HistoricoReceitaManualIpc['rotulo'], string> = {
  registro: 'Receita registrada',
  descricao: 'Descrição alterada',
  valor: 'Valor alterado',
  data: 'Data de recebimento alterada',
  categoria: 'Categoria alterada',
  subcategoria: 'Subcategoria alterada',
  estado: 'Situação alterada',
  'vinculo-registrado': 'Vínculo com crédito documental registrado',
  'distinto-registrado': 'Confirmada como fato distinto de um crédito documental',
  'decisao-revogada': 'Decisão desfeita',
  'decisao-substituida': 'Decisão substituída por outra',
  'decisao-invalidada': 'Decisão invalidada (o crédito documental deixou de valer ou a receita mudou)'
}

const TEXTO_FALHA: Record<MotivoFalhaReceitaManualIpc, string> = {
  'campo-invalido': 'Confira os campos: há um valor que não pôde ser aceito.',
  'nao-encontrada': 'Esta receita não foi encontrada.',
  'versao-antiga': 'Esta receita mudou desde que você a abriu. Os dados foram atualizados — confira e tente de novo.',
  'receita-cancelada': 'Esta receita está cancelada e não pode mais ser alterada.',
  'candidato-inexistente': 'Este crédito documental não coincide mais com a receita. Os dados foram atualizados.',
  'verificacao-indisponivel': 'Não foi possível verificar os créditos documentais agora; nenhuma decisão foi registrada.',
  'candidato-ja-vinculado': 'Este crédito documental já está vinculado a outra receita manual.',
  'receita-ja-vinculada': 'Esta receita já está vinculada a outro crédito documental — uma receita é um fato só.',
  'chave-reutilizada-com-dados-diferentes': 'Esta solicitação já foi feita com outros dados. Recarregue o formulário.',
  'decisao-inexistente': 'Não há decisão a desfazer neste crédito.',
  'decisao-nao-ativa': 'Esta decisão não está mais ativa.',
  erro: 'Não foi possível concluir a ação. Nada foi presumido.'
}

const SUGESTOES_SUBCATEGORIA = ['Salário', 'Aluguel', 'Outras receitas']
const novaChave = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `manual-${Date.now()}-${Math.random().toString(16).slice(2)}`)

interface Formulario {
  chave: string
  editando: ReceitaManualIpc | null
  descricao: string
  valor: string
  data: string
  categoria: string
  subcategoria: string
}

function formularioVazio(periodo: PeriodoIpc): Formulario {
  const mes = String(periodo.mes).padStart(2, '0')
  return { chave: novaChave(), editando: null, descricao: '', valor: '', data: `${periodo.ano}-${mes}-01`, categoria: 'Receitas', subcategoria: '' }
}

export function ReceitasManuais({ periodo, mascarar, onAlterado }: { periodo: PeriodoIpc; mascarar: (t: string) => string; onAlterado: () => void }) {
  const { ocultarValores } = useValoresOcultos()
  const [lista, setLista] = useState<ReceitaManualIpc[] | null>(null)
  const [erroLeitura, setErroLeitura] = useState(false)
  const [formulario, setFormulario] = useState<Formulario | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const [historicoAberto, setHistoricoAberto] = useState<string | null>(null)
  const [confirmandoCancelamento, setConfirmandoCancelamento] = useState<string | null>(null)

  const carregar = useCallback(async () => {
    try {
      setLista(await window.aureon.receitasManuais.listar(periodo))
      setErroLeitura(false)
    } catch {
      setErroLeitura(true) // nunca "nenhuma receita" como conclusão
    }
  }, [periodo])

  useEffect(() => {
    setLista(null)
    setFormulario(null)
    setAviso(null)
    void carregar()
  }, [carregar])

  /** Toda ação: executa, RELÊ a lista (estado revalidado) e o resumo do mês; nunca presume o desfecho. */
  async function executar(acao: () => Promise<ResultadoReceitaManualIpc>, aoOk?: () => void) {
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

  function salvar() {
    // Com valores ocultos o valor não está visível: nunca grava às cegas (use "Mostrar valores").
    if (!formulario || ocultarValores) return
    const f = formulario
    const subcategoria = f.subcategoria.trim() === '' ? null : f.subcategoria
    if (f.editando) {
      const versaoEsperada = f.editando.versao
      void executar(
        () => window.aureon.receitasManuais.editar({ chave: f.editando!.chave, versaoEsperada, descricao: f.descricao, valor: f.valor, data: f.data, categoria: f.categoria, subcategoria }),
        () => setFormulario(null)
      )
    } else {
      void executar(
        () => window.aureon.receitasManuais.cadastrar({ chave: f.chave, descricao: f.descricao, valor: f.valor, data: f.data, categoria: f.categoria, subcategoria }),
        () => setFormulario(null)
      )
    }
  }

  function editar(r: ReceitaManualIpc) {
    setAviso(null)
    setFormulario({ chave: r.chave, editando: r, descricao: r.descricao, valor: r.valor.replace('.', ','), data: r.data, categoria: r.categoria, subcategoria: r.subcategoria ?? '' })
  }

  const campo = (rotulo: string, id: string, valor: string, aoMudar: (v: string) => void, extra?: { type?: string; list?: string; placeholder?: string }) => (
    <label className="receita-manual__campo">
      <span>{rotulo}</span>
      <input data-testid={`receita-manual-campo-${id}`} type={extra?.type ?? 'text'} list={extra?.list} placeholder={extra?.placeholder} value={valor} onChange={(e) => aoMudar(e.target.value)} />
    </label>
  )

  return (
    <section className="modulo fin-manual" data-testid="receitas-manuais" data-navegacao-rapida-bloqueada={formulario !== null || ocupado || confirmandoCancelamento !== null}>
      <div className="modulo__cab">
        <h2>Outras receitas (cadastro manual)</h2>
        {!formulario && (
          <button type="button" className="botao-secundario" data-testid="receitas-manuais-nova" disabled={ocupado} onClick={() => setFormulario(formularioVazio(periodo))}>
            + Nova receita manual
          </button>
        )}
      </div>
      <p className="movimentacoes__nota-compacta" data-testid="receitas-manuais-nota">
        Registre aqui <b>só o que NÃO aparece em nenhum documento importado</b>.
      </p>
      <details className="pat-fontes__det fin-manual__det" data-testid="receitas-manuais-como-funciona">
        <summary>Como funciona</summary>
        <p className="movimentacoes__nota-compacta">
          O Aureon nunca cria receita manual sozinho — nem para um crédito de salário que já aparece no extrato. Salário pode ser escolhido como
          subcategoria apenas para um recebimento sem documento.
        </p>
      </details>

      {erroLeitura && (
        <p className="home__nota" role="status" data-testid="receitas-manuais-erro">
          Não foi possível carregar as receitas manuais deste mês. Isso não significa que não existam.
        </p>
      )}
      {aviso && (
        <p className="home__nota" role="status" data-testid="receitas-manuais-aviso">
          {aviso}
        </p>
      )}

      {formulario && (
        <form
          className="receita-manual__form"
          data-testid="receita-manual-form"
          onSubmit={(e) => {
            e.preventDefault()
            salvar()
          }}
        >
          {campo('Descrição', 'descricao', formulario.descricao, (v) => setFormulario({ ...formulario, descricao: v }))}
          <CampoValorPrivado className="receita-manual__campo" rotulo="Valor recebido (R$)" testId="receita-manual-campo-valor" valor={formulario.valor} onChange={(v) => setFormulario({ ...formulario, valor: v })} placeholder="0,00" />
          {campo('Data efetiva de recebimento', 'data', formulario.data, (v) => setFormulario({ ...formulario, data: v }), { type: 'date' })}
          {campo('Categoria', 'categoria', formulario.categoria, (v) => setFormulario({ ...formulario, categoria: v }))}
          {campo('Subcategoria', 'subcategoria', formulario.subcategoria, (v) => setFormulario({ ...formulario, subcategoria: v }), { list: 'receita-manual-subcategorias' })}
          <datalist id="receita-manual-subcategorias">
            {SUGESTOES_SUBCATEGORIA.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
          {ocultarValores && (
            <p className="modulo__nota" data-testid="receita-manual-valores-ocultos-aviso">
              Valores ocultos: para conferir, editar ou salvar, use “Mostrar valores”.
            </p>
          )}
          <div className="receita-manual__acoes">
            <button type="submit" className="botao-primario" data-testid="receita-manual-salvar" disabled={ocupado || ocultarValores}>
              {formulario.editando ? 'Salvar alterações' : 'Cadastrar receita'}
            </button>
            <button type="button" className="botao-secundario" data-testid="receita-manual-descartar" onClick={() => setFormulario(null)}>
              Descartar
            </button>
          </div>
        </form>
      )}

      {lista !== null && lista.length === 0 && !erroLeitura && (
        <p className="movimentacoes__nota-compacta" data-testid="receitas-manuais-vazio">
          Nenhuma receita manual registrada neste mês.
        </p>
      )}

      <ul className="distribuicao-categorias" data-testid="receitas-manuais-lista">
        {(lista ?? []).map((r) => (
          <li key={r.chave} data-testid={`receita-manual-${r.chave}`} data-estado={r.estado} data-coincidencia={r.coincidencia?.estado ?? 'cancelada'} data-entra-na-soma={r.entraNaSoma ? 'sim' : 'nao'}>
            <div className="distribuicao-categorias__cabecalho">
              <span data-testid={`receita-manual-${r.chave}-descricao`}>{r.descricao}</span>
              <span data-testid={`receita-manual-${r.chave}-valor`}>{mascarar(formatarMoedaExibicao(r.valor))}</span>
            </div>
            <p className="movimentacoes__nota-compacta">
              {formatarDataExibicao(r.data)} · {r.categoria}
              {r.subcategoria ? ` / ${r.subcategoria}` : ''} · <b>Cadastro manual</b>
              {r.estado === 'cancelada' && ' · CANCELADA'}
            </p>
            <p className="movimentacoes__nota-compacta" data-testid={`receita-manual-${r.chave}-estado`}>
              {r.coincidencia === null ? (
                <>Cancelada: não entra em nenhuma soma.</>
              ) : (
                <>
                  <b>{ROTULO_ESTADO[r.coincidencia.estado]}.</b> {TEXTO_ESTADO[r.coincidencia.estado]}
                </>
              )}
            </p>

            {r.coincidencia && r.coincidencia.candidatos.length > 0 && (
              <div data-testid={`receita-manual-${r.chave}-candidatos`}>
                <p className="movimentacoes__nota-compacta">
                  Créditos documentais com a MESMA data e o MESMO valor. Coincidência é só um aviso — não prova que sejam o mesmo fato; decida cada um:
                </p>
                <ul>
                  {r.coincidencia.candidatos.map((c) => (
                    <Candidato key={c.token} c={c} chave={r.chave} mascarar={mascarar} ocupado={ocupado} executar={executar} />
                  ))}
                </ul>
              </div>
            )}

            {r.estado === 'ativa' && (
              <div className="receita-manual__acoes">
                <button type="button" className="botao-secundario" data-testid={`receita-manual-${r.chave}-editar`} disabled={ocupado} onClick={() => editar(r)}>
                  Editar
                </button>
                {confirmandoCancelamento === r.chave ? (
                  <>
                    <button
                      type="button"
                      className="botao-primario"
                      data-testid={`receita-manual-${r.chave}-confirmar-cancelamento`}
                      disabled={ocupado}
                      onClick={() =>
                        void executar(
                          () => window.aureon.receitasManuais.cancelar({ chave: r.chave, versaoEsperada: r.versao }),
                          () => setConfirmandoCancelamento(null)
                        )
                      }
                    >
                      Confirmar cancelamento
                    </button>
                    <button type="button" className="botao-secundario" onClick={() => setConfirmandoCancelamento(null)}>
                      Manter
                    </button>
                  </>
                ) : (
                  <button type="button" className="botao-secundario" data-testid={`receita-manual-${r.chave}-cancelar`} disabled={ocupado} onClick={() => setConfirmandoCancelamento(r.chave)}>
                    Cancelar receita
                  </button>
                )}
              </div>
            )}
            <button type="button" className="botao-link" data-testid={`receita-manual-${r.chave}-historico-toggle`} onClick={() => setHistoricoAberto(historicoAberto === r.chave ? null : r.chave)}>
              {historicoAberto === r.chave ? 'Ocultar histórico' : 'Ver histórico'}
            </button>
            {historicoAberto === r.chave && (
              <ul data-testid={`receita-manual-${r.chave}-historico`}>
                {r.historico.map((h, i) => (
                  <li key={i}>
                    {ROTULO_HISTORICO[h.rotulo]}
                    {h.anterior !== null || h.novo !== null ? `: ${exibirValorHistorico(h, h.anterior, mascarar)} → ${exibirValorHistorico(h, h.novo, mascarar)}` : ''}
                    {h.motivo ? ` (${h.motivo})` : ''} · {formatarMomentoExibicao(h.quando)}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Valor do histórico: dinheiro passa pela máscara de privacidade; nulo é "—". Só apresentação. */
function exibirValorHistorico(h: HistoricoReceitaManualIpc, v: string | null, mascarar: (t: string) => string): string {
  if (v === null) return '—'
  return h.dinheiro ? mascarar(formatarMoedaExibicao(v)) : v
}

function Candidato({
  c,
  chave,
  mascarar,
  ocupado,
  executar
}: {
  c: CandidatoReceitaManualIpc
  chave: string
  mascarar: (t: string) => string
  ocupado: boolean
  executar: (acao: () => Promise<ResultadoReceitaManualIpc>) => Promise<void>
}) {
  const decidir = (decisao: 'vincular' | 'distinto') => executar(() => window.aureon.receitasManuais.decidir({ chave, candidato: c.token, decisao, solicitacao: novaChave() }))
  return (
    <li data-testid={`receita-manual-candidato-${c.token}`} data-decisao={c.decisao ?? 'pendente'}>
      <div className="distribuicao-categorias__cabecalho">
        <span>
          {c.origem} · {formatarDataExibicao(c.data)}
        </span>
        <span data-testid={`receita-manual-candidato-${c.token}-valor`}>{mascarar(formatarMoedaExibicao(c.valor))}</span>
      </div>
      <p className="movimentacoes__nota-compacta" data-testid={`receita-manual-candidato-${c.token}-descricao`}>
        {mascarar(c.descricao)}
      </p>
      {c.decisao === null ? (
        <div className="receita-manual__acoes">
          <button type="button" className="botao-secundario" data-testid={`receita-manual-candidato-${c.token}-vincular`} disabled={ocupado} onClick={() => void decidir('vincular')}>
            É o mesmo fato (vincular)
          </button>
          <button type="button" className="botao-secundario" data-testid={`receita-manual-candidato-${c.token}-distinto`} disabled={ocupado} onClick={() => void decidir('distinto')}>
            É um fato distinto
          </button>
        </div>
      ) : (
        <div className="receita-manual__acoes">
          <span data-testid={`receita-manual-candidato-${c.token}-decisao`}>{c.decisao === 'vinculado' ? 'Vinculado: é o mesmo fato.' : 'Confirmado: fato distinto.'}</span>
          <button
            type="button"
            className="botao-link"
            data-testid={`receita-manual-candidato-${c.token}-desfazer`}
            disabled={ocupado}
            onClick={() => void executar(() => window.aureon.receitasManuais.desfazer({ chave, candidato: c.token }))}
          >
            Desfazer decisão
          </button>
        </div>
      )}
    </li>
  )
}
