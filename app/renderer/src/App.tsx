import { ContextoLayout } from './painel-layout/ContextoLayout'
import { TituloGradiente } from './animacoes/TextoAnimado'
import { useCallback, useState, type ReactNode } from 'react'
import type { PeriodoIpc } from '../../application/ipc-contract'
import { ABAS_DO_GRUPO, EXPERIENCES, type ExperienceDefinition, type NavegacaoPayload } from './experiences'
import { AdicionarDocumentos } from './adicionar-documentos/AdicionarDocumentos'
import { PendenciasCentral } from './pendencias/PendenciasCentral'
import { Movimentacoes } from './movimentacoes/Movimentacoes'
import { Patrimonio } from './patrimonio/Patrimonio'
import { Performance } from './performance/Performance'
import { Financeiro } from './financeiro/Financeiro'
import { DespesasProvider } from './despesas/DespesasContexto'
import { ControlesDespesas } from './despesas/ControlesDespesas'
import { PatrimonioProvider } from './patrimonio/PatrimonioContexto'
import { ControlesPatrimonio } from './patrimonio/FaixaPatrimonio'
import { ProventosResultado } from './patrimonio/ProventosResultado'
import { FluxoRenda } from './patrimonio/FluxoRenda'
import { Home } from './home/Home'
import { FundoRipas } from './fundo/FundoRipas'
import { BrilhoCards } from './cards/BrilhoCards'
import { useDecisoesPendentes } from './home/useDecisoesPendentes'
import { BotaoPrivacidade } from './privacidade'
import { Configuracoes } from './configuracoes/Configuracoes'
import { AvisoBancoOcupado } from './banco-ocupado/AvisoBancoOcupado'
import { limparBancoOcupado, useBancoOcupado } from './banco-ocupado/bancoOcupado'
import { limparOrigemInsight } from './insights/destino'
import { VoltarInsight } from './insights/VoltarInsight'
import { Tour } from './tour/Tour'
import { ConviteTour } from './tour/ConviteTour'
import { PaletaNavegacao } from './navegacao/PaletaNavegacao'
import { usePaletaNavegacao } from './navegacao/usePaletaNavegacao'
import { DockNavegacao } from './navegacao/DockNavegacao'
import { AssistentePrimeiroUso } from './primeiro-uso/AssistentePrimeiroUso'
import { AvisosFlutuantes } from './avisos/AvisosFlutuantes'
import { AvisosImersivos, useAvisoImersivo } from './avisos/AvisosImersivos'
import { useAvisoPin } from './avisos/useAvisoPin'
import { LembretePendencias } from './avisos/LembretePendencias'

/**
 * Ícones de navegação (V3).
 * Só decoração de contexto, nunca dado — mesmo catálogo de traços já usado
 * em Home/Patrimônio/Movimentações, duplicado aqui deliberadamente (shell
 * da aplicação, não uma tela de domínio).
 */
const ICONE_NAV: Record<ExperienceDefinition['id'], ReactNode> = {
  home: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 11.5 12 4l9 7.5" />
      <path d="M5 10v9a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1v-9" />
    </svg>
  ),
  movimentacoes: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {/* Carteira: no Dock (só ícone + rótulo ao passar o mouse) "Despesas" não pode se confundir com a folha de "Documentos". */}
      <path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18v3" />
      <path d="M4 7.5V17a2 2 0 0 0 2 2h13a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1H6.5A2.5 2.5 0 0 1 4 7.5Z" />
      <path d="M16.5 13.5h.01" />
    </svg>
  ),
  patrimonio: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 21h18" />
      <path d="M4 21V9l8-5 8 5v12" />
      <path d="M9 21v-6h6v6" />
    </svg>
  ),
  'patrimonio-carteira': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 7h16v12H4z" />
      <path d="M9 7V5h6v2" />
    </svg>
  ),
  'patrimonio-proventos': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v8M9.5 10.5h4a1.5 1.5 0 0 1 0 3h-3" />
    </svg>
  ),
  'patrimonio-fluxo-renda': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 17l5-6 4 3 5-8 4 5" />
      <path d="M3 21h18" />
    </svg>
  ),
  performance: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
    </svg>
  ),
  financeiro: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 3v18h18" />
      <path d="M7 15l4-5 3 3 5-7" />
    </svg>
  ),
  'adicionar-documentos': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
      <path d="M9.5 14.5h5M9.5 17.5h5" />
    </svg>
  ),
  pendencias: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 9v4" />
      <path d="M12 16.5h.01" />
      <path d="M10.3 3.9 2.5 17.1a1.6 1.6 0 0 0 1.4 2.4h16.2a1.6 1.6 0 0 0 1.4-2.4L13.7 3.9a1.6 1.6 0 0 0-2.8 0Z" />
    </svg>
  ),
  configuracoes: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3.2" />
      <path d="M4.6 12a7.4 7.4 0 1 1 14.8 0 7.4 7.4 0 0 1-14.8 0Z" />
    </svg>
  )
}

