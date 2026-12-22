import { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent, ReactNode } from 'react'
import type { RespostaPrivacidadeIpc } from '../../../application/ipc-contract'
import logo128 from '../assets/aureon-logo-128.png'
import BlurText from '../animacoes/BlurText'
import AnimatedContent from './AnimatedContent'
import FadeContent from './FadeContent'
import FumacaEsmeralda from './FumacaEsmeralda'
import VidroFosco from './VidroFosco'
import { TiltCard } from './TiltCard'
import './abertura.css'

const CORES_FUMACA = ['#064E3B', '#087F5B', '#10B981', '#34D399']

/**
 * Tela de boas-vindas: painel de vidro fosco (VidroFosco) sobre o fundo de fumaça animada (FumacaEsmeralda), logo com entrada AnimatedContent, mensagem
 * com BlurText e revelação do texto secundário/estado com FadeContent (todos componentes próprios, em CSS/React). Offline: nada vem da rede.
 *
 * PIN de privacidade: o card INTEIRO é o ponto de entrada ("Clique no card"). Sem PIN configurado o clique entra direto. Com PIN, o card faz uma
 * transição animada para "DIGITE SEU PIN" (campo numérico mascarado + ENTRAR integrado ao card; Enter confirma); quem valida é o processo principal.
 * O card inclina com o ponteiro (TiltCard, efeito `evade`: o lado do cursor afunda) e a inclinação é DESLIGADA enquanto o PIN é digitado.
 * "Esqueci meu PIN": o código de recuperação (mostrado uma única vez ao ativar o PIN) define um PIN novo; o código usado é invalidado e um novo é exibido
 * aqui, uma única vez, antes de entrar. Quem valida é sempre o processo principal; nada disso toca nos dados financeiros.
 *
 * Ciclo de vida (controlado por `Raiz`): a tela PERMANECE até o usuário entrar (card ou PIN) — nenhum temporizador a encerra. ENTRAR → 'preparando'
 * (indicação clara enquanto as inicializações necessárias terminam; a intenção do usuário é preservada) → 'saindo' (a Home é montada por baixo e o véu
 * esmaece por CSS/estado) → 'concluida' (a tela é DESMONTADA: o desenho do fundo é encerrado). Falha ao preparar → estado de erro com
 * "Tentar novamente" e "Entrar mesmo assim". O FadeContent só REVELA conteúdo; a saída é um estado explícito aqui, não uma promessa do componente. Em falha do fundo: gradiente CSS leve nas mesmas cores.
 */
export const TEMPOS_ABERTURA = {
  logo: 350, // ms: entrada do logo (AnimatedContent)
  mensagem: 800, // ms: mensagem principal (BlurText)
  secundario: 1250, // ms: frase secundária e estado (FadeContent)
  fadeSaida: 450, // ms: esmaecimento do véu (só depois de entrar)
  trocaCartao: 240 // ms: o conteúdo do card esmaece antes de dar lugar ao PIN (a entrada do PIN dura 360 ms, em CSS)
} as const
export const TEXTO_PIN = 'DIGITE SEU PIN'
export const TEXTO_DICA = 'Clique no card'
export const TILT_LIMITE_GRAUS = 8
export const TILT_EFEITO = 'evade' as const // a borda do cursor afunda; `gravitate` (ergue) é a outra opção

export const TEXTO_PRINCIPAL = 'Bem-vindo ao Aureon Finance'
export const TEXTO_SECUNDARIO = 'Seu patrimônio, uma visão mais clara.'

const reduzido = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

/** Falha do fundo animado nunca bloqueia a abertura: some o canvas e fica o gradiente CSS. */
class LimiteFundo extends Component<{ children: ReactNode }, { falhou: boolean }> {
  state = { falhou: false }
  static getDerivedStateFromError() { return { falhou: true } }
  componentDidCatch() { /* sem log: nada sensível; o gradiente CSS é o fallback */ }
  render() { return this.state.falhou ? null : this.props.children }
}

