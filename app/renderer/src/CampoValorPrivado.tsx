import { useValoresOcultos } from './privacidade'

/**
 * Campo de VALOR MONETÁRIO de um formulário de edição, sujeito a "Ocultar valores" (mesma política da revisão OCR): com valores
 * ocultos o valor real NÃO existe em nenhuma superfície visível/acessível — nem em `value`, placeholder, title ou aria-* — e o campo
 * deixa de ser um input (nunca um input "mascarado" guardando o valor). Para editar o usuário escolhe "Mostrar valores". O estado do
 * formulário vive no componente pai, que continua montado: ocultar ↔ mostrar não salva, descarta nem altera o dado.
 */
export function CampoValorPrivado({
  rotulo,
  testId,
  valor,
  onChange,
  placeholder,
  className = 'bem-manual__campo'
}: {
  rotulo: string
  testId: string
  valor: string
  onChange: (v: string) => void
  placeholder?: string
  /** Classe de layout do campo (cada formulário tem a sua). */
  className?: string
}) {
  const { ocultarValores, alternar } = useValoresOcultos()
  if (ocultarValores) {
    return (
      <div className={`${className} valor-privado--oculto`} data-testid={`${testId}-oculto`}>
        <span>{rotulo}</span>
        <span>Oculto</span>
        <button type="button" className="botao-secundario" data-testid={`${testId}-mostrar`} onClick={alternar}>
          Mostrar valores
        </button>
      </div>
    )
  }
  return (
    <label className={className}>
      <span>{rotulo}</span>
      <input data-testid={testId} type="text" placeholder={placeholder} value={valor} onChange={(e) => onChange(e.target.value)} />
    </label>
  )
}
