import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { EstadoPrivacidadeIpc, RespostaPrivacidadeIpc } from '../../../application/ipc-contract'

import { avisarPinMudou } from './pin-estado'

type Modo = 'inicio' | 'ativar' | 'alterar' | 'desativar' | 'novo-codigo' | 'codigo'

/**
 * Configurações — PIN de acesso (barreira de PRIVACIDADE local, não autenticação bancária). Criar, alterar e desativar; alterar e desativar exigem o PIN
 * atual. Ao ativar, o CÓDIGO DE RECUPERAÇÃO (para "Esqueci meu PIN") é exibido UMA ÚNICA vez e só sai da tela depois de a pessoa confirmar que o guardou;
 * ele existe em claro apenas nesse estado do componente (nunca em storage, log ou atributo) e é apagado ao concluir. Os campos são write-only: o PIN digitado só vai ao processo principal (que guarda apenas o verificador) e é apagado do estado logo depois.
 * Nenhum PIN aparece em texto, mensagem, título ou atributo.
 */
const somenteDigitos = (v: string) => v.replace(/\D/g, '').slice(0, 8)
const PIN_VALIDO = /^\d{6,8}$/

function mensagemDe(r: Exclude<RespostaPrivacidadeIpc, { ok: true }>): string {
  const seg = Math.ceil(r.esperaMs / 1000)
  switch (r.motivo) {
    case 'incorreto': return r.esperaMs > 0 ? `PIN atual incorreto. Aguarde ${seg} s para tentar de novo.` : 'PIN atual incorreto.'
    case 'bloqueado': return `Muitas tentativas. Aguarde ${seg} s para tentar de novo.`
    case 'formato': return 'O PIN deve ter de 6 a 8 dígitos, só números.'
    case 'ja-configurado': return 'Já existe um PIN. Use "Alterar PIN".'
    case 'nao-configurado': return 'Não há PIN ativo.'
    case 'indisponivel': return 'Não foi possível acessar o PIN neste perfil do Windows.'
    default: return 'Não foi possível concluir agora.'
  }
}

