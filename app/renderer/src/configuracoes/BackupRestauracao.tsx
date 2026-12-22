import { useEffect, useState } from 'react'
import type { EstadoBackupIpc, ResumoDadosIpc } from '../../../application/ipc-contract'
import { liberarArquivosPendentes } from '../adicionar-documentos/importacao-store'

type Etapa = 'inicial' | 'confirmar'
interface Preparada {
  token: string
  backup: ResumoDadosIpc & { criadoEm: string }
  atual: ResumoDadosIpc
}

const TAMANHO_MINIMO_SENHA = 10
const formatarData = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })
const formatarMB = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`

/**
 * Configurações — Backup e restauração. Backup MANUAL, de um único arquivo cifrado por senha, que contém banco, documentos guardados e as
 * chaves necessárias para recuperar tudo em outro computador. A senha NÃO pode ser recuperada. Restaurar substitui os dados deste computador
 * (os atuais ficam guardados em uma pasta "anterior-…") e só acontece depois de verificar o backup e de uma confirmação explícita.
 * Campos de senha são write-only e limpos após o envio; as mensagens vêm prontas do processo principal.
 */
export function BackupRestauracao() {
  const [estado, setEstado] = useState<EstadoBackupIpc | null>(null)
  const [senha, setSenha] = useState('')
  const [confirmacao, setConfirmacao] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [sucesso, setSucesso] = useState<string | null>(null)

  const [senhaRestaurar, setSenhaRestaurar] = useState('')
  const [etapa, setEtapa] = useState<Etapa>('inicial')
  const [preparada, setPreparada] = useState<Preparada | null>(null)
  const [erroRestaurar, setErroRestaurar] = useState<string | null>(null)
  const [reiniciando, setReiniciando] = useState(false)

  function carregar() {
    try {
      window.aureon.backup.estado().then(setEstado).catch(() => setEstado(null))
    } catch {
      setEstado(null) // ponte indisponível: a seção continua utilizável, só sem o lembrete
    }
  }
  useEffect(carregar, [])

  async function criar() {
    setErro(null)
    setSucesso(null)
    setOcupado(true)
    try {
      const r = await window.aureon.backup.criar({ senha, confirmacao })
      if (r.ok) {
        setSenha('')
        setConfirmacao('')
        setSucesso(`Backup criado e verificado (${formatarMB(r.tamanhoBytes)}, ${r.documentosRetidos} documentos guardados). Arquivo: ${r.arquivo}`)
        carregar()
      } else if (r.codigo !== 'cancelado') {
        setErro(r.mensagem)
      }
    } catch {
      setErro('Não foi possível criar o backup.')
    } finally {
      setOcupado(false)
    }
  }

  async function verificar() {
    setErroRestaurar(null)
    setOcupado(true)
    try {
      const r = await window.aureon.backup.prepararRestauracao({ senha: senhaRestaurar })
      if (r.ok) {
        setSenhaRestaurar('')
        setPreparada({ token: r.token, backup: r.backup, atual: r.atual })
        setEtapa('confirmar')
      } else if (r.codigo !== 'cancelado') {
        setErroRestaurar(r.mensagem)
      }
    } catch {
      setErroRestaurar('Não foi possível verificar o backup.')
    } finally {
      setOcupado(false)
    }
  }

  async function cancelar() {
    await window.aureon.backup.cancelarRestauracao().catch(() => undefined)
    setPreparada(null)
    setEtapa('inicial')
  }

  async function confirmar() {
    if (!preparada) return
    setErroRestaurar(null)
    setOcupado(true)
    try {
      const r = await window.aureon.backup.confirmarRestauracao({ token: preparada.token })
      if (r.ok) {
        liberarArquivosPendentes() // Os dados do perfil estão sendo trocados; nenhum arquivo pendente atravessa
        setReiniciando(true)
      }
      else {
        setErroRestaurar(r.mensagem)
        setPreparada(null)
        setEtapa('inicial')
      }
    } catch {
      setErroRestaurar('Não foi possível restaurar.')
    } finally {
      setOcupado(false)
    }
  }

  const senhaCurta = senha !== '' && [...senha.normalize('NFKC')].length < TAMANHO_MINIMO_SENHA
  const podeCriar = !ocupado && senha !== '' && !senhaCurta && senha === confirmacao

  return (
    <section className="config-secao" data-testid="configuracoes-backup" data-navegacao-rapida-bloqueada={senha !== '' || confirmacao !== '' || senhaRestaurar !== '' || ocupado || etapa !== 'inicial' || preparada !== null || reiniciando}>
      <h2 className="configuracoes__titulo">Backup e restauração</h2>
      <p className="configuracoes__nota">
        O backup é um único arquivo, protegido por uma senha que você escolhe, com seus dados, seus documentos guardados e as chaves para
        recuperá-los em outro computador. Guarde o arquivo onde preferir. <strong>A senha não pode ser recuperada</strong>: sem ela, o backup
        não pode ser aberto. As senhas dos PDFs protegidos não entram no backup.
      </p>

      {estado && estado.lembrete === 'nunca' && (
        <p className="alerta alerta--erro" role="status" data-testid="backup-lembrete">
          Você ainda não fez nenhum backup. Crie um agora para não perder seus dados se algo acontecer com este computador.
        </p>
      )}
      {estado && estado.lembrete === 'vencido' && (
        <p className="alerta alerta--erro" role="status" data-testid="backup-lembrete">
          Seu último backup foi em {estado.ultimoBackupEm ? formatarData(estado.ultimoBackupEm) : '—'}, há mais de 30 dias. Crie um novo.
        </p>
      )}
      {estado && estado.lembrete === 'ok' && estado.ultimoBackupEm && (
        <p className="configuracoes__nota" data-testid="backup-ultimo">Último backup: {formatarData(estado.ultimoBackupEm)}.</p>
      )}

      <div className="config-duas">
      <div className="config-duas__parte">
      <h3>Criar backup</h3>
      {erro && <p className="alerta alerta--erro" role="alert" data-testid="backup-erro">{erro}</p>}
      {sucesso && <p className="alerta alerta--ok" data-testid="backup-sucesso">{sucesso}</p>}
      <div className="configuracoes__item">
        <input
          type="password"
          aria-label="Senha do backup"
          placeholder="Senha (mínimo 10 caracteres)"
          autoComplete="new-password"
          value={senha}
          onChange={(e) => setSenha(e.target.value)}
          disabled={ocupado}
          data-testid="backup-senha"
        />
        <input
          type="password"
          aria-label="Confirmar senha do backup"
          placeholder="Repita a senha"
          autoComplete="new-password"
          value={confirmacao}
          onChange={(e) => setConfirmacao(e.target.value)}
          disabled={ocupado}
          data-testid="backup-confirmacao"
        />
        <button type="button" className="botao-primario" onClick={() => void criar()} disabled={!podeCriar} data-testid="backup-criar">
          {ocupado ? 'Aguarde…' : 'Criar backup'}
        </button>
      </div>
      {senhaCurta && <p className="configuracoes__nota" data-testid="backup-senha-curta">A senha precisa ter pelo menos {TAMANHO_MINIMO_SENHA} caracteres.</p>}
      {senha !== '' && confirmacao !== '' && senha !== confirmacao && <p className="configuracoes__nota" data-testid="backup-senhas-diferentes">As senhas não são iguais.</p>}

      </div>
      <div className="config-duas__parte">
      <h3>Restaurar de um backup</h3>
      {reiniciando && <p className="alerta alerta--ok" role="status" data-testid="backup-reiniciando">Restauração concluída. O Aureon vai reiniciar…</p>}
      {erroRestaurar && <p className="alerta alerta--erro" role="alert" data-testid="backup-erro-restaurar">{erroRestaurar}</p>}
      {!reiniciando && etapa === 'inicial' && (
        <>
          {estado?.ocupado && <p className="configuracoes__nota" data-testid="backup-ocupado">Há importação de documentos em andamento. Aguarde terminar para restaurar.</p>}
          <div className="configuracoes__item">
            <input
              type="password"
              aria-label="Senha do backup a restaurar"
              placeholder="Senha do backup"
              autoComplete="off"
              value={senhaRestaurar}
              onChange={(e) => setSenhaRestaurar(e.target.value)}
              disabled={ocupado}
              data-testid="backup-restaurar-senha"
            />
            <button type="button" className="botao-secundario" onClick={() => void verificar()} disabled={ocupado || senhaRestaurar === '' || !!estado?.ocupado} data-testid="backup-restaurar-escolher">
              Escolher arquivo e verificar
            </button>
          </div>
        </>
      )}
      {!reiniciando && etapa === 'confirmar' && preparada && (
        <div data-testid="backup-confirmar">
          <p className="alerta alerta--erro" role="alert" data-testid="backup-aviso-substituicao">
            Atenção: isto substitui TODOS os dados deste computador.
          </p>
          <ul className="configuracoes__lista">
            <li data-testid="backup-resumo-backup">
              Backup de {formatarData(preparada.backup.criadoEm)}: {preparada.backup.documentos} documentos ({preparada.backup.documentosRetidos} guardados), {preparada.backup.lancamentos} lançamentos confirmados.
            </li>
            <li data-testid="backup-resumo-atual">
              Dados atuais deste computador: {preparada.atual.documentos} documentos ({preparada.atual.documentosRetidos} guardados), {preparada.atual.lancamentos} lançamentos confirmados.
            </li>
          </ul>
          <p className="configuracoes__nota">
            Os dados atuais não são apagados: ficam guardados em uma pasta "anterior-…" dentro dos dados do Aureon. O Aureon vai reiniciar ao terminar.
          </p>
          <button type="button" className="botao-primario botao-perigo" onClick={() => void confirmar()} disabled={ocupado} data-testid="backup-confirmar-restauracao">
            Substituir meus dados e reiniciar
          </button>
          <button type="button" className="botao-secundario" onClick={() => void cancelar()} disabled={ocupado} data-testid="backup-cancelar-restauracao">
            Cancelar
          </button>
        </div>
      )}
      </div>
      </div>
    </section>
  )
}
