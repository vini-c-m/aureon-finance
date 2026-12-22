import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { EstadoBackupIpc } from '../../../application/ipc-contract'
import type { SecaoConfiguracoes } from '../experiences'
import { useCredenciaisDosDocumentos } from '../adicionar-documentos/credenciais-estado'
import { PreferenciasPrimeiroUso } from '../primeiro-uso/AssistentePrimeiroUso'
import { ManutencaoSantander } from './ManutencaoSantander'
import { ManutencaoReprocessamentoPagamento } from './ManutencaoReprocessamentoPagamento'
import { CredenciaisDocumento } from './CredenciaisDocumento'
import { PinPrivacidade } from './PinPrivacidade'
import { RegrasAprendidas } from './RegrasAprendidas'
import { BackupRestauracao } from './BackupRestauracao'
import { CategoriasEditaveis } from './CategoriasEditaveis'
import { ReavaliarClassificacoes } from './ReavaliarClassificacoes'
import { BaseConhecimento } from './BaseConhecimento'
import { ReferenciaClassificacao } from './ReferenciaClassificacao'
import { usePinAtivo } from './pin-estado'

/**
 * Configurações. Não existe cadastro de identidade: transferências entre contas do próprio titular são reconhecidas por prova
 * documental (nome do titular no documento + perna correspondente no outro extrato), sem a pessoa digitar nada.
 *
 * Seis seções em uma faixa de abas com o estado real de cada uma (só leituras que já existiam; o que não pôde ser lido não vira número). Só reorganização: todos os
 * componentes anteriores continuam aqui. A seção visitada continua montada quando outra abre, para nada do que foi digitado se perder e o bloqueio do Ctrl+K continuar valendo.
 */
