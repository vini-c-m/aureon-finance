import { lazy, StrictMode, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { App } from '../App'
import { ConfirmacaoEncerramento } from '../avisos/ConfirmacaoEncerramento'
import { BarraTitulo } from './BarraTitulo'

// A recepção (fundo de fumaça, vidro fosco, textos animados) é um chunk à parte: só é baixada/avaliada quando a recepção realmente aparece.
const TelaAbertura = lazy(() => import('./TelaAbertura').then((m) => ({ default: m.TelaAbertura })))

/**
 * Raiz do renderer (Fatias 1.5I/1.5J): decide, UMA vez por montagem, se a boas-vindas aparece. A decisão vem do processo principal
 * (`app.consumirAbertura()`: `true` só na primeira consulta de cada execução do aplicativo — nada em localStorage/banco/configuração); recarregar a
 * janela, navegar ou minimizar NÃO a repetem. Sem resposta em 1,5 s (ou erro) segue direto para o app: a consulta nunca bloqueia o uso.
 *
 *  consultando → abertura ──ENTRAR──▶ preparando ──pronto──▶ saindo ──▶ concluida        consultando → concluida (sem abertura)
 *                                         └─falha─▶ erro ──(tentar novamente | entrar mesmo assim)
 *
 * PIN de privacidade: se o processo principal diz que o aplicativo está BLOQUEADO (PIN ativo e ainda não desbloqueado nesta execução), a recepção aparece
 * mesmo quando já foi exibida (recarga antes de desbloquear não é um atalho) e o app só é montado depois da validação do PIN no processo principal. Se o
 * estado do PIN não puder ser lido, a decisão é FECHADA (exige o PIN) — nunca aberta. Sem PIN configurado nada muda.
 *
 * A recepção PERMANECE até o card/PIN: nenhum temporizador a encerra (movimento reduzido também não). ENTRAR registra a intenção; o app só
 * é montado (por baixo do véu que esmaece) quando o ambiente está preparado — uma única Home, sem reiniciar nada.
 */
export type Fase = 'consultando' | 'abertura' | 'preparando' | 'erro' | 'saindo' | 'concluida'

/** Uma única consulta por carga da página (o StrictMode de desenvolvimento executa efeitos duas vezes; a 2ª consulta ao processo principal responderia `false`). */
export interface DecisaoAbertura { exibir: boolean; exigePin: boolean }
let consulta: Promise<DecisaoAbertura> | null = null
const consultarAbertura = (): Promise<DecisaoAbertura> =>
  (consulta ??= Promise.all([
    Promise.resolve().then(() => window.aureon?.app?.consumirAbertura?.() ?? false).then((v) => v === true, () => false),
    // sem a API de privacidade (testes antigos) = sem PIN; com a API e falha na leitura = bloqueado (decisão fechada)
    Promise.resolve().then(() => window.aureon?.privacidade?.estado?.()).then((e) => (e === undefined ? false : e.bloqueado === true), () => true)
  ]).then(([exibir, bloqueado]) => ({ exibir: exibir || bloqueado, exigePin: bloqueado })))

const LIMITE_PREPARO_MS = 8000

/**
 * Inicializações realmente necessárias para entrar: o processo principal responde (a leitura de saúde do banco — somente leitura), as fontes carregaram e
 * o navegador pintou. Falha ou ausência de resposta em 8 s → erro compreensível (o usuário pode tentar de novo ou entrar mesmo assim). Sem API (testes) = pronto.
 */
export async function prepararAmbiente(): Promise<void> {
  const saude = window.aureon?.db?.health
  const limite = new Promise<never>((_, rejeitar) => window.setTimeout(() => rejeitar(new Error('tempo-esgotado')), LIMITE_PREPARO_MS))
  const pintura = new Promise<void>((res) => requestAnimationFrame(() => requestAnimationFrame(() => res())))
  await Promise.race([Promise.all([saude ? saude() : Promise.resolve(), document.fonts?.ready ?? Promise.resolve(), pintura]), limite])
}

export function Raiz() {
  const [fase, setFase] = useState<Fase>('consultando')
  const [exigePin, setExigePin] = useState(false)
  const entrando = useRef(false) // impede cliques repetidos de produzirem ações duplicadas

  useEffect(() => {
    let vivo = true
    const seguir = (exibir: boolean) => { if (vivo) setFase((f) => (f === 'consultando' ? (exibir ? 'abertura' : 'concluida') : f)) }
    // O limite de 1,5 s só vale sem a API de privacidade: com ela, nunca se segue sem saber se há PIN (o processo principal responde na hora).
    const limite = window.aureon?.privacidade ? null : window.setTimeout(() => seguir(false), 1500)
    void consultarAbertura().then((d) => {
      if (limite !== null) window.clearTimeout(limite)
      if (!vivo) return
      setExigePin(d.exigePin)
      seguir(d.exibir)
    })
    return () => { vivo = false; if (limite !== null) window.clearTimeout(limite) }
  }, [])

  const preparar = useCallback(() => {
    setFase('preparando')
    prepararAmbiente().then(
      () => setFase((f) => (f === 'preparando' ? 'saindo' : f)),
      () => setFase((f) => (f === 'preparando' ? 'erro' : f))
    )
  }, [])

  const entrar = () => {
    if (entrando.current) return
    entrando.current = true
    preparar()
  }
  const validarPin = (pin: string) => window.aureon.privacidade.desbloquear(pin)
  const recuperarPin = (codigo: string, novoPin: string) => window.aureon.privacidade.recuperarPin(codigo, novoPin)
  const tentarNovamente = () => preparar()
  const entrarMesmoAssim = () => setFase((f) => (f === 'erro' ? 'saindo' : f))


  return (
    <StrictMode>
      <BarraTitulo />
      <ConfirmacaoEncerramento />
      {(fase === 'saindo' || fase === 'concluida') && <App navegacaoRapidaHabilitada={fase === 'concluida'} />}
      {(fase === 'abertura' || fase === 'preparando' || fase === 'erro' || fase === 'saindo') && (
        <Suspense fallback={null}>
          <TelaAbertura
            estado={fase === 'abertura' ? 'espera' : fase}
            exigePin={exigePin}
            aoValidarPin={validarPin}
            aoRecuperarPin={recuperarPin}
            aoEntrar={entrar}
            aoTentarNovamente={tentarNovamente}
            aoEntrarMesmoAssim={entrarMesmoAssim}
            aoConcluir={() => setFase('concluida')}
          />
        </Suspense>
      )}
    </StrictMode>
  )
}
