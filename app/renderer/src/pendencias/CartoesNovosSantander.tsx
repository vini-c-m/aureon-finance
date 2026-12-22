import { useCallback, useEffect, useState } from 'react'
import type { CartoesNovosSantanderIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { avisarClassificacaoMudou } from '../home/useDecisoesPendentes'

/**
 * Cartão novo na fatura Santander, no mesmo produto do cartão com regra especial (aporte). Até você dizer o que ele é, as compras seguem a
 * classificação normal: o Aureon nunca presume que um cartão novo substitui outro. Esta seção só apresenta e devolve a escolha; a regra, a reaplicação e a
 * reavaliação são do backend. Só os quatro últimos dígitos (o que a fatura imprime) aparecem aqui.
 */
type Dados = Extract<CartoesNovosSantanderIpc, { estado: 'ok' }>
type Estado = { tipo: 'carregando' } | { tipo: 'erro' } | { tipo: 'pronto'; dados: Dados }

const TRATAMENTO: Record<string, string> = { 'aporte-cotas-gouveias': 'aporte em investimento', consumo: 'consumo' }
const reais = (centavos: number) => formatarMoedaExibicao((centavos / 100).toFixed(2))
const MENSAGEM_ERRO: Record<string, string> = {
  invalida: 'Escolha inválida. Nada foi gravado.',
  'cartao-nao-pendente': 'Este cartão já foi decidido. A lista foi atualizada.',
  'cartao-anterior-sem-regra': 'O cartão escolhido como anterior não tem regra ativa. Nada foi gravado.'
}

export function CartoesNovosSantander({ onDecidido }: { onDecidido?: () => void } = {}) {
  const { mascarar } = useValoresOcultos()
  const [estado, setEstado] = useState<Estado>({ tipo: 'carregando' })
  const [escolha, setEscolha] = useState<Record<string, string>>({})
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [mensagem, setMensagem] = useState<Record<string, string>>({})
  const api = window.aureon?.cartoesNovosSantander

  const carregar = useCallback(async () => {
    if (!api?.listar) return
    try {
      const r = await api.listar()
      setEstado(r.estado === 'ok' ? { tipo: 'pronto', dados: r } : { tipo: 'erro' })
    } catch {
      setEstado({ tipo: 'erro' })
    }
  }, [api])

  useEffect(() => {
    void carregar()
  }, [carregar])

  if (!api?.listar) return null
  if (estado.tipo === 'carregando') return null
  if (estado.tipo === 'erro') {
    return (
      <section className="pend-secao" data-testid="cartoes-novos-santander-erro">
        <p className="alerta alerta--erro" role="alert">
          Não foi possível verificar cartões novos nas faturas Santander. Isso não significa que não haja nenhum.
        </p>
        <button type="button" className="botao-secundario" onClick={() => void carregar()}>
          Tentar de novo
        </button>
      </section>
    )
  }
  const d = estado.dados
  if (d.cartoes.length === 0) return null

  const decidir = async (cartao: string) => {
    const valor = escolha[cartao] ?? ''
    if (valor === '') return
    setOcupado(cartao)
    try {
      const r = await api.decidir(valor === 'consumo' ? { cartao, decisao: 'consumo' } : { cartao, decisao: 'substitui', cartaoAnterior: valor })
      if (r.resultado === 'registrada') {
        setMensagem((m) => ({ ...m, [cartao]: '' }))
        avisarClassificacaoMudou() // a decisão reaplica as regras de cartão: totais, selo e Central relêem
        onDecidido?.()
      } else setMensagem((m) => ({ ...m, [cartao]: MENSAGEM_ERRO[r.resultado] ?? 'Não foi possível registrar.' }))
      await carregar()
    } catch {
      setMensagem((m) => ({ ...m, [cartao]: 'Não foi possível registrar. Nada foi alterado.' }))
    } finally {
      setOcupado(null)
    }
  }

  return (
    <section className="pend-secao" data-testid="cartoes-novos-santander" aria-label="Cartões novos na fatura Santander">
      <header className="pend-secao__cab">
        <h2>{d.cartoes.length === 1 ? 'Um cartão novo apareceu na fatura Santander' : `${d.cartoes.length} cartões novos apareceram na fatura Santander`}</h2>
        <span className="pend-secao__origem">Fatura Santander</span>
      </header>
      <p className="pend-dica">
        No mesmo produto existe um cartão com tratamento especial (aporte). O Aureon não presume que o cartão novo o substitui: por enquanto as compras dele são classificadas como consumo normal. Se ele substitui o cartão de aporte, responda aqui e elas passam a aporte; o que você classificou à mão não muda.
      </p>
      <ul className="pend-decisoes">
        {d.cartoes.map((c) => (
          <li className="pend-decisao" key={c.cartao} data-testid={`cartao-novo-${c.cartao}`}>
            <div className="pend-decisao__topo">
              <h3>Cartão final {c.cartao}</h3>
              <p className="pend-decisao__resumo">
                {c.compras} {c.compras === 1 ? 'compra' : 'compras'} · {mascarar(reais(c.totalCentavos))}
              </p>
            </div>
            <fieldset className="pend-opcoes">
              <legend>O que é este cartão?</legend>
              {d.substituiveis.map((s) => (
                <label key={s.cartao}>
                  <input type="radio" name={`cartao-novo-${c.cartao}`} value={s.cartao} checked={escolha[c.cartao] === s.cartao} onChange={() => setEscolha((e) => ({ ...e, [c.cartao]: s.cartao }))} data-testid={`cartao-novo-${c.cartao}-substitui-${s.cartao}`} />
                  {` Substitui o cartão final ${s.cartao} (${TRATAMENTO[s.tratamento] ?? s.tratamento})`}
                </label>
              ))}
              <label>
                <input type="radio" name={`cartao-novo-${c.cartao}`} value="consumo" checked={escolha[c.cartao] === 'consumo'} onChange={() => setEscolha((e) => ({ ...e, [c.cartao]: 'consumo' }))} data-testid={`cartao-novo-${c.cartao}-consumo`} />
                {' É um cartão de consumo (as compras seguem as categorias das lojas)'}
              </label>
            </fieldset>
            <button type="button" className="botao-primario" disabled={!escolha[c.cartao] || ocupado !== null} onClick={() => void decidir(c.cartao)} data-testid={`cartao-novo-${c.cartao}-confirmar`}>
              {ocupado === c.cartao ? 'Registrando…' : 'Confirmar'}
            </button>
            {mensagem[c.cartao] ? (
              <p className="alerta alerta--erro" role="alert">
                {mensagem[c.cartao]}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}
