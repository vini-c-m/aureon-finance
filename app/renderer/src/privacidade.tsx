import { useCallback, useSyncExternalStore } from 'react'

/**
 * Modo "Ocultar valores" (Dashboard V2, item 15) — preferência de EXIBIÇÃO
 * por dispositivo, nunca segurança criptográfica: só mascara texto já
 * renderizado, nunca impede acesso a dado nenhum. Persistida em
 * localStorage como um booleano puro de preferência (NUNCA guarda nenhum
 * valor financeiro real) para sobreviver à troca de tela — cada experiência
 * (Home/Despesas/Patrimônio) desmonta ao navegar em `App.tsx` — e a
 * reaberturas do app. Sincroniza entre instâncias do hook já montadas na
 * mesma sessão via evento de `window`, sem precisar de Context/prop
 * drilling.
 */
const CHAVE_ARMAZENAMENTO = 'aureon:ocultarValores'
const EVENTO_MUDANCA = 'aureon:ocultarValores:mudou'
const MASCARA = '••••••'

/** Só quando o storage recusa a escrita: a preferência continua valendo na sessão, em memória. */
let preferenciaEmMemoria: boolean | null = null

function lerPreferencia(): boolean {
  if (preferenciaEmMemoria !== null) return preferenciaEmMemoria
  try {
    return localStorage.getItem(CHAVE_ARMAZENAMENTO) === 'true'
  } catch {
    return false
  }
}

function escreverPreferencia(valor: boolean) {
  try {
    localStorage.setItem(CHAVE_ARMAZENAMENTO, valor ? 'true' : 'false')
  } catch {
    preferenciaEmMemoria = valor // preferência de exibição, nunca crítica — falha de storage nunca quebra a tela
  }
}

function assinar(aoMudar: () => void) {
  window.addEventListener(EVENTO_MUDANCA, aoMudar)
  return () => window.removeEventListener(EVENTO_MUDANCA, aoMudar)
}

export function useValoresOcultos() {
  // Store externo: o React relê a preferência logo depois de assinar o evento, então uma tela que montou no mesmo instante da troca nunca
  // fica mostrando valores com o modo "ocultar" ligado (antes, a troca entre a leitura inicial e a assinatura em useEffect se perdia).
  const ocultarValores = useSyncExternalStore(assinar, lerPreferencia, () => false)

  const alternar = useCallback(() => {
    const novo = !lerPreferencia()
    escreverPreferencia(novo)
    window.dispatchEvent(new CustomEvent(EVENTO_MUDANCA, { detail: novo }))
  }, [])

  /** Aplica a máscara só à APRESENTAÇÃO — nunca ao valor de origem, que continua real em memória. */
  const mascarar = useCallback((texto: string) => (ocultarValores ? MASCARA : texto), [ocultarValores])

  return { ocultarValores, mascarar, alternar }
}

/**
 * Controle ÚNICO da preferência: vive no cabeçalho global do shell (`App.tsx`), nunca dentro de uma tela.
 * Usa o mesmo hook e a mesma preferência — não há segundo estado; todas as telas reagem pelo mesmo evento.
 */
export function BotaoPrivacidade() {
  const { ocultarValores, alternar } = useValoresOcultos()
  return (
    <button
      type="button"
      className="botao-secundario botao-privacidade"
      data-testid="botao-ocultar-valores"
      aria-pressed={ocultarValores}
      onClick={alternar}
    >
      {ocultarValores ? 'Mostrar valores' : 'Ocultar valores'}
    </button>
  )
}
