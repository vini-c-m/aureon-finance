import { useEffect, useState } from 'react'
import type { EstadoBaseConhecimentoIpc, ExecucaoAtivacaoIpc } from '../../../application/ipc-contract'

/**
 * Base de conhecimento do Aureon. Só aparece quando há um pacote neste computador (instalador do usuário) ou uma versão ativa. Sem ativação
 * : a base vem no instalador e é instalada sozinha na abertura; aqui só o estado, o histórico e a reversão. Reverter exige
 * confirmação; decisões manuais e aprendidas nunca são alteradas.
 */
const TITULO = 'Base de conhecimento do Aureon'

function dataCurta(iso: string | null): string {
  if (iso === null) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR')
}

const ESTADO_EXECUCAO: Record<ExecucaoAtivacaoIpc['estado'], string> = { 'em-andamento': 'em andamento', retomada: 'retomada', concluida: 'concluída' }

/** Histórico das instalações da base (arquitetura §4.3 item 7): data, versão, backup, estado, contagens e retomadas. Nunca regra, contraparte ou chave. */
function HistoricoAtivacoes({ recarga }: { recarga: number }) {
  const [linhas, setLinhas] = useState<ExecucaoAtivacaoIpc[] | null>(null)
  useEffect(() => {
    const api = window.aureon?.baseConhecimento
    if (typeof api?.historico !== 'function') return
    Promise.resolve(api.historico()).then((l) => setLinhas(Array.isArray(l) ? l : null), () => setLinhas(null))
  }, [recarga])
  if (!linhas || linhas.length === 0) return null
  return (
    <details className="config-detalhe" data-testid="base-historico-ativacoes">
      <summary>Histórico de instalações ({linhas.length})</summary>
      <ul>
        {linhas.map((l) => (
          <li key={l.id} data-testid="base-historico-linha">
            {dataCurta(l.iniciadaEm)} · versão {l.versao} · {ESTADO_EXECUCAO[l.estado]} · {l.backupCriado ? 'cópia de segurança criada' : 'sem cópia de segurança'} · {l.reavaliadas} reclassificados · {l.preservadas} decisões suas preservadas · {l.posicoes} posições
            {l.retomadas > 0 ? ` · retomada ${l.retomadas}×` : ''}
          </li>
        ))}
      </ul>
    </details>
  )
}

export function BaseConhecimento() {
  const [estado, setEstado] = useState<EstadoBaseConhecimentoIpc | null>(null)
  const [recargaHistorico, setRecargaHistorico] = useState(0)
  const [mensagem, setMensagem] = useState<{ ok: boolean; texto: string } | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const [confirmaReverter, setConfirmaReverter] = useState(false)

  useEffect(() => {
    let ativo = true
    try {
      // Leitura defensiva: sem a API (ou com falha), o cartão simplesmente não aparece — nunca derruba a tela de Configurações.
      void window.aureon.baseConhecimento
        .estado()
        .then((e) => {
          if (ativo) setEstado(e)
        })
        .catch(() => {
          if (ativo) setEstado(null)
        })
    } catch {
      setEstado(null)
    }
    return () => {
      ativo = false
    }
  }, [])

  async function reverter() {
    if (!confirmaReverter) return
    setOcupado(true)
    setMensagem(null)
    try {
      const r = await window.aureon.baseConhecimento.reverter({ confirmar: true })
      setMensagem({ ok: r.ok, texto: r.mensagem })
      setEstado(r.estado)
      setRecargaHistorico((n) => n + 1)
    } catch {
      setMensagem({ ok: false, texto: 'Não foi possível voltar à versão anterior. Nada foi alterado.' })
    } finally {
      setConfirmaReverter(false)
      setOcupado(false)
    }
  }

  // Some quando não há nada a mostrar — mas uma mensagem recém-dada (ex.: base desativada) continua visível.
  if (estado === null || (estado.situacao === 'sem-pacote' && estado.versaoAtiva === null && mensagem === null)) return null

  return (
    <section className="config-bloco" data-testid="base-conhecimento" data-navegacao-rapida-bloqueada={confirmaReverter || ocupado}>
      <h3>{TITULO}</h3>
      {estado.situacao === 'instalada' && (
        <p data-testid="base-situacao">
          Versão {estado.versaoAtiva} ativa{estado.instaladaEm !== null ? ` desde ${dataCurta(estado.instaladaEm)}` : ''}. Ela classifica seus lançamentos sozinha; suas decisões
          manuais e o que o Aureon aprendeu com você têm sempre prioridade.
          {estado.conflitosAbertos > 0 ? ` Há ${estado.conflitosAbertos} ponto${estado.conflitosAbertos === 1 ? '' : 's'} que o pacote deixou para a sua decisão.` : ''}
        </p>
      )}
      {estado.situacao === 'sem-chave' && (
        <p className="alerta alerta--erro" role="alert" data-testid="base-situacao">
          Há uma base de conhecimento neste computador (versão {estado.versaoDisponivel}), mas este instalador não traz a chave para abri-la. Reinstale a partir do
          instalador original. Nada foi alterado.
        </p>
      )}
      {estado.situacao === 'atualizacao-pendente' && (
        <p data-testid="base-situacao">Uma versão nova da base de conhecimento ({estado.versaoDisponivel}) será instalada na próxima vez que você abrir o Aureon.</p>
      )}
      {estado.situacao === 'pacote-invalido' && (
        <p className="alerta alerta--erro" role="alert" data-testid="base-situacao">
          O arquivo da base de conhecimento neste computador não pôde ser lido. Nada foi alterado.
        </p>
      )}
      {mensagem !== null && (
        <p className={mensagem.ok ? 'alerta alerta--ok' : 'alerta alerta--erro'} role={mensagem.ok ? 'status' : 'alert'} data-testid="base-mensagem">
          {mensagem.texto}
        </p>
      )}
      <HistoricoAtivacoes recarga={recargaHistorico} />
      {estado.podeReverter && (
        <div>
          <label>
            <input type="checkbox" checked={confirmaReverter} onChange={(e) => setConfirmaReverter(e.target.checked)} data-testid="base-reverter-confirmacao" /> Confirmo que quero
            voltar à versão anterior
          </label>
          <button type="button" className="botao-secundario" disabled={ocupado || !confirmaReverter} onClick={() => void reverter()} data-testid="base-reverter">
            Voltar à versão anterior
          </button>
        </div>
      )}
    </section>
  )
}
