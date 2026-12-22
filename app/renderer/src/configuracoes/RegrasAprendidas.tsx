import { useCallback, useEffect, useState } from 'react'
import type { RegraAprendidaListaIpc, TaxonomiaEntradaIpc } from '../../../application/ipc-contract'

/**
 * Governança do aprendizado (S6): o que o Aureon aprendeu das suas decisões, com "Esquecer" e "Reativar" explícitos. Só texto
 * reconhecível — nunca valor financeiro, id, versão, JSON nem chave normalizada (o `ref` é opaco e não é exibido). Candidata aparece
 * como "Aguardando confirmação", nunca como regra já aprendida, e não oferece "Reativar".
 */
const ROTULO_ESTADO: Record<RegraAprendidaListaIpc['estado'], string> = {
  ativa: 'Ativa',
  candidata: 'Aguardando confirmação',
  suspensa: 'Suspensa',
  desativada: 'Desativada'
}

export function RegrasAprendidas() {
  const [regras, setRegras] = useState<RegraAprendidaListaIpc[] | null>(null)
  const [erro, setErro] = useState(false)
  const [aviso, setAviso] = useState<string | null>(null)
  const [ocupada, setOcupada] = useState<string | null>(null)
  // Corrigir a categoria que a regra ensinou (só o futuro; nada é reclassificado)
  const [editando, setEditando] = useState<string | null>(null)
  const [taxonomia, setTaxonomia] = useState<TaxonomiaEntradaIpc[]>([])
  const [novoPar, setNovoPar] = useState({ categoria: '', subcategoria: '' })

  const carregar = useCallback(async () => {
    try {
      setRegras(await window.aureon.regrasAprendidas.listar())
      setErro(false)
    } catch {
      setErro(true)
    }
  }, [])

  useEffect(() => {
    void carregar()
  }, [carregar])

  async function executar(regra: RegraAprendidaListaIpc, acao: 'esquecer' | 'reativar') {
    setOcupada(regra.ref)
    setAviso(null)
    try {
      const resultado = await window.aureon.regrasAprendidas[acao](regra.ref)
      if (!resultado.sucesso) setAviso(resultado.mensagem)
      else setAviso(acao === 'esquecer' ? 'Regra esquecida: movimentações futuras não serão mais classificadas por ela. O que já foi classificado não muda.' : 'Regra reativada: movimentações futuras podem voltar a usá-la. O que já foi classificado não muda.')
      await carregar()
    } catch {
      setAviso('Não foi possível concluir a ação.')
    } finally {
      setOcupada(null)
    }
  }

  async function abrirEdicao(regra: RegraAprendidaListaIpc) {
    setEditando(regra.ref)
    setNovoPar({ categoria: regra.categoria, subcategoria: regra.subcategoria })
    try {
      setTaxonomia(await window.aureon.taxonomia.listar())
    } catch {
      setTaxonomia([])
    }
  }
  async function salvarAlvo(regra: RegraAprendidaListaIpc) {
    setOcupada(regra.ref)
    setAviso(null)
    try {
      const r = await window.aureon.regrasAprendidas.alterarAlvo({ ref: regra.ref, categoria: novoPar.categoria, subcategoria: novoPar.subcategoria })
      setAviso(r.sucesso ? 'Categoria da regra corrigida: vale para as próximas movimentações. O que já foi classificado não muda.' : r.mensagem)
      if (r.sucesso) setEditando(null)
      await carregar()
    } catch {
      setAviso('Não foi possível concluir a ação.')
    } finally {
      setOcupada(null)
    }
  }

  return (
    <section className="config-secao" data-testid="configuracoes-regras-aprendidas" data-navegacao-rapida-bloqueada={editando !== null || ocupada !== null}>
      <h2 className="configuracoes__titulo">O que o Aureon aprendeu</h2>
      <p className="configuracoes__nota">
        Classificações que o Aureon reaplica a partir das suas decisões. Esquecer uma regra só vale para movimentações futuras; nada do que já foi classificado muda.
      </p>
      {erro && (
        <p className="alerta alerta--erro" data-testid="regras-aprendidas-erro">
          Não foi possível carregar as regras aprendidas.
        </p>
      )}
      {aviso && (
        <p className="home__nota" role="status" data-testid="regras-aprendidas-aviso">
          {aviso}
        </p>
      )}
      {regras !== null && regras.length === 0 && !erro && (
        <p className="configuracoes__nota" data-testid="regras-aprendidas-vazio">
          Nada aprendido ainda. Quando você corrigir uma classificação, ela aparece aqui.
        </p>
      )}
      {regras !== null && regras.length > 0 && (
        <ul className="regras-aprendidas" data-testid="regras-aprendidas-lista">
          {regras.map((regra) => (
            <li key={regra.ref} className="regras-aprendidas__item" data-testid="regra-aprendida" data-estado={regra.estado}>
              <div className="regras-aprendidas__texto">
                <strong data-testid="regra-aprendida-identificacao">{regra.identificacao}</strong>
                <span data-testid="regra-aprendida-classificacao">
                  {regra.dominio === 'Compras de terceiros'
                    ? `Compra para ${regra.terceiro ?? 'terceiro'}${regra.categoria !== '' ? ` · ${regra.categoria} / ${regra.subcategoria}` : ''}`
                    : `${regra.categoria} / ${regra.subcategoria}`}
                </span>
                <span className="regras-aprendidas__meta">
                  <span data-testid="regra-aprendida-dominio">{regra.dominio}</span>
                  <span aria-hidden="true"> • </span>
                  <span data-testid="regra-aprendida-origem">{regra.origem}</span>
                </span>
                {regra.observacao && <span className="regras-aprendidas__meta" data-testid="regra-aprendida-observacao">{regra.observacao}</span>}
              </div>
              <span className={`badge badge--regra-${regra.estado}`} data-testid="regra-aprendida-estado">
                {ROTULO_ESTADO[regra.estado]}
              </span>
              <span className="regras-aprendidas__acoes">
                {regra.podeEsquecer && (
                  <button type="button" className="botao-secundario" disabled={ocupada === regra.ref} data-testid="regra-aprendida-esquecer" onClick={() => void executar(regra, 'esquecer')}>
                    Esquecer
                  </button>
                )}
                {regra.dominio !== 'Patrimônio' && regra.dominio !== 'Compras de terceiros' && regra.estado !== 'desativada' && (
                  <button type="button" className="botao-secundario" disabled={ocupada === regra.ref} data-testid="regra-aprendida-alterar" onClick={() => void abrirEdicao(regra)}>
                    Alterar categoria
                  </button>
                )}
                {regra.podeReativar && (
                  <button type="button" className="botao-secundario" disabled={ocupada === regra.ref} data-testid="regra-aprendida-reativar" onClick={() => void executar(regra, 'reativar')}>
                    Reativar
                  </button>
                )}
              </span>
              {editando === regra.ref && (
                <div data-testid="regra-aprendida-edicao">
                  <select aria-label="Categoria" value={novoPar.categoria} onChange={(e) => setNovoPar({ categoria: e.target.value, subcategoria: '' })} data-testid="regra-aprendida-edicao-categoria">
                    {[...new Set(taxonomia.map((t) => t.categoria))].map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>{' '}
                  <select aria-label="Subcategoria" value={novoPar.subcategoria} onChange={(e) => setNovoPar({ ...novoPar, subcategoria: e.target.value })} data-testid="regra-aprendida-edicao-subcategoria">
                    <option value="">Escolha…</option>
                    {taxonomia.filter((t) => t.categoria === novoPar.categoria).map((t) => <option key={t.subcategoria} value={t.subcategoria}>{t.subcategoria}</option>)}
                  </select>{' '}
                  <button type="button" className="botao-primario" disabled={novoPar.subcategoria === '' || ocupada === regra.ref} onClick={() => void salvarAlvo(regra)} data-testid="regra-aprendida-edicao-salvar">Salvar</button>{' '}
                  <button type="button" className="botao-secundario" onClick={() => setEditando(null)}>Cancelar</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
