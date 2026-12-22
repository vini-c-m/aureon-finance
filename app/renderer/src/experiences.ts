import type { PeriodoIpc } from '../../application/ipc-contract'

/**
 * As experiências principais do aplicativo. Nomes e ordem seguem o desenho de produto aprovado.
 */
export interface ExperienceDefinition {
  id: 'home' | 'adicionar-documentos' | 'pendencias' | 'movimentacoes' | 'patrimonio' | 'patrimonio-carteira' | 'patrimonio-proventos' | 'patrimonio-fluxo-renda' | 'performance' | 'financeiro' | 'configuracoes'
  label: string
  placeholder: string
  /**
   * `false`: a experiência continua existindo (rota, deep links, selo) mas NÃO é item da navegação lateral principal. Pendências: as decisões
   * vivem agora em Despesas e em Patrimônio, e a visão transversal fica no controle de pendências do cabeçalho, na Home e nos selos.
   */
  navegacaoPrincipal?: boolean
  /**
   * "Financeiro" vive dentro de Despesas (aba "Entradas e saídas") e "Performance" dentro de Patrimônio (aba "Rentabilidade"). Os ids e as rotas continuam
   * existindo (deep links, testes, navegação por payload); só deixam de ser itens do menu e passam a ter o item do grupo como destaque e como título.
   */
  grupo?: 'movimentacoes' | 'patrimonio'
}

/** Abas de cada grupo do menu. O primeiro id é o do próprio item do menu. */
export const ABAS_DO_GRUPO: Record<'movimentacoes' | 'patrimonio', Array<{ id: ExperienceDefinition['id']; rotulo: string }>> = {
  //  (auditoria UX de Despesas, 2026-11): a aba inicial é o Resumo do mês (antes "Entradas e saídas") e o menu "Despesas" abre nela. Os ids não mudam.
  movimentacoes: [
    { id: 'financeiro', rotulo: 'Resumo do mês' },
    { id: 'movimentacoes', rotulo: 'Movimentações' }
  ],
  //  (auditoria UX de Patrimônio): Visão geral (inicial), Carteira, Rentabilidade, Proventos e resultado. Os ids antigos não mudam.
  patrimonio: [
    { id: 'patrimonio', rotulo: 'Visão geral' },
    { id: 'patrimonio-carteira', rotulo: 'Carteira' },
    { id: 'performance', rotulo: 'Rentabilidade' },
    { id: 'patrimonio-proventos', rotulo: 'Proventos e resultado' },
    // Série mensal jan–dez da renda recebida por tipo (submódulo aditivo; não substitui Proventos e resultado).
    { id: 'patrimonio-fluxo-renda', rotulo: 'Fluxo de Renda' }
  ]
}

/**
 * Payload de navegação entre experiências (Fase 2 — Financeiro mensal
 * drill-down): "mês como contexto" (`Periodo`, Fase 1) segue a navegação
 * até Movimentações, nunca reinterpretado — Financeiro só passa adiante o
 * mesmo `PeriodoIpc` que já recebeu do backend. `categoria` é o mesmo
 * drill-down já existente em Movimentações (`clicarCategoria`), agora
 * também disparável a partir de Financeiro.
 */
export interface NavegacaoPayload {
  periodo?: PeriodoIpc
  categoria?: string
  /** Aureon Insights: texto de busca já aplicado em Movimentações (ex.: a descrição da maior despesa do mês). */
  busca?: string
  /** Configurações: a seção que deve abrir (atalhos de senha, PIN e backup). */
  secaoConfiguracoes?: SecaoConfiguracoes
}

export type SecaoConfiguracoes = 'categorias' | 'senhas' | 'seguranca' | 'backup' | 'regras' | 'geral'

// Ordem de navegação (V1 UX premium — separação Despesas × Patrimônio): Home, Despesas,
// Patrimônio, Adicionar documentos, Pendências. `id: 'movimentacoes'` preservado (nunca renomeado)
// para não quebrar testid/rota já auditados — só o rótulo visível muda para "Despesas".
export const EXPERIENCES: ExperienceDefinition[] = [
  {
    id: 'home',
    label: 'Visão geral',
    placeholder: 'Ainda não há dados para exibir nesta fundação.'
  },
  {
    id: 'adicionar-documentos',
    label: 'Documentos',
    placeholder: 'O fluxo de adicionar documentos ainda não foi implementado.'
  },
  // Financeiro (Fase 2)
  // mês como contexto, Entradas/Saídas/Resultado pelo contrato canônico. Complementa Despesas
  // (nunca substitui) — "Ver movimentações do mês"/clique em categoria continuam levando para lá.
  {
    id: 'financeiro',
    label: 'Entradas e saídas',
    placeholder: 'Financeiro mensal ainda não implementado.',
    navegacaoPrincipal: false,
    grupo: 'movimentacoes'
  },
  {
    id: 'movimentacoes',
    label: 'Despesas',
    placeholder: 'Consulta de movimentações ainda não implementada.'
  },
  {
    id: 'patrimonio',
    label: 'Patrimônio',
    placeholder: 'Consulta de patrimônio ainda não implementada.'
  },
  // Performance (A-FINAL): quatro leituras independentes — Informado (retorno publicado pela fonte),
  // Acumulado (ganho desde o custo), Realizado (operações encerradas), Recebido (proventos). Nunca somadas.
  {
    id: 'performance',
    label: 'Rentabilidade',
    placeholder: 'Performance ainda não implementada.',
    navegacaoPrincipal: false,
    grupo: 'patrimonio'
  },
  // Posições (Carteira) e proventos/resultado realizado ganham abas próprias dentro de Patrimônio.
  {
    id: 'patrimonio-carteira',
    label: 'Carteira',
    placeholder: '',
    navegacaoPrincipal: false,
    grupo: 'patrimonio'
  },
  {
    id: 'patrimonio-proventos',
    label: 'Proventos e resultado',
    placeholder: '',
    navegacaoPrincipal: false,
    grupo: 'patrimonio'
  },
  {
    id: 'patrimonio-fluxo-renda',
    label: 'Fluxo de Renda',
    placeholder: '',
    navegacaoPrincipal: false,
    grupo: 'patrimonio'
  },
  {
    id: 'pendencias',
    label: 'Pendências',
    placeholder: 'Nenhuma decisão humana ainda — fluxo não implementado nesta fundação.'
  },
  // Correção "identidade própria não pode depender de script/terminal" — decisão de produto
  // explícita do usuário: adiciona uma 6ª experiência (Configurações), única exceção às "5
  // experiências aprovadas" originais. Superfície mínima, só identidade própria por enquanto.
  {
    id: 'configuracoes',
    label: 'Configurações',
    placeholder: 'Configurações ainda não implementadas.'
  }
]