const TRACO = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const
const SECOES: Array<{ id: SecaoConfiguracoes; rotulo: string; icone: ReactNode }> = [
  { id: 'categorias', rotulo: 'Categorias', icone: <svg {...TRACO}><path d="M4 5h7l9 9-6.5 6.5L4 11z" /><path d="M8 8.5h.01" /></svg> },
  { id: 'senhas', rotulo: 'Senhas', icone: <svg {...TRACO}><rect x="5" y="11" width="14" height="9" rx="2.2" /><path d="M8 11V8a4 4 0 0 1 8 0v3M12 15v2" /></svg> },
  { id: 'seguranca', rotulo: 'Segurança e PIN', icone: <svg {...TRACO}><path d="M12 3 5 6v5.5c0 4.4 3 7.6 7 9.5 4-1.9 7-5.1 7-9.5V6z" /><path d="m9 12 2.2 2.2 4-4.2" /></svg> },
  { id: 'backup', rotulo: 'Backup', icone: <svg {...TRACO}><path d="M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z" /><path d="M4 7v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></svg> },
  { id: 'regras', rotulo: 'Regras', icone: <svg {...TRACO}><path d="M5 4h11l3 3v13H5zM8 10h8M8 14h8M8 18h4" /></svg> },
  { id: 'geral', rotulo: 'Geral', icone: <svg {...TRACO}><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></svg> }
]

function Conteudo({ id }: { id: SecaoConfiguracoes }) {
  switch (id) {
    case 'categorias':
      return <CategoriasEditaveis />
    case 'senhas':
      return <CredenciaisDocumento />
    case 'seguranca':
      return <PinPrivacidade />
    case 'backup':
      return <BackupRestauracao />
    case 'regras':
      return (
        <>
          <RegrasAprendidas />
          <BaseConhecimento />
          <ReferenciaClassificacao />
          <ReavaliarClassificacoes />
        </>
      )
    case 'geral':
      return (
        <>
          <PreferenciasPrimeiroUso />
          {/* Manutenção rara e pontual: rebaixada a disclosure FECHADO. Nada foi removido nem alterado; as confirmações de cada ação continuam nelas. */}
          <details className="config-avancada" data-testid="configuracoes-manutencao-avancada">
            <summary>Manutenção avançada</summary>
            <p className="configuracoes__nota">Correções pontuais de dados antigos. Você não precisa disto no uso normal.</p>
            <ManutencaoSantander />
            <ManutencaoReprocessamentoPagamento />
          </details>
        </>
      )
  }
}

type Situacao = { texto: string; atencao?: boolean }

function useSituacoes(secao: SecaoConfiguracoes): Record<SecaoConfiguracoes, Situacao> {
  const { credenciais } = useCredenciaisDosDocumentos()
  const pinAtivo = usePinAtivo()
  const [backup, setBackup] = useState<EstadoBackupIpc | null>(null)
  useEffect(() => {
    let vivo = true
    const estado = window.aureon?.backup?.estado
    if (typeof estado !== 'function') return undefined
    Promise.resolve().then(() => estado()).then((e) => { if (vivo) setBackup(e ?? null) }, () => { if (vivo) setBackup(null) })
    return () => { vivo = false }
  }, [secao]) // voltar de Backup relê a data
  const cadastradas = credenciais ? [...credenciais.values()].filter((c) => c.estado === 'cadastrada').length : null
  const textoBackup: Situacao =
    backup === null || backup.lembrete === 'sem-dados' ? { texto: 'Criar e restaurar' }
    : backup.lembrete === 'nunca' ? { texto: 'Nenhum ainda', atencao: true }
    : backup.ultimoBackupEm ? { texto: `Último em ${new Date(backup.ultimoBackupEm).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}`, ...(backup.lembrete === 'vencido' ? { atencao: true } : {}) }
    : { texto: 'Criar e restaurar' }
  return {
    categorias: { texto: 'Criar e organizar' },
    senhas: { texto: cadastradas === null || !credenciais ? 'Dos documentos' : `${cadastradas} de ${credenciais.size} cadastradas` },
    seguranca: pinAtivo === null ? { texto: 'PIN de acesso' } : pinAtivo ? { texto: 'PIN ativo' } : { texto: 'PIN desativado', atencao: true },
    backup: textoBackup,
    regras: { texto: 'O que foi aprendido' },
    geral: { texto: 'Boas-vindas e mais' }
  }
}

/** `pedido` = a navegação que trouxe a pessoa aqui (um objeto novo a cada vez): pedir a mesma seção de novo volta a abri-la. */
export function Configuracoes({ pedido }: { pedido?: { secaoConfiguracoes?: SecaoConfiguracoes } } = {}) {
  const pedida = pedido?.secaoConfiguracoes
  const [secao, setSecao] = useState<SecaoConfiguracoes>(pedida ?? 'categorias')
  const [visitadas, setVisitadas] = useState<ReadonlySet<SecaoConfiguracoes>>(() => new Set([pedida ?? 'categorias']))
  const abas = useRef<HTMLDivElement>(null)
  const situacoes = useSituacoes(secao)

  const abrir = (id: SecaoConfiguracoes) => {
    setVisitadas((v) => (v.has(id) ? v : new Set(v).add(id)))
    setSecao(id)
  }
  useEffect(() => {
    if (pedida) abrir(pedida)
  }, [pedido])

  const aoTeclar = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = SECOES.findIndex((s) => s.id === secao)
    const destino = e.key === 'ArrowRight' ? (i + 1) % SECOES.length : e.key === 'ArrowLeft' ? (i - 1 + SECOES.length) % SECOES.length : e.key === 'Home' ? 0 : e.key === 'End' ? SECOES.length - 1 : null
    if (destino === null) return
    e.preventDefault()
    abrir(SECOES[destino]!.id)
    abas.current?.querySelector<HTMLElement>(`[data-testid="config-aba-${SECOES[destino]!.id}"]`)?.focus()
  }

  return (
    <div className="configuracoes" data-testid="configuracoes">
      <div ref={abas} className="config-abas" role="tablist" aria-label="Seções de Configurações" onKeyDown={aoTeclar}>
        {SECOES.map((s) => (
          <button
            key={s.id} type="button" role="tab" id={`config-aba-${s.id}`} className="config-aba" aria-selected={secao === s.id} aria-controls={`config-painel-${s.id}`} tabIndex={secao === s.id ? 0 : -1}
            data-testid={`config-aba-${s.id}`} onClick={() => abrir(s.id)}
          >
            {s.icone}
            <span className="config-aba__nome">{s.rotulo}</span>
            <span className={situacoes[s.id].atencao ? 'config-aba__situacao config-aba__situacao--atencao' : 'config-aba__situacao'}>{situacoes[s.id].texto}</span>
          </button>
        ))}
      </div>
      {SECOES.filter((s) => visitadas.has(s.id)).map((s) => (
        <div key={s.id} role="tabpanel" id={`config-painel-${s.id}`} aria-labelledby={`config-aba-${s.id}`} className="config-grupo" data-testid={`config-grupo-${s.id}`} hidden={secao !== s.id}>
          <Conteudo id={s.id} />
        </div>
      ))}
    </div>
  )
}
