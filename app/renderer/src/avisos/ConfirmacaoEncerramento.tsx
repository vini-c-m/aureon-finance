import { useEffect, useId, useRef, useState } from 'react'
import type { OperacaoEmAndamentoIpc } from '../../../application/ipc-contract'
import { importacaoEmAndamento, useImportacaoDaSessao } from '../adicionar-documentos/importacao-store'
import { ICONE_ENCERRAR, SAIDA_MS } from './CartaoAviso'
import './avisos.css'

/**
 * "Encerrar o Aureon?". Só apresentação: quem decide se a janela fecha é o processo principal (`main/encerramento.ts`), ANTES de fechar qualquer coisa — cancelar
 * mantém o banco aberto. Fica na Raiz, então vale também na tela do PIN (não mostra nenhum dado).
 *
 *  - foco inicial em "Continuar usando"; Enter/Espaço segurados não acionam nada; Esc cancela; pedir de novo não abre outro diálogo;
 *  - com uma operação em andamento, diz qual é e oferece "Encerrar quando terminar" (cancelável). Não existe encerramento forçado, e nada afirma que "os dados estão salvos";
 *  - a consulta ao processo principal só existe com o diálogo aberto e uma operação em andamento.
 */
export const CONSULTA_MS = 500
type Fase = 'fechado' | 'pergunta' | 'esperando' | 'encerrando' | 'saindo'

const OPERACAO: Record<OperacaoEmAndamentoIpc, string> = {
  importacao: 'Há uma importação em andamento, e o Aureon não vai interrompê-la.',
  'leitura-imagem': 'Há uma leitura por imagem em andamento, e o Aureon não vai interrompê-la.',
  backup: 'Há um backup ou uma restauração em andamento, e o Aureon não vai interrompê-lo.',
  gravacao: 'O Aureon está gravando dados e não vai interromper isso.'
}