export function PinPrivacidade() {
  const [estado, setEstado] = useState<EstadoPrivacidadeIpc | null>(null)
  const [falhaLeitura, setFalhaLeitura] = useState(false)
  const [modo, setModo] = useState<Modo>('inicio')
  const [atual, setAtual] = useState('')
  const [novo, setNovo] = useState('')
  const [confirmar, setConfirmar] = useState('')
  const [erro, setErro] = useState<string | null>(null)
  const [sucesso, setSucesso] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const [codigoExibido, setCodigoExibido] = useState<string | null>(null)
  const [guardei, setGuardei] = useState(false)
  const [origemCodigo, setOrigemCodigo] = useState<'ativar' | 'novo'>('ativar')
  const primeiroCampo = useRef<HTMLInputElement>(null)

  const carregar = () =>
    window.aureon.privacidade.estado().then(
      (e) => { setEstado(e); setFalhaLeitura(false); avisarPinMudou() },
      () => setFalhaLeitura(true)
    )
  useEffect(() => { void carregar() }, [])
  useEffect(() => { if (modo !== 'inicio') primeiroCampo.current?.focus() }, [modo])

  const limpar = () => { setAtual(''); setNovo(''); setConfirmar(''); setErro(null) }
  const abrir = (m: Modo) => { limpar(); setSucesso(null); setModo(m) }
  const cancelar = () => { limpar(); setModo('inicio') }

  async function enviar(e: FormEvent) {
    e.preventDefault()
    if (ocupado) return
    setErro(null)
    if ((modo === 'ativar' || modo === 'alterar') && !PIN_VALIDO.test(novo)) { setErro('O PIN deve ter de 6 a 8 dígitos, só números.'); return }
    if ((modo === 'ativar' || modo === 'alterar') && novo !== confirmar) { setErro('A confirmação não confere com o novo PIN.'); return }
    if ((modo === 'alterar' || modo === 'desativar' || modo === 'novo-codigo') && !PIN_VALIDO.test(atual)) { setErro('Informe o PIN atual (6 a 8 dígitos).'); return }
    setOcupado(true)
    let r: RespostaPrivacidadeIpc
    try {
      r = modo === 'ativar' ? await window.aureon.privacidade.criarPin(novo)
        : modo === 'alterar' ? await window.aureon.privacidade.alterarPin(atual, novo)
        : modo === 'novo-codigo' ? await window.aureon.privacidade.novoCodigoRecuperacao(atual)
        : await window.aureon.privacidade.desativarPin(atual)
    } catch {
      r = { ok: false, motivo: 'indisponivel', esperaMs: 0 }
    }
    setOcupado(false)
    limpar() // nenhum PIN permanece no estado depois de enviado
    if (!r.ok) { setErro(mensagemDe(r)); return }
    if ((modo === 'ativar' || modo === 'novo-codigo') && r.codigoRecuperacao) {
      setOrigemCodigo(modo === 'ativar' ? 'ativar' : 'novo')
      setCodigoExibido(r.codigoRecuperacao)
      setGuardei(false)
      setModo('codigo')
      await carregar()
      return
    }
    setSucesso(modo === 'alterar' ? 'PIN alterado. O código de recuperação continua o mesmo.' : 'PIN desativado. O Aureon abre sem pedir PIN.')
    setModo('inicio')
    await carregar()
  }

  const concluirCodigo = () => {
    if (!guardei) return
    setCodigoExibido(null) // o código não existe mais em claro em lugar nenhum
    setGuardei(false)
    setModo('inicio')
    setSucesso(origemCodigo === 'novo'
      ? 'Novo código de recuperação gerado. O código anterior deixou de valer.'
      : 'PIN ativado. Ele será pedido na próxima vez que você abrir o Aureon; se esquecê-lo, use "Esqueci meu PIN" com o código guardado.')
  }

  const campo = (id: string, rotulo: string, valor: string, set: (v: string) => void, ref?: React.Ref<HTMLInputElement>) => (
    <label className="pin-config__campo" htmlFor={id}>
      <span>{rotulo}</span>
      <input id={id} ref={ref} data-testid={id} type="password" inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={8} value={valor} disabled={ocupado} onChange={(e) => set(somenteDigitos(e.target.value))} />
    </label>
  )

  return (
    <section className="config-secao" data-testid="configuracoes-pin" data-navegacao-rapida-bloqueada={modo !== 'inicio' || ocupado || codigoExibido !== null}>
      <h2 className="configuracoes__titulo">PIN de acesso</h2>
      <p className="configuracoes__nota">
        Um PIN de 6 a 8 números pedido ao abrir o Aureon, para que outras pessoas que usem este computador não vejam seus dados por engano. É uma barreira de
        privacidade local, não uma autenticação bancária. O Aureon guarda apenas uma verificação protegida pelo Windows — nunca o PIN em si — e depois de várias
        tentativas erradas passa a exigir espera. Ao ativar, você recebe um código de recuperação (mostrado uma única vez) para o caso de esquecer o PIN.
      </p>

      {sucesso && <p className="alerta alerta--ok" role="status" data-testid="pin-sucesso">{sucesso}</p>}
      {falhaLeitura && <p className="alerta alerta--erro" role="alert" data-testid="pin-indeterminado">Não foi possível ler o estado do PIN agora.</p>}

      {estado && modo === 'inicio' && (
        <div className="pin-config__estado">
          <p data-testid="pin-estado" className={`config-estado${estado.pinAtivo ? ' config-estado--cadastrada' : ''}`}>
            {estado.pinAtivo ? 'PIN ativo' : 'PIN desativado'}
          </p>
          <div className="pin-config__acoes">
            {!estado.pinAtivo ? (
              <button type="button" className="botao-secundario" data-testid="pin-ativar" onClick={() => abrir('ativar')}>Ativar PIN de acesso</button>
            ) : (
              <>
                <button type="button" className="botao-secundario" data-testid="pin-alterar" onClick={() => abrir('alterar')}>Alterar PIN</button>
                <button type="button" className="botao-secundario" data-testid="pin-novo-codigo" onClick={() => abrir('novo-codigo')}>Gerar novo código de recuperação</button>
                <button type="button" className="botao-secundario" data-testid="pin-desativar" onClick={() => abrir('desativar')}>Desativar PIN</button>
              </>
            )}
          </div>
        </div>
      )}

      {modo === 'codigo' && codigoExibido && (
        <div className="pin-config__codigo" data-testid="pin-codigo-painel" role="group" aria-label="Código de recuperação do PIN">
          <p className="alerta alerta--ok" role="status">{origemCodigo === 'novo' ? 'Novo código gerado. O código anterior já não vale.' : 'PIN ativado.'}</p>
          <p className="configuracoes__nota">
            Este é o seu <strong>código de recuperação</strong>. Ele é a única forma de definir um PIN novo se você esquecer o atual. Anote-o em papel e guarde em lugar
            seguro: ele aparece <strong>só esta vez</strong>, o Aureon não o guarda em texto e ninguém consegue mostrá-lo de novo.
          </p>
          <output className="pin-config__codigo-valor" data-testid="pin-codigo">{codigoExibido}</output>
          <label className="pin-config__confirma"><input type="checkbox" data-testid="pin-codigo-guardei" checked={guardei} onChange={(e) => setGuardei(e.target.checked)} /> Guardei o código em lugar seguro</label>
          <div className="pin-config__acoes">
            <button type="button" className="botao-secundario" data-testid="pin-codigo-concluir" disabled={!guardei} onClick={concluirCodigo}>Concluir</button>
          </div>
        </div>
      )}

      {estado && modo !== 'inicio' && modo !== 'codigo' && (
        <form className="pin-config__form" onSubmit={enviar} noValidate data-testid="pin-form" data-modo={modo}>
          {modo === 'novo-codigo' && <p className="configuracoes__nota">Gera um código novo e invalida o atual na hora. Confirme com o seu PIN.</p>}
          {(modo === 'alterar' || modo === 'desativar' || modo === 'novo-codigo') && campo('pin-atual', 'PIN atual', atual, setAtual, primeiroCampo)}
          {(modo === 'ativar' || modo === 'alterar') && campo('pin-novo', modo === 'alterar' ? 'Novo PIN (6 a 8 números)' : 'PIN (6 a 8 números)', novo, setNovo, modo === 'ativar' ? primeiroCampo : undefined)}
          {(modo === 'ativar' || modo === 'alterar') && campo('pin-confirmar', 'Repita o PIN', confirmar, setConfirmar)}
          {erro && <p className="alerta alerta--erro" role="alert" data-testid="pin-erro">{erro}</p>}
          <div className="pin-config__acoes">
            <button type="submit" className="botao-secundario" data-testid="pin-confirmar-acao" disabled={ocupado}>
              {modo === 'ativar' ? 'Ativar PIN' : modo === 'alterar' ? 'Salvar novo PIN' : modo === 'novo-codigo' ? 'Gerar novo código' : 'Desativar PIN'}
            </button>
            <button type="button" className="botao-secundario" data-testid="pin-cancelar" onClick={cancelar} disabled={ocupado}>Cancelar</button>
          </div>
        </form>
      )}
    </section>
  )
}