function useApos(ms: number, ativo = true): boolean {
  const [pronto, setPronto] = useState(ms === 0)
  useEffect(() => {
    if (!ativo || ms === 0) { setPronto(true); return undefined }
    const t = window.setTimeout(() => setPronto(true), ms)
    return () => window.clearTimeout(t)
  }, [ms, ativo])
  return pronto
}

export type EstadoAbertura = 'espera' | 'preparando' | 'erro' | 'saindo'

type Etapa = 'cartao' | 'trocando' | 'pin' | 'recuperar' | 'codigo'

/** Mostra o código em grupos de 5 (XXXXX-XXXXX-…) enquanto a pessoa digita: só letras/números, em caixa alta, no máximo 20. */
const formatarCodigo = (v: string) => (v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20).match(/.{1,5}/g) ?? []).join('-')
const CODIGO_COMPLETO = /^[A-Z0-9]{20}$/

function mensagemDoPin(r: Exclude<RespostaPrivacidadeIpc, { ok: true }>): string {
  const seg = Math.ceil(r.esperaMs / 1000)
  if (r.motivo === 'bloqueado') return `Muitas tentativas. Aguarde ${seg} s.`
  if (r.motivo === 'incorreto') return r.esperaMs > 0 ? `PIN incorreto. Aguarde ${seg} s.` : 'PIN incorreto.'
  if (r.motivo === 'indisponivel') return 'Não foi possível verificar o PIN neste perfil do Windows.'
  return 'Não foi possível validar o PIN.'
}
function mensagemDoCodigo(r: Exclude<RespostaPrivacidadeIpc, { ok: true }>): string {
  const seg = Math.ceil(r.esperaMs / 1000)
  if (r.motivo === 'bloqueado') return `Muitas tentativas. Aguarde ${seg} s.`
  if (r.motivo === 'incorreto') return r.esperaMs > 0 ? `Código incorreto. Aguarde ${seg} s.` : 'Código incorreto.'
  if (r.motivo === 'formato') return 'O novo PIN deve ter de 6 a 8 dígitos, só números.'
  if (r.motivo === 'indisponivel') return 'Não foi possível verificar o código neste perfil do Windows.'
  return 'Não foi possível redefinir o PIN.'
}

