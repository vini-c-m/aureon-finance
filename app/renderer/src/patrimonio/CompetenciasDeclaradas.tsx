import { useCallback, useEffect, useState } from 'react'
import type { CompetenciaDeclaradaIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { MESES_COMPLETOS, formatarMesAno } from '../format'

/**
 * Competências JÁ declaradas: o usuário vê o mês atual de cada documento e pode corrigi-lo. A correção reutiliza o
 * mecanismo do backend (`declararCompetencia` com a `versao` lida aqui): uma leitura desatualizada devolve `conflito_versao` e
 * nunca sobrescreve em silêncio. A decisão anterior fica no histórico (append-only). Nada é inferido do nome do arquivo.
 */
const CONSEQUENCIA = 'Os valores deste documento deixam de ser contados no mês atual e passam a ser contados no mês escolhido, em Patrimônio, Financeiro e Despesas. Nenhum dado é apagado e a decisão anterior fica guardada no histórico.'

function formatarMomento(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('pt-BR')
}

function Editor({ item, onFechar, onConcluido }: { item: CompetenciaDeclaradaIpc; onFechar: () => void; onConcluido: () => void }) {
  const anoAtual = new Date().getFullYear()
  const anos = [...new Set([anoAtual - 2, anoAtual - 1, anoAtual, anoAtual + 1, item.periodo.ano])].sort()
  const [ano, setAno] = useState(item.periodo.ano)
  const [mes, setMes] = useState(item.periodo.mes)
  const [revisando, setRevisando] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [aviso, setAviso] = useState<string | null>(null)
  const novo: PeriodoIpc = { ano, mes }
  const igual = ano === item.periodo.ano && mes === item.periodo.mes

  async function confirmar() {
    setEnviando(true)
    setAviso(null)
    try {
      const r = await window.aureon.patrimonio.declararCompetencia({ documentoFisicoId: item.documentoFisicoId, versaoEsperada: item.versao, periodo: novo })
      if (r.sucesso) {
        onConcluido()
        return
      }
      setAviso(
        r.motivo === 'conflito_versao'
          ? 'Este mês foi alterado depois que você abriu a tela. Atualizamos a lista; confira o mês atual e tente de novo.'
          : 'Este documento não aceita mês declarado.'
      )
      if (r.motivo === 'conflito_versao') onConcluido()
    } catch {
      setAviso('Não foi possível salvar a correção. Nada foi alterado.')
    } finally {
      setEnviando(false)
    }
  }

  return (
    <div className="competencia-editor" data-testid={`competencia-editor-${item.documentoFisicoId}`} data-navegacao-rapida-bloqueada="true">
      <div className="resumo-carteira__declarar-competencia-form">
        <select aria-label="Novo ano do documento" value={ano} disabled={enviando || revisando} onChange={(e) => setAno(Number(e.target.value))} data-testid="competencia-editor-ano">
          {anos.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <select aria-label="Novo mês do documento" value={mes} disabled={enviando || revisando} onChange={(e) => setMes(Number(e.target.value))} data-testid="competencia-editor-mes">
          {MESES_COMPLETOS.map((nome, i) => <option key={nome} value={i + 1}>{nome}</option>)}
        </select>
        {!revisando && (
          <button type="button" className="botao-secundario" disabled={igual} onClick={() => setRevisando(true)} data-testid="competencia-editor-revisar">
            Revisar correção
          </button>
        )}
        <button type="button" className="botao-secundario" onClick={onFechar} disabled={enviando} data-testid="competencia-editor-cancelar">
          Cancelar
        </button>
      </div>
      {revisando && (
        <div role="alert" className="competencia-editor__confirmacao" data-testid="competencia-editor-confirmacao">
          <p>
            Corrigir o mês de <b>{formatarMesAno(item.periodo)}</b> para <b>{formatarMesAno(novo)}</b>?
          </p>
          <p className="patrimonio__nota-compacta">{CONSEQUENCIA}</p>
          <button type="button" className="botao-primario" disabled={enviando} onClick={() => void confirmar()} data-testid="competencia-editor-confirmar">
            Confirmar correção
          </button>{' '}
          <button type="button" className="botao-secundario" disabled={enviando} onClick={() => setRevisando(false)}>
            Voltar
          </button>
        </div>
      )}
      {aviso && <p className="home__nota" role="status" data-testid="competencia-editor-aviso">{aviso}</p>}
    </div>
  )
}

export function CompetenciasDeclaradas({ recarga = 0, onAlterado }: { recarga?: number; onAlterado?: () => void }) {
  const [itens, setItens] = useState<CompetenciaDeclaradaIpc[] | null>(null)
  const [erro, setErro] = useState(false)
  const [editando, setEditando] = useState<string | null>(null)
  const [historicoAberto, setHistoricoAberto] = useState<string | null>(null)

  const carregar = useCallback(async () => {
    try {
      if (typeof window.aureon?.patrimonio?.competenciasDeclaradas !== 'function') { setItens([]); return }
      setItens(await window.aureon.patrimonio.competenciasDeclaradas())
      setErro(false)
    } catch {
      setErro(true)
    }
  }, [])
  useEffect(() => { void carregar() }, [carregar, recarga])

  if (erro) {
    return <p className="home__nota" role="status" data-testid="competencias-declaradas-erro">Não foi possível carregar os meses já declarados. Isso não significa que não existam.</p>
  }
  if (!itens || itens.length === 0) return null

  return (
    <section className="modulo competencias-declaradas" aria-label="Meses declarados" data-testid="competencias-declaradas">
      <div className="modulo__cab">
        <h2>Meses declarados</h2>
      </div>
      <p className="modulo__nota" data-testid="competencias-declaradas-nota">
        Mês de cada documento sem data confiável. O Aureon o identifica sozinho quando a posição XP do mesmo titular comprova a data-base; nos demais, é o mês que você informou. Corrija aqui se precisar: o histórico da decisão anterior é preservado.
      </p>
      <ul className="bem-manual__lista">
        {itens.map((i) => (
          <li key={i.documentoFisicoId} data-testid={`competencia-declarada-${i.documentoFisicoId}`}>
            <div className="distribuicao-categorias__cabecalho">
              <span data-testid={`competencia-declarada-${i.documentoFisicoId}-arquivo`}>{i.nomeArquivoOriginal ?? 'Documento sem nome registrado'}</span>
              <span data-testid={`competencia-declarada-${i.documentoFisicoId}-mes`}>{formatarMesAno(i.periodo)}</span>
            </div>
            {i.origem !== undefined && (
              <p className="patrimonio__nota-compacta" data-testid={`competencia-declarada-${i.documentoFisicoId}-origem`}>
                {i.origem === 'identificada-pelo-xp' ? 'Identificado pelo Aureon pela posição XP do mesmo titular (data-base do arquivo comprovada pelo conteúdo)' : 'Informado por você'}
              </p>
            )}
            {editando === i.documentoFisicoId ? (
              <Editor
                item={i}
                onFechar={() => setEditando(null)}
                onConcluido={() => { setEditando(null); void carregar(); onAlterado?.() }}
              />
            ) : (
              <div className="bem-manual__acoes">
                <button type="button" className="botao-secundario" onClick={() => setEditando(i.documentoFisicoId)} data-testid={`competencia-declarada-${i.documentoFisicoId}-corrigir`}>
                  Corrigir mês
                </button>
                {i.historico.length > 1 && (
                  <button type="button" className="botao-link" onClick={() => setHistoricoAberto(historicoAberto === i.documentoFisicoId ? null : i.documentoFisicoId)} data-testid={`competencia-declarada-${i.documentoFisicoId}-historico-toggle`}>
                    {historicoAberto === i.documentoFisicoId ? 'Ocultar histórico' : 'Ver histórico'}
                  </button>
                )}
              </div>
            )}
            {historicoAberto === i.documentoFisicoId && (
              <ul data-testid={`competencia-declarada-${i.documentoFisicoId}-historico`}>
                {i.historico.map((h, idx) => (
                  <li key={idx}>
                    {h.anterior ? formatarMesAno(h.anterior) : 'sem mês'} → {formatarMesAno(h.novo)} · {formatarMomento(h.alteradoEm)}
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