export function App({ navegacaoRapidaHabilitada = true }: { navegacaoRapidaHabilitada?: boolean } = {}) {
  const [activeId, setActiveId] = useState<ExperienceDefinition['id']>('home')
  const [recargaPendencias, setRecargaPendencias] = useState(0)
  // Tour interativo: passeio somente leitura; só guarda se está aberto.
  const [tourAberto, setTourAberto] = useState(false)
  // Banco ocupado (bloqueio externo): aviso global; "Atualizar" relê a tela atual, os meses dos grupos Despesas e Patrimônio e as decisões, só quando o usuário pede.
  const bancoOcupado = useBancoOcupado()
  const [atualizacao, setAtualizacao] = useState(0)
  // Payload de navegação (Fase 2 — drill-down Financeiro → Movimentações): sempre explícito na
  // troca de tela, nunca "grudado" de uma navegação anterior — `navigate` reseta para `undefined`
  // sempre que o chamador não passa payload (clique direto na navegação lateral, por exemplo).
  const [navPayload, setNavPayload] = useState<NavegacaoPayload | undefined>(undefined)
  // Mês ÚNICO do grupo Despesas (Resumo do mês e Movimentações compartilham): vive aqui para sobreviver à troca de aba.
  const [mesDespesas, setMesDespesas] = useState<PeriodoIpc | null>(null)
  // Mês ÚNICO do grupo Patrimônio (4 abas): data-base na Visão geral/Carteira, mês de recebimento/realização em Proventos. Cada aba diz o que ele significa.
  const [mesPatrimonio, setMesPatrimonio] = useState<PeriodoIpc | null>(null)
  const active = EXPERIENCES.find((experience) => experience.id === activeId) ?? EXPERIENCES[0]!
  // Entradas e saídas pertence a Despesas e Rentabilidade a Patrimônio — o item do menu em destaque e o título são os do grupo.
  const idDoMenu: ExperienceDefinition['id'] = active.grupo ?? active.id
  const tituloDaTela = (EXPERIENCES.find((e) => e.id === idDoMenu) ?? active).label
  const abas = active.grupo ? ABAS_DO_GRUPO[active.grupo] : idDoMenu === 'movimentacoes' || idDoMenu === 'patrimonio' ? ABAS_DO_GRUPO[idDoMenu] : null

  const navigate = useCallback((id: ExperienceDefinition['id'], payload?: NavegacaoPayload) => {
    // O "← Voltar" dos Insights só vale logo depois de um clique em destaque (que o define de novo depois desta chamada).
    limparOrigemInsight()
    setNavPayload(payload)
    const grupoDestino = EXPERIENCES.find((e) => e.id === id)?.grupo ?? id
    // Cada grupo guarda o seu mês único. Ao entrar vindo de fora, abre no mais recente (um documento novo pode ter criado um mês); drill-down traz o seu mês.
    if (payload?.periodo) {
      if (grupoDestino === 'patrimonio') setMesPatrimonio(payload.periodo)
      else setMesDespesas(payload.periodo)
    } else {
      if (grupoDestino !== 'movimentacoes') setMesDespesas(null)
      if (grupoDestino !== 'patrimonio') setMesPatrimonio(null)
    }
    setActiveId(id)
  }, [])

  // Em Documentos e Pendências, o atalho para Configurações é sempre o das senhas: abre direto na seção.
  const navegarParaSenhas = useCallback((id: ExperienceDefinition['id'], payload?: NavegacaoPayload) => navigate(id, payload ?? (id === 'configuracoes' ? { secaoConfiguracoes: 'senhas' } : undefined)), [navigate])
  const avisoImersivo = useAvisoImersivo()
  const avisoPin = useAvisoPin(navegacaoRapidaHabilitada && !tourAberto)
  const abrirPendencias = useCallback(() => navigate('pendencias'), [navigate])
  const paleta = usePaletaNavegacao({ habilitada: navegacaoRapidaHabilitada, tourAberto, ativo: activeId, navegar: navigate })

  // Selo de Pendências na navegação: a MESMA contagem de decisões da Home (os quatro contratos de Pendências,
  // `useDecisoesPendentes`), relida a cada navegação e após declarar competência com sucesso.
  // Fonte não lida → o selo mostra só o que foi comprovado; a Home declara que pode haver mais decisões.
  const decisoesPendentes = useDecisoesPendentes(`${activeId}:${recargaPendencias}`)
  const pendenciasReais = decisoesPendentes.estado === 'pronto' ? decisoesPendentes.total : null

  return (
    <div className="app-shell">
      <div className="app-body">
        {/* Navegação principal: menu em roleta. Mesmos destinos, mesmos `nav-*` e o mesmo `navigate`; o selo de Pendências é a contagem acima. */}
        <DockNavegacao ativo={idDoMenu} pendencias={pendenciasReais} icones={ICONE_NAV} aoNavegar={navigate} />
        <main className="app-content" data-testid="app-content">
          <header className="app-header">
            <h1 ref={paleta.titulo} tabIndex={-1}>
              <TituloGradiente>
                <span key={idDoMenu} className="app-header__titulo-texto">{tituloDaTela}</span>
              </TituloGradiente>
            </h1>
            {/* Ações globais do shell: privacidade (preferência única, nunca por tela) + CTA contextual.
                O CTA navega exclusivamente para o fluxo real de Adicionar documentos e fica oculto em Home e na
                própria tela de Adicionar documentos, que já têm esse atalho no conteúdo. A ausência do CTA nunca
                muda a altura do cabeçalho (altura fixa em CSS). */}
            <div className="app-header__acoes">
              {/* O CTA vem PRIMEIRO (o grupo é alinhado à direita): aparecer/sumir nunca desloca Ir para, Ocultar valores e Tour. */}
              {active.id !== 'home' && active.id !== 'adicionar-documentos' && (
                <button
                  type="button"
                  className="app-header__cta"
                  data-testid="app-header-adicionar-documentos"
                  onClick={() => navigate('adicionar-documentos')}
                >
                  + Adicionar documentos
                </button>
              )}
              <button ref={paleta.gatilho} type="button" className="botao-secundario botao-ir-para" data-testid="botao-ir-para" aria-keyshortcuts="Control+k" disabled={!navegacaoRapidaHabilitada} title={paleta.aviso || 'Ir para… (Ctrl+K). Indisponível durante edição ou operação.'} aria-describedby="navegacao-rapida-aviso" onPointerDown={paleta.impedirFocoSeBloqueada} onClick={paleta.tentarAbrir}>Ir para… <kbd aria-hidden="true">Ctrl+K</kbd></button>
              <span id="navegacao-rapida-aviso" className="paleta__sr" role="status">{paleta.aviso}</span>
              {/* Pendências (com o selo de decisões) é item do menu lateral, como na imagem aprovada. */}
              <BotaoPrivacidade />
              <button type="button" className="botao-secundario" data-testid="botao-tour" onClick={() => setTourAberto(true)}>
                Tour
              </button>
            </div>
          </header>
          {bancoOcupado && (
            <AvisoBancoOcupado
              onAtualizar={() => {
                limparBancoOcupado()
                setAtualizacao((n) => n + 1)
                setRecargaPendencias((n) => n + 1)
              }}
            />
          )}
          <FundoRipas />
          <BrilhoCards />
          <PatrimonioProvider ativo={idDoMenu === 'patrimonio'} mes={mesPatrimonio} setMes={setMesPatrimonio} navegar={navigate} recarga={atualizacao}>
          <DespesasProvider ativo={idDoMenu === 'movimentacoes'} mes={mesDespesas} setMes={setMesDespesas} navegar={navigate} recarga={atualizacao}>
          <ContextoLayout>
          {abas && (
            <div className="app-abas" role="tablist" aria-label={`Seções de ${tituloDaTela}`} data-testid="app-abas">
              {abas.map((aba) => (
                <button
                  key={aba.id}
                  type="button"
                  role="tab"
                  className="aba"
                  data-testid={`aba-${aba.id}`}
                  aria-selected={aba.id === activeId}
                  onClick={() => navigate(aba.id)}
                >
                  {aba.rotulo}
                </button>
              ))}
              {idDoMenu === 'movimentacoes' && <ControlesDespesas />}
              {idDoMenu === 'patrimonio' && <ControlesPatrimonio abaAtiva={activeId} />}
            </div>
          )}
          <div className="app-content__corpo" key={`${activeId}:${atualizacao}`} data-tela={activeId}>
            <div className="app-content__coluna">
            <VoltarInsight navegar={navigate} />
            {active.id === 'home' && <AssistentePrimeiroUso onNavigate={navigate} />}
            {active.id === 'home' && <ConviteTour aoComecar={() => setTourAberto(true)} />}
            {active.id === 'home' ? (
              <Home onNavigate={navigate} periodoInicial={navPayload?.periodo} />
            ) : active.id === 'adicionar-documentos' ? (
              <AdicionarDocumentos onNavigate={navegarParaSenhas} onCompetenciaDeclarada={() => setRecargaPendencias((n) => n + 1)} />
            ) : active.id === 'pendencias' ? (
              <PendenciasCentral onNavigate={navegarParaSenhas} onDecisaoBtgAplicada={() => setRecargaPendencias((n) => n + 1)} />
            ) : active.id === 'movimentacoes' ? (
              <Movimentacoes key={`${navPayload?.periodo?.ano ?? ''}-${navPayload?.periodo?.mes ?? ''}:${navPayload?.categoria ?? ''}:${navPayload?.busca ?? ''}`} periodoInicial={navPayload?.periodo} categoriaInicial={navPayload?.categoria} buscaInicial={navPayload?.busca} />
            ) : active.id === 'patrimonio' ? (
              <Patrimonio vista="geral" onCompetenciaDeclarada={() => setRecargaPendencias((n) => n + 1)} />
            ) : active.id === 'patrimonio-carteira' ? (
              <Patrimonio vista="carteira" onCompetenciaDeclarada={() => setRecargaPendencias((n) => n + 1)} />
            ) : active.id === 'patrimonio-proventos' ? (
              <ProventosResultado />
            ) : active.id === 'patrimonio-fluxo-renda' ? (
              <FluxoRenda />
            ) : active.id === 'performance' ? (
              <Performance onNavigate={navigate} />
            ) : active.id === 'financeiro' ? (
              <Financeiro onNavigate={navigate} />
            ) : active.id === 'configuracoes' ? (
              <Configuracoes pedido={navPayload} />
            ) : (
              <p>{active.placeholder}</p>
            )}
            </div>
          </div>
          </ContextoLayout>
          </DespesasProvider>
          </PatrimonioProvider>
          <LembretePendencias total={pendenciasReais} permitido={navegacaoRapidaHabilitada && idDoMenu !== 'configuracoes' && avisoImersivo === null && !avisoPin.aberto} emPendencias={idDoMenu === 'pendencias'} aoAbrir={abrirPendencias} />
          <AvisosFlutuantes navegar={navigate} habilitado={navegacaoRapidaHabilitada && !tourAberto} avisoPin={avisoPin} ocupado={avisoImersivo !== null} />
          <AvisosImersivos navegar={navigate} habilitado={navegacaoRapidaHabilitada && !tourAberto && !paleta.aberta} />
        </main>
      </div>
      <Tour aberto={tourAberto} aoFechar={() => setTourAberto(false)} navegar={navigate} />
      <PaletaNavegacao paleta={paleta} ativo={activeId} />
    </div>
  )
}
