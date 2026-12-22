import type { OperacaoEmAndamentoIpc, RespostaEncerramentoIpc } from '../application/ipc-contract.js'

/**
 * Confirmação de encerramento. Decide, no evento `close` da janela — ANTES de `before-quit`, que fecha o banco —, se a janela fecha ou se a pessoa é consultada.
 * Cancelar, portanto, nunca chega perto do banco: ele continua aberto e operacional.
 *
 * Passam direto, sem pergunta: encerramento interno (`app.quit()`: `before-quit` marca a saída), restauração e reinício (`app.exit()` não emite `close`) e fim de sessão do Windows
 * (`query-session-end`/`session-end`): o Aureon nunca atrasa o desligamento do computador.
 *
 * Com uma operação em andamento, "Encerrar" não fecha: a resposta diz qual é, e a tela espera ou desiste. Não existe encerramento forçado. Se a tela não responder (travada ou
 * ainda carregando), a mesma pergunta é feita por um diálogo nativo.
 */
export const RESPOSTA_DA_TELA_MS = 1_500
/** Se o Windows avisou que ia encerrar e não encerrou (outro programa impediu), a confirmação volta a valer. */
export const FIM_DE_SESSAO_MS = 60_000

export interface DependenciasEncerramento {
  operacao(): OperacaoEmAndamentoIpc | null
  /** Pede a confirmação à tela; `false` = não há tela viva para perguntar. */
  perguntarNaTela(operacao: OperacaoEmAndamentoIpc | null): boolean
  /** Pergunta nativa (reserva). `true` = encerrar. Com operação em andamento só informa e devolve `false`. */
  perguntarNativo(operacao: OperacaoEmAndamentoIpc | null): Promise<boolean>
  trazerParaFrente(): void
  fecharJanela(): void
  agendar(acao: () => void, ms: number): () => void
}

export interface ControleEncerramento {
  /** Evento `close` da janela. `true` = pode fechar agora; `false` = impeça (a pessoa será consultada). */
  aoPedirFechamento(): boolean
  /** A tela recebeu o pedido e está mostrando a confirmação. */
  telaRecebeu(): void
  responder(acao: unknown): RespostaEncerramentoIpc
  /** Encerramento interno ou reinício: nada mais pergunta. */
  sairSemPerguntar(): void
  /** O Windows está encerrando a sessão. `definitivo` = já não pode ser desfeito. */
  sessaoDoWindowsEncerrando(definitivo: boolean): void
}

export function criarControleEncerramento(deps: DependenciasEncerramento): ControleEncerramento {
  let liberado = false
  let sessaoEncerrando = false
  let cancelarFimDeSessao: (() => void) | null = null
  let cancelarEspera: (() => void) | null = null
  let nativoAberto = false

  const pararEspera = () => {
    cancelarEspera?.()
    cancelarEspera = null
  }

  /** Fecha de verdade, uma vez só e só sem operação em andamento (conferido no mesmo instante). */
  const encerrar = (): RespostaEncerramentoIpc => {
    const operacao = deps.operacao()
    if (operacao !== null) return { encerrando: false, operacao }
    if (!liberado) {
      liberado = true
      pararEspera()
      deps.fecharJanela()
    }
    return { encerrando: true }
  }

  const perguntarNativo = async () => {
    if (nativoAberto || liberado) return
    nativoAberto = true
    try {
      const operacao = deps.operacao()
      if ((await deps.perguntarNativo(operacao)) && operacao === null) encerrar()
    } catch {
      /* sem resposta = continua aberto */
    } finally {
      nativoAberto = false
    }
  }

  return {
    aoPedirFechamento() {
      if (liberado || sessaoEncerrando) return true
      deps.trazerParaFrente()
      if (nativoAberto) return false
      if (!deps.perguntarNaTela(deps.operacao())) {
        void perguntarNativo()
        return false
      }
      // Pedidos repetidos não criam outra pergunta: a tela já tem a dela, e a espera pela resposta é uma só.
      cancelarEspera ??= deps.agendar(() => {
        cancelarEspera = null
        void perguntarNativo()
      }, RESPOSTA_DA_TELA_MS)
      return false
    },
    telaRecebeu: pararEspera,
    responder(acao) {
      pararEspera()
      if (acao === 'encerrar') return encerrar()
      return { encerrando: false, operacao: deps.operacao() }
    },
    sairSemPerguntar() {
      liberado = true
      pararEspera()
    },
    sessaoDoWindowsEncerrando(definitivo) {
      sessaoEncerrando = true
      pararEspera()
      cancelarFimDeSessao?.()
      cancelarFimDeSessao = definitivo
        ? null
        : deps.agendar(() => {
            sessaoEncerrando = false
            cancelarFimDeSessao = null
          }, FIM_DE_SESSAO_MS)
    }
  }
}
