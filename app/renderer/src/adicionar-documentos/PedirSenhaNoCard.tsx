import { useId, useState } from 'react'
import type { ProtecaoDocumentoIpc, SlotCredencialDocumento } from '../../../application/ipc-contract'
import { useCredenciaisDosDocumentos } from './credenciais-estado'
import { cancelarSenhaDoArquivo, pedirSenhaDeNovo, reenviarComSenha, tentarComSenhaCadastrada, type DocumentoEmFila } from './importacao-store'

/** Nome do tipo de documento pelos espaços de senha que se aplicam a ele (nunca pelo nome do arquivo). */
export function tipoDosSlots(slots: readonly SlotCredencialDocumento[] | undefined): string {
  if (!slots || slots.length === 0) return 'este tipo de documento'
  if (slots.length === 1 && slots[0] === 'itauFatura') return 'a fatura Itaú'
  if (slots.includes('c6Extrato') && slots.includes('c6Fatura')) return 'documentos C6 (extrato ou fatura)'
  return slots.includes('c6Extrato') ? 'o extrato C6' : 'a fatura C6'
}

/**
 * A ÚNICA orientação de uma recusa por senha, no próprio card. Diz só o que é verdade para os espaços de senha deste documento
 * (nunca fala em senha cadastrada quando não há), permite tentar de novo depois de cancelar e oferece "Tentar com a senha cadastrada" quando passou a haver uma ainda
 * não tentada. Salvar em Configurações já tenta sozinho: este botão é a reserva, secundária (ex.: "Lembrar" de outro card, ou indisponibilidade na hora). A senha digitada só vive neste campo até o envio (o estado é limpo ao enviar), vai uma vez ao processo principal, que a usa só durante a
 * tentativa. "Lembrar neste computador" é opcional e desmarcado. Nada é registrado em log.
 */
export function PedirSenhaNoCard({ doc, onAbrirConfiguracoes }: { doc: DocumentoEmFila; onAbrirConfiguracoes: () => void }) {
  const [senha, setSenha] = useState('')
  const [lembrar, setLembrar] = useState(false)
  const id = useId()
  const { versao, slots: estados } = useCredenciaisDosDocumentos()
  const protecao: ProtecaoDocumentoIpc | undefined = doc.resultado && !doc.resultado.reconhecido ? doc.resultado.protecao : undefined
  const aplicaveis = protecao?.slots ?? []
  const tipo = tipoDosSlots(protecao?.slots)
  const cadastradas = aplicaveis.filter((s) => estados?.get(s) === 'cadastrada')
  // Só oferece a cadastrada quando ela ainda NÃO foi tentada contra este arquivo: não havia nenhuma na recusa, ou algo mudou nas credenciais depois dela.
  const podeTentarCadastrada = !!doc.arquivo && cadastradas.length > 0 && (protecao?.guardada === 'nenhuma' || versao > (doc.credenciaisNaRecusa ?? versao))
  const nenhumaCadastrada = cadastradas.length === 0 && (protecao === undefined || protecao.guardada === 'nenhuma')
  const haGuardada = cadastradas.length > 0 || (protecao !== undefined && protecao.guardada !== 'nenhuma')

  const enviar = () => {
    if (senha.length === 0) return
    const digitada = senha
    setSenha('') // o plaintext sai do estado da tela no mesmo instante do envio
    reenviarComSenha(doc.chave, digitada, lembrar)
  }

  const situacao = doc.senhaTentada || protecao?.digitada
    ? 'A senha informada não abriu este arquivo. Confira e tente de novo.'
    : podeTentarCadastrada
      ? `Há uma senha cadastrada para ${tipo}. Você pode tentar com ela ou informar a senha deste arquivo.`
      : protecao?.guardada === 'nao-abriu'
        ? `Este arquivo é protegido por senha, e a senha cadastrada para ${tipo} não o abriu. Informe a senha deste arquivo; a cadastrada continua guardada.`
        : protecao?.guardada === 'ilegivel'
          ? `Este arquivo é protegido por senha. Há uma senha guardada para ${tipo}, mas ela não pôde ser lida neste computador. Informe a senha deste arquivo.`
          : 'Este arquivo é protegido por senha. Informe a senha para importá-lo agora.'

  const acaoCadastrada = podeTentarCadastrada && (
    <button type="button" className="botao-secundario" data-testid="documento-tentar-cadastrada" onClick={() => tentarComSenhaCadastrada(doc.chave)}>
      Tentar com a senha cadastrada
    </button>
  )
  const cancelar = () => {
    setSenha('') // o que foi digitado não sobrevive ao Cancelar
    setLembrar(false)
    cancelarSenhaDoArquivo(doc.chave)
  }
  const atalhoConfiguracoes = nenhumaCadastrada && (
    <button type="button" className="botao-secundario" data-testid="documento-cadastrar-senha" onClick={onAbrirConfiguracoes}>
      Cadastrar senha em Configurações
    </button>
  )

  if (!doc.arquivo) {
    return (
      <div className="documento-senha" data-testid="documento-senha-sem-arquivo">
        <p className="documento-estado__nota">Para informar a senha, envie o arquivo de novo.</p>
        <span className="documento-estado__acoes">{atalhoConfiguracoes}</span>
      </div>
    )
  }

  if (doc.senhaCancelada) {
    return (
      <div className="documento-senha" data-testid="documento-senha-cancelada">
        <p className="documento-estado__nota">
          {podeTentarCadastrada ? `Há uma senha cadastrada para ${tipo}.` : 'Senha não informada. Nada deste arquivo foi importado.'}
        </p>
        <span className="documento-estado__acoes">
          {acaoCadastrada}
          <button type="button" className="botao-secundario" data-testid="documento-senha-informar" onClick={() => pedirSenhaDeNovo(doc.chave)}>
            Informar a senha
          </button>
          {atalhoConfiguracoes}
        </span>
      </div>
    )
  }

  return (
    <form
      className="documento-senha"
      data-testid="documento-pedir-senha"
      onSubmit={(e) => {
        e.preventDefault()
        enviar()
      }}
    >
      <p className="documento-estado__nota" data-testid="documento-pedir-senha-texto">{situacao}</p>
      <p className="documento-estado__nota">Nada dele entrou nos totais, e o arquivo original continua intacto.</p>
      {acaoCadastrada && <span className="documento-estado__acoes">{acaoCadastrada}</span>}
      <label htmlFor={`${id}-senha`} className="documento-senha__rotulo">
        Senha do arquivo
      </label>
      <input
        id={`${id}-senha`}
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={senha}
        onChange={(e) => setSenha(e.target.value)}
        data-testid="documento-senha-campo"
        aria-describedby={`${id}-lembrar`}
      />
      <label className="documento-senha__lembrar" id={`${id}-lembrar`}>
        <input type="checkbox" checked={lembrar} onChange={(e) => setLembrar(e.target.checked)} data-testid="documento-senha-lembrar" /> Lembrar neste computador
        <small> — fica guardada com a proteção do Windows, só aqui{haGuardada ? '; uma senha já guardada não é substituída' : ''}. Você pode removê-la ou trocá-la em Configurações › Credenciais de documentos protegidos.</small>
      </label>
      <span className="documento-estado__acoes">
        <button type="submit" className="botao-primario" disabled={senha.length === 0} data-testid="documento-senha-enviar">
          Tentar de novo
        </button>
        <button type="button" className="botao-secundario" onClick={cancelar} data-testid="documento-senha-cancelar">
          Cancelar
        </button>
        {atalhoConfiguracoes}
      </span>
    </form>
  )
}
