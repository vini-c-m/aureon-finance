import { useState } from 'react'
import type { DeclaracaoAtivoIpc, ListagemCarteirasIpc } from '../../../application/ipc-contract'
import { formatarPercentualDeclarado } from './useCarteiras'

/**
 * Declaração manual do usuário sobre um ativo: carteira e percentual de participação (itens 3 e 5).
 * Sempre rotulada como declarada. O percentual NÃO é calculado nem aplicado a valores/totais — é só o número que o usuário informou.
 */
export function DeclaracaoAtivo({
  chaveAtivo,
  rotulo,
  escopo,
  carteiras,
  declaracao,
  onSalvo
}: {
  chaveAtivo: string
  rotulo: string
  /** Escopo da declaração (fonte e titular): vale só para esta posição, nunca para o mesmo código em outra fonte/titular. */
  escopo?: string
  carteiras: ListagemCarteirasIpc
  declaracao: DeclaracaoAtivoIpc | null
  onSalvo: () => Promise<void>
}) {
  const [aberto, setAberto] = useState(false)
  const [carteiraChave, setCarteiraChave] = useState('')
  const [participacao, setParticipacao] = useState('')
  const [erro, setErro] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const id = chaveAtivo.replace(/\W+/g, '_')

  const carteiraAtual = declaracao?.carteiraChave ? (carteiras.carteiras.find((c) => c.chave === declaracao.carteiraChave) ?? null) : null

  function abrir() {
    setCarteiraChave(declaracao?.carteiraChave ?? '')
    setParticipacao(declaracao?.participacaoPercentual == null ? '' : String(declaracao.participacaoPercentual).replace('.', ','))
    setErro(null)
    setAberto(true)
  }

  async function salvar() {
    setOcupado(true)
    setErro(null)
    try {
      const r = await window.aureon.carteiras.declararAtivo({
        chaveAtivo,
        carteiraChave: carteiraChave === '' ? null : carteiraChave,
        participacao: participacao.trim() === '' ? null : participacao
      })
      if (r.ok) setAberto(false)
      else setErro(r.mensagem)
    } catch {
      setErro('Não foi possível salvar. Nada foi alterado.')
    } finally {
      await onSalvo()
      setOcupado(false)
    }
  }

  return (
    <div className="declaracao-ativo" data-testid={`declaracao-${id}`}>
      <span className="patrimonio__nota-compacta" data-testid={`declaracao-${id}-resumo`}>
        {carteiraAtual ? (
          <>
            Carteira: <b>{carteiraAtual.nome}</b>
          </>
        ) : (
          'Sem carteira'
        )}
        {declaracao?.participacaoPercentual != null && (
          <>
            {' '}
            · Participação declarada: <b>{formatarPercentualDeclarado(declaracao.participacaoPercentual)}</b>
          </>
        )}
      </span>
      {!aberto ? (
        <button type="button" className="botao-link" data-testid={`declaracao-${id}-editar`} aria-label={`Definir carteira e participação de ${rotulo}`} onClick={abrir}>
          Definir carteira e participação
        </button>
      ) : (
        <form data-navegacao-rapida-bloqueada="true"
          className="declaracao-ativo__form"
          onSubmit={(e) => {
            e.preventDefault()
            void salvar()
          }}
        >
          <label className="bem-manual__campo">
            <span>Carteira</span>
            <select data-testid={`declaracao-${id}-carteira`} value={carteiraChave} onChange={(e) => setCarteiraChave(e.target.value)}>
              <option value="">Sem carteira</option>
              {carteiras.carteiras.map((c) => (
                <option key={c.chave} value={c.chave}>
                  {c.nome}
                </option>
              ))}
            </select>
          </label>
          <label className="bem-manual__campo">
            <span>Participação declarada (%)</span>
            <input data-testid={`declaracao-${id}-participacao`} inputMode="decimal" placeholder="Ex.: 12,5" value={participacao} onChange={(e) => setParticipacao(e.target.value)} />
          </label>
          <div className="bem-manual__acoes">
            <button type="submit" className="botao-primario" data-testid={`declaracao-${id}-salvar`} disabled={ocupado}>
              Salvar
            </button>
            <button type="button" className="botao-secundario" onClick={() => setAberto(false)}>
              Descartar
            </button>
          </div>
          <span className="patrimonio__nota-compacta" data-testid={`declaracao-${id}-escopo`}>
            Número informado por você: não altera valores nem totais.{escopo ? ` Vale só para ${rotulo} em ${escopo}.` : ''}
          </span>
          {erro && (
            <p className="home__nota" role="status" data-testid={`declaracao-${id}-erro`}>
              {erro}
            </p>
          )}
        </form>
      )}
    </div>
  )
}
