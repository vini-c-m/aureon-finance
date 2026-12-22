/**
 * Aviso global quando o banco está ocupado (outro programa usando o arquivo). Texto para leigo: o que aconteceu, que a tela pode estar
 * desatualizada, que a última ação pode não ter sido concluída e o próximo passo. Não afirma que nada foi gravado — só que repetir é seguro.
 */
export function AvisoBancoOcupado({ onAtualizar }: { onAtualizar: () => void }) {
  return (
    <div className="aviso-banco-ocupado" role="alert" data-testid="aviso-banco-ocupado">
      <p className="aviso-banco-ocupado__titulo">O banco de dados está ocupado agora</p>
      <p className="aviso-banco-ocupado__texto">
        O Aureon não conseguiu ler ou gravar neste momento, provavelmente porque outro programa está usando o arquivo. O que aparece na tela pode estar
        desatualizado e a última ação pode não ter sido concluída. Aguarde alguns instantes e toque em Atualizar; repetir a ação é seguro, o Aureon não
        duplica o que já foi registrado.
      </p>
      <button type="button" className="botao-secundario" data-testid="aviso-banco-ocupado-atualizar" onClick={onAtualizar}>
        Atualizar
      </button>
    </div>
  )
}