export function ConfirmacaoEncerramento() {
  const [fase, setFase] = useState<Fase>('fechado')
  const [operacao, setOperacao] = useState<OperacaoEmAndamentoIpc | null>(null)
  const idTitulo = useId()
  const idTexto = useId()
  const dialogo = useRef<HTMLElement>(null)
  const continuar = useRef<HTMLButtonElement>(null)
  const voltarFoco = useRef<HTMLElement | null>(null)
  const estado = useRef({ fase })
  estado.current = { fase }
  const aberto = fase !== 'fechado'

  // Pedido do processo principal (X, Alt+F4, fechar pela barra de tarefas).
  useEffect(() => {
    const api = window.aureon?.app?.encerramento
    if (typeof api?.aoPedir !== 'function') return undefined
    return api.aoPedir((op) => {
      api.recebido()
      const atual = estado.current.fase
      if (atual === 'encerrando') return
      setOperacao(importacaoEmAndamento() ? 'importacao' : op)
      if (atual === 'pergunta' || atual === 'esperando') {
        continuar.current?.focus() // já está aberto: nenhum segundo diálogo
        return
      }
      if (atual === 'fechado') voltarFoco.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      setFase('pergunta')
    })
  }, [])

  const responder = async (acao: 'encerrar' | 'consultar' | 'cancelar') => {
    const api = window.aureon?.app?.encerramento
    try {
      return api ? await api.responder(acao) : null
    } catch {
      return null
    }
  }

  const cancelar = () => {
    if (estado.current.fase !== 'pergunta' && estado.current.fase !== 'esperando') return
    estado.current = { fase: 'saindo' } // a consulta em curso não pode mais encerrar
    setFase('saindo')
    void responder('cancelar')
  }
  const encerrar = async () => {
    if (estado.current.fase !== 'pergunta') return
    if (operacao !== null || importacaoEmAndamento()) {
      setFase('esperando')
      continuar.current?.focus()
      return
    }
    const r = await responder('encerrar')
    if (estado.current.fase !== 'pergunta') return
    if (r?.encerrando) setFase('encerrando')
    else if (r) {
      setOperacao(r.operacao) // começou uma operação entre a pergunta e a resposta
      continuar.current?.focus()
    }
  }

  // Só com o diálogo aberto e uma operação em andamento: acompanha (e, se pedido, encerra quando ela terminar).
  const acompanhar = fase === 'esperando' || (fase === 'pergunta' && operacao !== null)
  useEffect(() => {
    if (!acompanhar) return undefined
    let vivo = true
    let consultando = false
    const t = setInterval(() => {
      if (consultando) return
      if (importacaoEmAndamento()) {
        setOperacao('importacao') // a fila da sessão entre um arquivo e outro também conta
        return
      }
      consultando = true
      void responder(estado.current.fase === 'esperando' ? 'encerrar' : 'consultar').then((r) => {
        consultando = false
        if (!vivo || !r) return
        if (r.encerrando) setFase('encerrando')
        else setOperacao(r.operacao)
      })
    }, CONSULTA_MS)
    return () => {
      vivo = false
      clearInterval(t)
    }
  }, [acompanhar])

  useEffect(() => {
    if (fase === 'pergunta') continuar.current?.focus()
    if (fase !== 'saindo') return undefined
    const t = setTimeout(() => {
      setFase('fechado')
      const alvo = voltarFoco.current
      voltarFoco.current = null
      if (alvo?.isConnected) alvo.focus({ preventScroll: true })
    }, SAIDA_MS)
    return () => clearTimeout(t)
  }, [fase])

  // Um ouvinte só, em captura e registrado antes dos demais (a Raiz monta antes do App): com o diálogo aberto, nenhuma tecla chega ao que está por baixo.
  const acoes = useRef({ cancelar })
  acoes.current = { cancelar }
  useEffect(() => {
    const aoTeclar = (e: KeyboardEvent) => {
      if (estado.current.fase === 'fechado') return
      if (e.key === 'F4' && e.altKey) return // pedir de novo é permitido; não abre outro diálogo
      e.stopImmediatePropagation()
      const dentro = dialogo.current?.contains(document.activeElement) ?? false
      if (e.key === 'Escape') {
        e.preventDefault()
        if (!e.repeat) acoes.current.cancelar()
      } else if (e.key === 'Tab') {
        e.preventDefault()
        const botoes = [...(dialogo.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
        const i = botoes.indexOf(document.activeElement as HTMLButtonElement)
        botoes[(i + (e.shiftKey ? -1 : 1) + botoes.length) % botoes.length]?.focus()
      } else if (!dentro || e.repeat) {
        e.preventDefault()
        if (!dentro) continuar.current?.focus()
      }
    }
    window.addEventListener('keydown', aoTeclar, true)
    return () => window.removeEventListener('keydown', aoTeclar, true)
  }, [])

  if (!aberto) return null
  const ocupado = operacao !== null
  return (
    <div className="encerrar-veu" data-testid="confirmacao-encerramento" data-fase={fase}>
      <section ref={dialogo} className={fase === 'saindo' ? 'aviso aviso--modal aviso--saindo' : 'aviso aviso--modal'} role="alertdialog" aria-modal="true" aria-labelledby={idTitulo} aria-describedby={idTexto}>
        <span className="aviso__icone aviso__icone--verde" aria-hidden="true">{ICONE_ENCERRAR}</span>
        <h2 className="aviso__titulo" id={idTitulo}>Encerrar o Aureon?</h2>
        <div className="aviso__texto" id={idTexto}>
          <p>{fase === 'encerrando' ? 'Encerrando…' : ocupado ? OPERACAO[operacao] : 'Deseja realmente fechar o aplicativo?'}</p>
        </div>
        {fase !== 'encerrando' && (ocupado || fase === 'esperando') && (
          <div className="aviso__andamento" role="status" data-testid="encerrar-andamento">
            {operacao === 'importacao' && <FaltamDocumentos />}
            {fase === 'esperando' ? 'O Aureon vai encerrar assim que ela terminar. Para desistir, escolha Continuar usando.' : 'Você pode continuar usando ou pedir para encerrar quando ela terminar.'}
          </div>
        )}
        <div className="aviso__acoes">
          <button ref={continuar} type="button" className="botao-secundario" data-testid="encerrar-continuar" disabled={fase === 'encerrando' || fase === 'saindo'} onClick={cancelar}>Continuar usando</button>
          {fase !== 'esperando' && (
            <button type="button" className={ocupado ? 'botao-secundario' : 'botao-secundario botao-perigo'} data-testid="encerrar-confirmar" disabled={fase === 'encerrando' || fase === 'saindo'} onClick={() => void encerrar()}>
              {ocupado ? 'Encerrar quando terminar' : 'Encerrar'}
            </button>
          )}
        </div>
      </section>
    </div>
  )
}

function FaltamDocumentos() {
  const faltam = useImportacaoDaSessao().filter((d) => d.estado === 'aguardando' || d.estado === 'identificando').length
  return faltam > 0 ? <b>{faltam === 1 ? 'Falta 1 documento. ' : `Faltam ${faltam} documentos. `}</b> : null
}
