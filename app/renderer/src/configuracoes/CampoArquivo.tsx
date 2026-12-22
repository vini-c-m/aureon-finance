import { useState } from 'react'

/**
 * Escolha de arquivo sem o texto nativo truncado ("Nenhum ar…o escolhido"): o `<input type="file">` REAL continua no DOM
 * (acessível por teclado e leitor de tela, com o mesmo `data-testid`), só visualmente oculto; o que se vê é um botão estilizado
 * (o próprio `<label>`) e o nome do arquivo escolhido, que quebra linha em vez de ser cortado.
 */
export function CampoArquivo({
  rotulo,
  accept,
  disabled,
  testId,
  onEscolher
}: {
  rotulo: string
  accept: string
  disabled?: boolean
  testId: string
  onEscolher: (arquivo: File | undefined) => void
}) {
  const [nome, setNome] = useState<string | null>(null)
  return (
    <div className="campo-arquivo">
      <label className={`campo-arquivo__botao botao-secundario${disabled ? ' campo-arquivo__botao--off' : ''}`}>
        {rotulo}
        <input
          type="file"
          className="campo-arquivo__input"
          accept={accept}
          disabled={disabled}
          data-testid={testId}
          onChange={(e) => {
            const arquivo = e.target.files?.[0]
            e.target.value = '' // permite escolher o MESMO arquivo de novo
            setNome(arquivo?.name ?? null)
            onEscolher(arquivo)
          }}
        />
      </label>
      <span className="campo-arquivo__nome" data-testid={`${testId}-nome`}>
        {nome ?? 'Nenhum arquivo escolhido'}
      </span>
    </div>
  )
}
