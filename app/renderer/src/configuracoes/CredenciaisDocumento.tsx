import { useEffect, useState } from 'react'
import type { SlotCredencialDocumento, StatusCredencialDocumentoIpc } from '../../../application/ipc-contract'
import { avisarCredenciaisMudaram } from '../adicionar-documentos/credenciais-estado'
import { reprocessarComSenhaCadastrada } from '../adicionar-documentos/importacao-store'
import { RetornoDoReprocessamento, useRetornoDoReprocessamento } from './RetornoDoReprocessamento'

type Estado = 'carregando' | 'pronto' | 'indeterminado'

/**
 * Configurações — credenciais dos documentos protegidos já suportados (C6 Extrato, C6 Fatura, Itaú
 * Fatura), correção "senha não pode depender de script/terminal". Campo de senha é sempre WRITE-ONLY: o
 * valor digitado nunca é ecoado de volta pelo backend, e o campo é limpo logo após o envio — a tela só
 * mostra se HÁ uma credencial cadastrada (`cadastrada`/`ausente`/`erro`), nunca o conteúdo dela.
 */
export function CredenciaisDocumento() {
  const [estado, setEstado] = useState<Estado>('carregando')
  const [credenciais, setCredenciais] = useState<StatusCredencialDocumentoIpc[]>([])
  const [tentativa, setTentativa] = useState(0)
  const [senhaPorSlot, setSenhaPorSlot] = useState<Record<string, string>>({})
  const [processando, setProcessando] = useState<SlotCredencialDocumento | null>(null)
  const [mensagemErro, setMensagemErro] = useState<string | null>(null)
  const [mensagemSucesso, setMensagemSucesso] = useState<string | null>(null)
  const retorno = useRetornoDoReprocessamento()

  function carregar() {
    let cancelado = false
    window.aureon.credenciaisDocumento
      .listar()
      .then((resultado) => {
        if (cancelado) return
        if (resultado.estado === 'erro') {
          setEstado('indeterminado')
        } else {
          setCredenciais(resultado.credenciais)
          setEstado('pronto')
        }
      })
      .catch(() => {
        if (!cancelado) setEstado('indeterminado')
      })
    return () => {
      cancelado = true
    }
  }

  useEffect(() => carregar(), [tentativa])

  async function definir(slot: SlotCredencialDocumento) {
    const senha = (senhaPorSlot[slot] ?? '').trim()
    if (senha === '') return
    setProcessando(slot)
    setMensagemErro(null)
    setMensagemSucesso(null)
    try {
      const resultado = await window.aureon.credenciaisDocumento.definir({ slot, senha })
      if (!resultado.salvo) {
        setMensagemErro(resultado.mensagem ?? 'Não foi possível salvar.')
        return
      }
      // Write-only NA TELA/ESTADO DO REACT: o campo limpa e o componente não guarda a senha depois de
      // enviada. Isto NÃO é uma garantia de que a string já não existe em nenhum lugar da memória do
      // processo (renderer, canal IPC ou processo principal) — strings JS são imutáveis e só saem de
      // memória quando o coletor de lixo decide, sem zerar os bytes originais. A única zeragem explícita
      // do código (`buffer.fill(0)` em `definirCredencialDpapi`) cobre apenas o Buffer derivado da senha
      // no processo principal, nunca a string original em nenhum dos dois processos.
      setSenhaPorSlot((atual) => ({ ...atual, [slot]: '' }))
      setMensagemSucesso('Credencial salva.')
      avisarCredenciaisMudaram()
      retorno.acompanhar(slot, reprocessarComSenhaCadastrada(slot)) // Os documentos desta sessão que esta senha pode abrir voltam à fila sozinhos
      setTentativa((n) => n + 1)
      setTimeout(() => setMensagemSucesso((m) => (m === 'Credencial salva.' ? null : m)), 4000)
    } catch {
      setMensagemErro('Não foi possível salvar.')
    } finally {
      setProcessando(null)
    }
  }

  async function remover(slot: SlotCredencialDocumento) {
    setProcessando(slot)
    setMensagemErro(null)
    setMensagemSucesso(null)
    try {
      const resultado = await window.aureon.credenciaisDocumento.remover({ slot })
      if (!resultado.salvo) {
        setMensagemErro(resultado.mensagem ?? 'Não foi possível remover.')
        return
      }
      setMensagemSucesso('Credencial removida.')
      avisarCredenciaisMudaram()
      setTentativa((n) => n + 1)
      setTimeout(() => setMensagemSucesso((m) => (m === 'Credencial removida.' ? null : m)), 4000)
    } catch {
      setMensagemErro('Não foi possível remover.')
    } finally {
      setProcessando(null)
    }
  }

  return (
    <section className="config-secao" data-testid="configuracoes-credenciais-documento" data-navegacao-rapida-bloqueada={processando !== null || Object.values(senhaPorSlot).some((s) => s !== '')}>
      <h2 className="configuracoes__titulo">Credenciais de documentos protegidos</h2>
      <p className="configuracoes__nota">
        Cadastre aqui a senha que abre os documentos protegidos por senha (C6 e Itaú). O Aureon guarda
        essa senha cifrada pelo armazenamento seguro deste computador — nunca em texto simples, nunca
        enviada a nenhum servidor.
      </p>

      {mensagemErro && (
        <p className="alerta alerta--erro" data-testid="credenciais-documento-erro-salvar">
          {mensagemErro}
        </p>
      )}
      {mensagemSucesso && (
        <p className="alerta alerta--ok" data-testid="credenciais-documento-sucesso">
          {mensagemSucesso}
        </p>
      )}

      <RetornoDoReprocessamento estado={retorno.estado} />

      {estado === 'carregando' && <p data-testid="credenciais-documento-carregando">Carregando…</p>}

      {estado === 'indeterminado' && (
        <div data-testid="credenciais-documento-indeterminado">
          <p className="alerta alerta--erro" role="alert" data-testid="credenciais-documento-erro">
            Não foi possível carregar o estado das credenciais agora. Isso não significa que nenhuma
            esteja cadastrada — nenhuma ação fica disponível até isso ser confirmado.
          </p>
          <button
            type="button"
            className="botao-secundario"
            data-testid="credenciais-documento-tentar-de-novo"
            onClick={() => setTentativa((n) => n + 1)}
          >
            Tentar de novo
          </button>
        </div>
      )}

      {estado === 'pronto' && (
        <ul className="configuracoes__lista" data-testid="credenciais-documento-lista">
          {credenciais.map((credencial) => (
            <li key={credencial.slot} className="configuracoes__item" data-testid={`credencial-${credencial.slot}`}>
              <span className="configuracoes__item-nome">{credencial.rotulo}</span>
              <span className={`config-estado config-estado--${credencial.estado}`} data-testid={`credencial-${credencial.slot}-estado`}>
                {credencial.estado === 'cadastrada' && 'Cadastrada'}
                {credencial.estado === 'ausente' && 'Nenhuma senha cadastrada'}
                {credencial.estado === 'erro' && 'Não foi possível confirmar (armazenamento seguro indisponível)'}
              </span>
              <input
                type="password"
                aria-label={`Senha — ${credencial.rotulo}`}
                placeholder="Nova senha"
                value={senhaPorSlot[credencial.slot] ?? ''}
                onChange={(evento) => setSenhaPorSlot((atual) => ({ ...atual, [credencial.slot]: evento.target.value }))}
                onKeyDown={(evento) => {
                  if (evento.key === 'Enter') void definir(credencial.slot)
                }}
                disabled={processando === credencial.slot}
                data-testid={`credencial-${credencial.slot}-input`}
              />
              <button
                type="button"
                className="botao-primario"
                onClick={() => void definir(credencial.slot)}
                disabled={processando === credencial.slot || (senhaPorSlot[credencial.slot] ?? '').trim() === ''}
                data-testid={`credencial-${credencial.slot}-salvar`}
              >
                {credencial.estado === 'cadastrada' ? 'Trocar' : 'Cadastrar'}
              </button>
              {credencial.estado === 'cadastrada' && (
                <button
                  type="button"
                  className="botao-secundario"
                  onClick={() => void remover(credencial.slot)}
                  disabled={processando === credencial.slot}
                  data-testid={`credencial-${credencial.slot}-remover`}
                >
                  Remover
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
