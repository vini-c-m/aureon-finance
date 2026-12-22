import { useEffect, useState } from 'react'
import type { ProventoAReceberIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'

/**
 * Proventos "A receber": linhas provisionadas pelo BTG SEM data de pagamento. Não são decisão (nada a responder) nem recebimento: ficam
 * aqui, separados de Meus Proventos, e viram "recebidos" sozinhos quando o crédito aparece no extrato da conta. Nenhum cálculo no renderer —
 * o backend entrega a lista pronta (extrato vigente mais recente de cada conta); sem itens, a seção não aparece.
 */
export function ProventosAReceber() {
  const [itens, setItens] = useState<ProventoAReceberIpc[]>([])
  // Falha de leitura nunca some em silêncio como "nada a receber".
  const [erro, setErro] = useState(false)
  const [tentativa, setTentativa] = useState(0)
  const { mascarar } = useValoresOcultos()

  useEffect(() => {
    let cancelado = false
    Promise.resolve()
      .then(() => window.aureon.patrimonio.listarProventosAReceber())
      .then((r) => { if (!cancelado) { setItens(r); setErro(false) } })
      .catch(() => { if (!cancelado) setErro(true) })
    return () => { cancelado = true }
  }, [tentativa])

  if (erro && itens.length === 0) {
    return (
      <p role="alert" className="modulo__nota" data-testid="proventos-a-receber-erro">
        Não foi possível verificar os proventos a receber. <button type="button" onClick={() => setTentativa((n) => n + 1)}>Tentar novamente</button>
      </p>
    )
  }
  if (itens.length === 0) return null
  return (
    <section className="card proventos-a-receber" data-testid="proventos-a-receber" aria-label="Proventos a receber">
      <h2>A receber</h2>
      {/* O cartão não tem controle nenhum (nada a responder), então a frase fica inteira; só o "nada a responder" ganha destaque. */}
      <p className="patrimonio__nota-compacta" data-testid="proventos-a-receber-nota">
        <span className="pr-a-receber__ok">
          <span aria-hidden="true">✓ </span>Não há nada a responder.
        </span>{' '}
        Proventos provisionados pelo BTG sem data de pagamento informada: entram em Meus Proventos quando o crédito aparecer no extrato da conta e não estão somados
        ao que já foi recebido.
      </p>
      <ul className="patrimonio__lista-compacta" data-testid="proventos-a-receber-lista">
        {itens.map((p, i) => (
          <li className="patrimonio__linha" key={`${p.descricao}-${i}`} data-testid={`proventos-a-receber-${i}`}>
            <div className="patrimonio__linha-principal">
              <span className="patrimonio__linha-nome">{p.descricao}</span>
              <span className="patrimonio__linha-meta">{p.tipoProvento}{p.titular ? ` • ${p.titular}` : ''}</span>
            </div>
            <span className="patrimonio__linha-valor">{mascarar(formatarMoedaExibicao(p.valor))}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