export function TelaAbertura({ estado, exigePin = false, aoValidarPin, aoRecuperarPin, aoEntrar, aoTentarNovamente, aoEntrarMesmoAssim, aoConcluir }: {
  estado: EstadoAbertura
  /** Há PIN ativo: o card leva ao campo do PIN em vez de entrar direto. */
  exigePin?: boolean
  /** Validação no processo principal (o renderer nunca decide). */
  aoValidarPin?: (pin: string) => Promise<RespostaPrivacidadeIpc>
  /** "Esqueci meu PIN": código de recuperação + PIN novo (também validado no processo principal). */
  aoRecuperarPin?: (codigo: string, novoPin: string) => Promise<RespostaPrivacidadeIpc>
  aoEntrar: () => void
  aoTentarNovamente: () => void
  aoEntrarMesmoAssim: () => void
  aoConcluir: () => void
}) {
  const sem = useMemo(reduzido, [])
  const [fumacaAtiva, setFumacaAtiva] = useState(false)
  const mensagemPronta = useApos(sem ? 0 : TEMPOS_ABERTURA.mensagem)
  const raiz = useRef<HTMLDivElement>(null)
  const concluir = useRef(aoConcluir)
  concluir.current = aoConcluir
  const saindo = estado === 'saindo'

  const [etapa, setEtapa] = useState<Etapa>('cartao')
  const [pin, setPin] = useState('')
  const [validando, setValidando] = useState(false)
  const [erroPin, setErroPin] = useState<string | null>(null)
  const [esperaAte, setEsperaAte] = useState(0)
  const [agora, setAgora] = useState(() => Date.now())
  const campoPin = useRef<HTMLInputElement>(null)
  const campoCodigo = useRef<HTMLInputElement>(null)
  const [codigo, setCodigo] = useState('')
  const [novoPin, setNovoPin] = useState('')
  const [repetirPin, setRepetirPin] = useState('')
  const [codigoNovo, setCodigoNovo] = useState<string | null>(null)
  const [guardei, setGuardei] = useState(false)
  // anel de foco do card só depois que o TECLADO é usado (o foco inicial é programático e não deve alterar o visual de quem usa o mouse)
  const [teclado, setTeclado] = useState(false)
  const esperaSeg = Math.max(0, Math.ceil((esperaAte - agora) / 1000))

  // o card recebe o foco: Enter/Espaço o acionam de imediato (role=button); nada mais fecha a tela
  const focarCartao = useCallback(() => {
    const ativo = document.activeElement
    if (ativo && ativo !== document.body && !raiz.current?.contains(ativo)) return // nunca rouba o foco de fora da tela
    // o painel nasce invisível (FadeContent): quando é revelado, o foco vai ao card
    raiz.current?.querySelector<HTMLElement>('[data-testid="abertura-entrar"]')?.focus()
  }, [])
  useEffect(() => { focarCartao() }, [focarCartao])
  // etapa do PIN: o campo recebe o foco quando aparece
  useEffect(() => { if (etapa === 'pin') campoPin.current?.focus(); if (etapa === 'recuperar') campoCodigo.current?.focus() }, [etapa])
  // contagem regressiva da espera por tentativas incorretas
  useEffect(() => {
    if (esperaAte <= Date.now()) return undefined
    setAgora(Date.now())
    const i = window.setInterval(() => { const n = Date.now(); setAgora(n); if (n >= esperaAte) window.clearInterval(i) }, 500)
    return () => window.clearInterval(i)
  }, [esperaAte])
  useEffect(() => {
    if (estado === 'erro') raiz.current?.querySelector<HTMLElement>('[data-testid="abertura-tentar-novamente"]')?.focus()
  }, [estado])

  // saída (só depois de ENTRAR): esmaece por CSS e conclui no fim; o temporizador garante o fim mesmo sem `transitionend`
  const duracaoSaida = sem ? 0 : TEMPOS_ABERTURA.fadeSaida
  useEffect(() => {
    if (!saindo) return undefined
    const t = window.setTimeout(() => concluir.current(), duracaoSaida + 80)
    return () => window.clearTimeout(t)
  }, [saindo, duracaoSaida])

  const ocupado = estado !== 'espera'

  // clique/teclado no card: sem PIN entra direto; com PIN faz a transição para o campo do PIN
  const acionarCartao = useCallback(() => {
    if (ocupado || etapa !== 'cartao') return
    if (!exigePin) { aoEntrar(); return }
    if (sem) { setEtapa('pin'); return }
    setEtapa('trocando')
    window.setTimeout(() => setEtapa('pin'), TEMPOS_ABERTURA.trocaCartao)
  }, [ocupado, etapa, exigePin, sem, aoEntrar])
  const teclaCartao = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); acionarCartao() }
  }

  const abrirRecuperacao = () => { setPin(''); setErroPin(null); setEtapa('recuperar') }
  const voltarAoPin = () => { setCodigo(''); setNovoPin(''); setRepetirPin(''); setErroPin(null); setEtapa('pin') }
  const enviarRecuperacao = async (e: FormEvent) => {
    e.preventDefault()
    if (validando || ocupado || esperaSeg > 0 || !aoRecuperarPin) return
    const limpo = codigo.replace(/-/g, '')
    if (!CODIGO_COMPLETO.test(limpo)) { setErroPin('O código tem 20 letras e números.'); return }
    if (!/^\d{6,8}$/.test(novoPin)) { setErroPin('O novo PIN deve ter de 6 a 8 dígitos, só números.'); return }
    if (novoPin !== repetirPin) { setErroPin('A confirmação não confere com o novo PIN.'); return }
    setValidando(true)
    setErroPin(null)
    let resposta: RespostaPrivacidadeIpc
    try { resposta = await aoRecuperarPin(codigo, novoPin) } catch { resposta = { ok: false, motivo: 'indisponivel', esperaMs: 0 } }
    setValidando(false)
    setCodigo(''); setNovoPin(''); setRepetirPin('') // nada do que foi digitado fica no estado
    if (resposta.ok && resposta.codigoRecuperacao) { setCodigoNovo(resposta.codigoRecuperacao); setGuardei(false); setEtapa('codigo'); return }
    setErroPin(resposta.ok ? 'Não foi possível redefinir o PIN.' : mensagemDoCodigo(resposta))
    if (!resposta.ok && resposta.esperaMs > 0) setEsperaAte(Date.now() + resposta.esperaMs)
    window.setTimeout(() => campoCodigo.current?.focus(), 0)
  }
  const continuarComNovoCodigo = () => { if (!guardei) return; setCodigoNovo(null); aoEntrar() }

  const enviarPin = async (e: FormEvent) => {
    e.preventDefault()
    if (validando || ocupado || esperaSeg > 0 || !aoValidarPin) return
    if (!/^\d{6,8}$/.test(pin)) { setErroPin('O PIN tem de 6 a 8 dígitos.'); return }
    setValidando(true)
    setErroPin(null)
    let resposta: RespostaPrivacidadeIpc
    try { resposta = await aoValidarPin(pin) } catch { resposta = { ok: false, motivo: 'indisponivel', esperaMs: 0 } }
    setValidando(false)
    setPin('') // o PIN nunca fica no estado depois de enviado
    if (resposta.ok) { aoEntrar(); return }
    setErroPin(mensagemDoPin(resposta))
    if (resposta.esperaMs > 0) setEsperaAte(Date.now() + resposta.esperaMs)
    window.setTimeout(() => campoPin.current?.focus(), 0)
  }

  return (
    <div
      ref={raiz}
      className={`abertura${saindo ? ' abertura--saindo' : ''}${teclado ? ' abertura--teclado' : ''}`}
      onKeyDownCapture={() => setTeclado(true)}
      onPointerDownCapture={() => setTeclado(false)}
      style={{ transitionDuration: `${duracaoSaida}ms` }}
      role="dialog"
      aria-modal="true"
      aria-label="Boas-vindas ao Aureon Finance"
      data-testid="abertura"
      data-fase={estado === 'espera' ? 'abertura' : estado}
      data-fundo={fumacaAtiva ? 'fumaca' : 'css'}
    >
      <div className="abertura__fundo abertura__fundo--fumaca" aria-hidden="true">
        <LimiteFundo>
          {!sem && <FumacaEsmeralda className="abertura__fumaca" colors={CORES_FUMACA} paused={saindo} onReadyChange={setFumacaAtiva} />}
        </LimiteFundo>
      </div>

      {/* o painel nasce com visibility:hidden (FadeContent): o foco só pega quando ele é revelado */}
      <FadeContent trigger="mount" effect="focus" duration={0.6} className="abertura__painel-fade" onStart={focarCartao} onComplete={focarCartao}>
        <TiltCard
          effect={TILT_EFEITO}
          perspective={1200}
          tiltLimit={TILT_LIMITE_GRAUS}
          scale={1.015}
          borderRadius={30}
          disabled={sem || etapa !== 'cartao'}
          className={`abertura__card abertura__card--${etapa}`}
          data-testid={etapa === 'cartao' ? 'abertura-entrar' : 'abertura-card'}
          data-etapa={etapa}
          {...(etapa === 'cartao'
            ? { role: 'button', tabIndex: 0, 'aria-label': exigePin ? 'Aureon Finance: clique no card para digitar o PIN' : 'Aureon Finance: clique no card para entrar', 'aria-disabled': ocupado, 'aria-busy': estado === 'preparando', onClick: acionarCartao, onKeyDown: teclaCartao }
            : {})}
        >
        <VidroFosco width="min(520px, 88vw)" height={etapa === 'recuperar' ? 470 : etapa === 'codigo' ? 410 : 344} borderRadius={30} blur={14} brightness={14} opacity={0.9} backgroundOpacity={0.3} saturation={1.25} className="abertura__vidro">
          {etapa === 'recuperar' ? (
          <form className="abertura__conteudo abertura__conteudo--pin abertura__conteudo--recuperar" onSubmit={enviarRecuperacao} noValidate data-testid="abertura-recuperar">
            <h1 className="abertura__titulo abertura__titulo--pin" data-testid="abertura-recuperar-titulo">RECUPERAR PIN</h1>
            <label className="abertura__campo-rotulo" htmlFor="abertura-codigo-campo">Código de recuperação</label>
            <input id="abertura-codigo-campo" ref={campoCodigo} className="abertura__codigo-campo" data-testid="abertura-codigo-campo" type="text" autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false} maxLength={23} placeholder="XXXXX-XXXXX-XXXXX-XXXXX" value={codigo} disabled={validando || estado !== 'espera'} aria-describedby="abertura-pin-erro" onChange={(e) => setCodigo(formatarCodigo(e.target.value))} />
            <label className="abertura__campo-rotulo" htmlFor="abertura-novo-pin">Novo PIN (6 a 8 números)</label>
            <input id="abertura-novo-pin" className="abertura__pin-campo abertura__pin-campo--menor" data-testid="abertura-novo-pin" type="password" inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={8} value={novoPin} disabled={validando || estado !== 'espera'} onChange={(e) => setNovoPin(e.target.value.replace(/\D/g, '').slice(0, 8))} />
            <label className="abertura__campo-rotulo" htmlFor="abertura-novo-pin2">Repita o novo PIN</label>
            <input id="abertura-novo-pin2" className="abertura__pin-campo abertura__pin-campo--menor" data-testid="abertura-novo-pin2" type="password" inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={8} value={repetirPin} disabled={validando || estado !== 'espera'} aria-describedby="abertura-pin-erro" onChange={(e) => setRepetirPin(e.target.value.replace(/\D/g, '').slice(0, 8))} />
            <p id="abertura-pin-erro" className="abertura__pin-erro" role="alert" data-testid="abertura-pin-erro">{erroPin !== null ? (esperaSeg > 0 && /Aguarde/.test(erroPin) ? erroPin.replace(/\d+ s/, `${esperaSeg} s`) : erroPin) : ''}</p>
            <div className="abertura__acoes-linha">
              <button type="submit" className="botao-secundario abertura__pin-entrar" data-testid="abertura-recuperar-enviar" disabled={validando || estado !== 'espera' || esperaSeg > 0}>{validando ? 'VERIFICANDO…' : 'REDEFINIR PIN'}</button>
              <button type="button" className="abertura__esqueci" data-testid="abertura-recuperar-voltar" onClick={voltarAoPin} disabled={validando || estado !== 'espera'}>Voltar</button>
            </div>
          </form>
          ) : etapa === 'codigo' ? (
          <div className="abertura__conteudo abertura__conteudo--pin abertura__conteudo--codigo" data-testid="abertura-codigo-novo-painel">
            <h1 className="abertura__titulo abertura__titulo--pin" data-testid="abertura-codigo-titulo">NOVO CÓDIGO DE RECUPERAÇÃO</h1>
            <output className="abertura__codigo-exibido" data-testid="abertura-codigo-novo" aria-live="polite">{codigoNovo}</output>
            <p className="abertura__codigo-nota">PIN redefinido. Anote este código e guarde-o em lugar seguro: ele aparece <strong>só esta vez</strong> e o código anterior deixou de valer.</p>
            <label className="abertura__codigo-confirma"><input type="checkbox" data-testid="abertura-codigo-guardei" checked={guardei} onChange={(e) => setGuardei(e.target.checked)} disabled={estado !== 'espera'} /> Guardei o código em lugar seguro</label>
            <button type="button" className="botao-secundario abertura__pin-entrar" data-testid="abertura-codigo-continuar" disabled={!guardei || estado !== 'espera'} onClick={continuarComNovoCodigo}>{estado === 'preparando' ? 'PREPARANDO…' : 'CONTINUAR'}</button>
          </div>
          ) : etapa === 'pin' ? (
          <form className="abertura__conteudo abertura__conteudo--pin" onSubmit={enviarPin} noValidate data-testid="abertura-pin">
            <img className="abertura__logo abertura__logo--pequeno" src={logo128} alt="Aureon Finance" width={64} height={64} draggable={false} />
            <h1 className="abertura__titulo abertura__titulo--pin" data-testid="abertura-pin-titulo"><label htmlFor="abertura-pin-campo">{TEXTO_PIN}</label></h1>
            <input
              id="abertura-pin-campo"
              ref={campoPin}
              className="abertura__pin-campo"
              data-testid="abertura-pin-campo"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              maxLength={8}
              value={pin}
              disabled={validando || estado !== 'espera'}
              aria-invalid={erroPin !== null}
              aria-describedby="abertura-pin-erro"
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
            />
            <p id="abertura-pin-erro" className="abertura__pin-erro" role="alert" data-testid="abertura-pin-erro">{erroPin !== null ? (esperaSeg > 0 && /Aguarde/.test(erroPin) ? erroPin.replace(/\d+ s/, `${esperaSeg} s`) : erroPin) : ''}</p>
            <button type="submit" className="botao-secundario abertura__pin-entrar" data-testid="abertura-pin-entrar" disabled={validando || estado !== 'espera' || esperaSeg > 0 || pin.length < 6} aria-disabled={validando || estado !== 'espera' || esperaSeg > 0 || pin.length < 6}>
              {estado === 'preparando' || validando ? 'PREPARANDO…' : 'ENTRAR'}
            </button>
            <button type="button" className="abertura__esqueci" data-testid="abertura-esqueci" onClick={abrirRecuperacao} disabled={validando || estado !== 'espera'}>Esqueci meu PIN</button>
          </form>
          ) : (
          <div className={`abertura__conteudo${etapa === 'trocando' ? ' abertura__conteudo--saindo' : ''}`}>
            <AnimatedContent trigger="mount" delay={sem ? 0 : TEMPOS_ABERTURA.logo / 1000} duration={0.7} distance={22} scale={0.92}>
              <img className="abertura__logo" src={logo128} alt="Aureon Finance" width={96} height={96} draggable={false} data-testid="abertura-logo" />
            </AnimatedContent>
            <h1 className="abertura__titulo" data-testid="abertura-titulo">
              {sem ? (
                TEXTO_PRINCIPAL
              ) : mensagemPronta ? (
                <BlurText text={TEXTO_PRINCIPAL} trigger="load" animateBy="words" delay={80} stepDuration={0.26} blur={9} distance={14} direction="top" className="abertura__titulo-texto" />
              ) : (
                <span style={{ visibility: 'hidden' }}>{TEXTO_PRINCIPAL}</span>
              )}
            </h1>
            <FadeContent trigger="mount" effect="fade" delay={sem ? 0 : TEMPOS_ABERTURA.secundario / 1000} duration={0.5}>
              <p className="abertura__secundario" data-testid="abertura-secundario">{TEXTO_SECUNDARIO}</p>
            </FadeContent>
          </div>
          )}
        </VidroFosco>
        </TiltCard>
      </FadeContent>

      {estado === 'espera' ? (
        // a frase de estado inicial só é REVELADA (FadeContent); estados de preparo/erro aparecem na hora (nunca escondidos por um fade em andamento)
        <FadeContent trigger="mount" effect="fade" delay={sem ? 0 : TEMPOS_ABERTURA.secundario / 1000} duration={0.5} className="abertura__estado-fade">
          <p className="abertura__estado" role="status" aria-live="polite" data-testid="abertura-estado">Pronto para começar</p>
          {etapa === 'cartao' && <p className="abertura__estado abertura__dica" data-testid="abertura-dica">{TEXTO_DICA}</p>}
        </FadeContent>
      ) : estado === 'erro' ? (
        <div className="abertura__estado-fade abertura__erro" role="alert" data-testid="abertura-erro">
          <p>Não foi possível preparar o ambiente agora. Seus dados não foram alterados.</p>
          <div className="abertura__erro-acoes">
            <button type="button" className="botao-secundario" data-testid="abertura-tentar-novamente" onClick={aoTentarNovamente}>Tentar novamente</button>
            <button type="button" className="botao-secundario" data-testid="abertura-entrar-mesmo-assim" onClick={aoEntrarMesmoAssim}>Entrar mesmo assim</button>
          </div>
        </div>
      ) : (
        <div className="abertura__estado-fade">
          <p className="abertura__estado" role="status" aria-live="polite" data-testid="abertura-estado">Preparando seu ambiente</p>
        </div>
      )}
    </div>
  )
}
