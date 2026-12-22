import type { ServicoPin } from '../secrets/pin-privacidade.js'
import { pinTemFormatoValido } from '../secrets/pin-privacidade.js'

/**
 * Controle de acesso do PIN de privacidade NO PROCESSO PRINCIPAL. O renderer nunca decide: ele só pergunta o estado e envia o PIN digitado; quem valida,
 * conta tentativas e libera é este módulo. O desbloqueio vive só na memória do processo (reiniciar o aplicativo bloqueia de novo; recarregar a janela não
 * pede o PIN outra vez enquanto o aplicativo segue aberto e desbloqueado).
 *
 * Com PIN ativo e aplicativo bloqueado, TODA chamada IPC protegida (`proteger`) é recusada com 'app-bloqueado' — inclusive se o renderer for adulterado
 * ou uma chamada for feita antes da tela do PIN. Apenas os canais de privacidade (estado/desbloquear) e a consulta da abertura ficam fora da proteção.
 * Nada aqui registra, devolve ou guarda o PIN.
 */
export interface EstadoPrivacidade {
  /** Há PIN configurado neste perfil. */
  pinAtivo: boolean
  /** O aplicativo está bloqueado AGORA (PIN ativo e ainda não desbloqueado nesta execução). */
  bloqueado: boolean
  /** Espera restante (ms) imposta por tentativas incorretas. */
  esperaMs: number
  /** O arquivo do PIN existe mas não pôde ser lido: continua bloqueado. */
  indisponivel: boolean
}

export type RespostaPrivacidade =
  | { ok: true; /** Só em criar/recuperar: o código de recuperação NOVO, exibido uma única vez. */ codigoRecuperacao?: string }
  | { ok: false; motivo: 'incorreto' | 'bloqueado' | 'indisponivel' | 'formato' | 'ja-configurado' | 'nao-configurado' | 'app-bloqueado' | 'entrada-invalida'; esperaMs: number }

export const MOTIVO_APP_BLOQUEADO = 'app-bloqueado'

export interface ControleAcesso {
  bloqueado(): boolean
  estado(): EstadoPrivacidade
  desbloquear(pin: unknown): Promise<RespostaPrivacidade>
  criar(pin: unknown): Promise<RespostaPrivacidade>
  alterar(atual: unknown, novo: unknown): Promise<RespostaPrivacidade>
  /** Configurações: gera um código de recuperação novo (exige o PIN atual e o app desbloqueado); o anterior deixa de valer na hora. */
  novoCodigo(atual: unknown): Promise<RespostaPrivacidade>
  /** "Esqueci meu PIN": o código de recuperação certo define um PIN novo (e libera o app: quem sabe o código é o dono). Funciona com o app bloqueado. */
  recuperar(codigo: unknown, novoPin: unknown): Promise<RespostaPrivacidade>
  desativar(atual: unknown): Promise<RespostaPrivacidade>
  /** Envolve um handler IPC: recusa antes do desbloqueio. */
  proteger<A extends unknown[], R>(listener: (...args: A) => R): (...args: A) => R
}

const entradaInvalida: RespostaPrivacidade = { ok: false, motivo: 'entrada-invalida', esperaMs: 0 }

export function criarControleAcesso(servico: ServicoPin): ControleAcesso {
  let desbloqueado = false
  // O estado "há PIN" é lido uma vez e mantido em memória (as chamadas IPC são numerosas); só as operações deste módulo o alteram.
  let pinAtivo = servico.estado().configurado

  const bloqueado = () => pinAtivo && !desbloqueado
  const ehString = (x: unknown): x is string => typeof x === 'string'

  return {
    bloqueado,
    estado() {
      const e = servico.estado()
      pinAtivo = e.configurado
      return { pinAtivo, bloqueado: bloqueado(), esperaMs: e.esperaMs, indisponivel: e.ilegivel }
    },
    async desbloquear(pin) {
      if (!ehString(pin)) return entradaInvalida
      const r = await servico.verificar(pin)
      if (r.ok) desbloqueado = true
      return r
    },
    async criar(pin) {
      if (!ehString(pin)) return entradaInvalida
      if (!pinTemFormatoValido(pin)) return { ok: false, motivo: 'formato', esperaMs: 0 }
      if (bloqueado()) return { ok: false, motivo: 'app-bloqueado', esperaMs: 0 }
      const r = await servico.criar(pin)
      if (r.ok) {
        pinAtivo = true
        desbloqueado = true // quem acabou de criar o PIN já está dentro
      }
      return r
    },
    async recuperar(codigo, novoPin) {
      if (!ehString(codigo) || !ehString(novoPin)) return entradaInvalida
      if (!pinTemFormatoValido(novoPin)) return { ok: false, motivo: 'formato', esperaMs: 0 }
      const r = await servico.recuperar(codigo, novoPin)
      if (r.ok) {
        pinAtivo = true
        desbloqueado = true
      }
      return r
    },
    async alterar(atual, novo) {
      if (!ehString(atual) || !ehString(novo)) return entradaInvalida
      if (bloqueado()) return { ok: false, motivo: 'app-bloqueado', esperaMs: 0 }
      return servico.alterar(atual, novo)
    },
    async novoCodigo(atual) {
      if (!ehString(atual)) return entradaInvalida
      if (bloqueado()) return { ok: false, motivo: 'app-bloqueado', esperaMs: 0 }
      return servico.novoCodigo(atual)
    },
    async desativar(atual) {
      if (!ehString(atual)) return entradaInvalida
      if (bloqueado()) return { ok: false, motivo: 'app-bloqueado', esperaMs: 0 }
      const r = await servico.desativar(atual)
      if (r.ok) pinAtivo = false
      return r
    },
    proteger(listener) {
      return (...args) => {
        if (bloqueado()) throw new Error(MOTIVO_APP_BLOQUEADO)
        return listener(...args)
      }
    }
  }
}
