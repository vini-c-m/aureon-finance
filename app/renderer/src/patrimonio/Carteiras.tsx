import { useState } from 'react'
import type { ListagemCarteirasIpc, ResultadoCarteiraIpc } from '../../../application/ipc-contract'

/**
 * Carteiras cadastradas pelo usuário. A carteira é um AGRUPADOR manual que o usuário atribui a
 * ativos (em "Posições"); NÃO é Titular (comprovado por documento) e não muda nenhum valor nem total. Mensagens vêm prontas do backend.
 */
export function Carteiras({ lista, erro, onAlterado }: { lista: ListagemCarteirasIpc | null; erro: boolean; onAlterado: () => Promise<void> }) {
  const [novoNome, setNovoNome] = useState('')
  const [editando, setEditando] = useState<{ chave: string; nome: string } | null>(null)
  const [confirmandoExclusao, setConfirmandoExclusao] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)

  async function executar(acao: () => Promise<ResultadoCarteiraIpc>, aoOk: () => void) {
    setOcupado(true)
    setAviso(null)
    try {
      const r = await acao()
      if (r.ok) aoOk()
      else setAviso(r.mensagem)
    } catch {
      setAviso('Não foi possível concluir a ação. Nada foi alterado.')
    } finally {
      await onAlterado()
      setOcupado(false)
    }
  }

  const carteiras = lista?.carteiras ?? []

  return (
    <section className="modulo carteiras-usuario" aria-label="Carteiras" data-testid="carteiras">
      <div className="modulo__cab">
        <h2>Minhas carteiras</h2>
      </div>
      <p className="modulo__nota" data-testid="carteiras-nota">
        Carteiras são agrupamentos que você cria e atribui aos seus ativos, em Posições. Não são o titular do documento (quando
        comprovado) e não alteram valores nem totais — servem só para você organizar.
      </p>

      {erro && (
        <p className="home__nota" role="status" data-testid="carteiras-erro">
          Não foi possível carregar suas carteiras. Isso não significa que não existam.
        </p>
      )}
      {aviso && (
        <p className="home__nota" role="status" data-testid="carteiras-aviso">
          {aviso}
        </p>
      )}

      <form
        className="carteiras-usuario__nova"
        onSubmit={(e) => {
          e.preventDefault()
          void executar(() => window.aureon.carteiras.criar({ nome: novoNome }), () => setNovoNome(''))
        }}
      >
        <label className="bem-manual__campo">
          <span>Nova carteira</span>
          <input data-testid="carteiras-novo-nome" value={novoNome} maxLength={60} placeholder="Ex.: Longo prazo" onChange={(e) => setNovoNome(e.target.value)} />
        </label>
        <button type="submit" className="botao-secundario" data-testid="carteiras-criar" disabled={ocupado || novoNome.trim() === ''}>
          + Criar carteira
        </button>
      </form>

      {lista !== null && carteiras.length === 0 && !erro && (
        <p className="estado-vazio__texto" data-testid="carteiras-vazio">
          Nenhuma carteira criada ainda.
        </p>
      )}

      <ul className="bem-manual__lista" data-testid="carteiras-lista">
        {carteiras.map((c) => (
          <li key={c.chave} data-testid={`carteira-${c.chave}`}>
            {editando?.chave === c.chave ? (
              <form
                className="carteiras-usuario__nova"
                onSubmit={(e) => {
                  e.preventDefault()
                  void executar(() => window.aureon.carteiras.renomear({ chave: c.chave, nome: editando.nome }), () => setEditando(null))
                }}
              >
                <input
                  aria-label="Novo nome da carteira"
                  data-testid={`carteira-${c.chave}-nome-campo`}
                  value={editando.nome}
                  maxLength={60}
                  onChange={(e) => setEditando({ chave: c.chave, nome: e.target.value })}
                />
                <button type="submit" className="botao-primario" data-testid={`carteira-${c.chave}-salvar`} disabled={ocupado || editando.nome.trim() === ''}>
                  Salvar nome
                </button>
                <button type="button" className="botao-secundario" onClick={() => setEditando(null)}>
                  Descartar
                </button>
              </form>
            ) : (
              <div className="bem-manual__linha">
                <div className="bem-manual__texto">
                  <span className="bem-manual__nome" data-testid={`carteira-${c.chave}-nome`}>
                    {c.nome}
                  </span>
                  <span className="bem-manual__meta" data-testid={`carteira-${c.chave}-qtd`}>
                    {c.quantidadeAtivos} {c.quantidadeAtivos === 1 ? 'ativo atribuído' : 'ativos atribuídos'} <span aria-hidden="true">•</span> <b>Criada por você</b>
                  </span>
                </div>
                <div className="bem-manual__acoes">
                  <button
                    type="button"
                    className="botao-secundario"
                    data-testid={`carteira-${c.chave}-renomear`}
                    disabled={ocupado}
                    onClick={() => {
                      setAviso(null)
                      setEditando({ chave: c.chave, nome: c.nome })
                    }}
                  >
                    Renomear
                  </button>
                  {confirmandoExclusao === c.chave ? (
                    <>
                      <button
                        type="button"
                        className="botao-primario"
                        data-testid={`carteira-${c.chave}-confirmar-exclusao`}
                        disabled={ocupado}
                        onClick={() => void executar(() => window.aureon.carteiras.excluir({ chave: c.chave }), () => setConfirmandoExclusao(null))}
                      >
                        Confirmar exclusão
                      </button>
                      <button type="button" className="botao-secundario" onClick={() => setConfirmandoExclusao(null)}>
                        Manter
                      </button>
                    </>
                  ) : (
                    <button type="button" className="botao-secundario" data-testid={`carteira-${c.chave}-excluir`} disabled={ocupado} onClick={() => setConfirmandoExclusao(c.chave)}>
                      Excluir
                    </button>
                  )}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
