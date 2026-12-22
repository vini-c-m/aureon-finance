import type { ExperienceDefinition } from '../experiences'

/**
 * Passos do Tour interativo. Só TEXTO e ALVOS: o tour nunca lê nem grava dado financeiro. Cada passo diz em que tela está e qual elemento destacar; se o alvo não existir
 * (ex.: o mês não tem cartão), o passo aparece centralizado, sem destaque — nunca é pulado em silêncio nem inventa um alvo.
 */
export interface PassoTour {
  id: string
  titulo: string
  texto: string
  tela: ExperienceDefinition['id']
  /** Seletor CSS do alvo; pode ser uma lista (`a, b`) — vale o primeiro que existir. */
  alvo: string
}

export const PASSOS_TOUR: readonly PassoTour[] = [
  { id: 'home', tela: 'home', alvo: '[data-tela="home"]', titulo: 'Home: o panorama do mês', texto: 'Entradas, saídas e resultado são calculados a partir dos documentos que você importou, com a mesma regra em todas as telas. Cada cartão diz de onde o número vem e o que ainda falta.' },
  { id: 'retrospectiva', tela: 'home', alvo: '[data-testid="retrospectiva-mes"]', titulo: 'Retrospectiva do mês', texto: 'Um resumo visual do mês. Enquanto o mês não está completo, ele é chamado de prévia — nunca de fechamento.' },
  { id: 'despesas', tela: 'financeiro', alvo: '[data-testid="app-abas"]', titulo: 'Despesas e movimentações', texto: 'O Resumo do mês mostra as despesas por categoria; Movimentações lista cada lançamento dos seus documentos.' },
  { id: 'calendario', tela: 'financeiro', alvo: '[data-testid="calendario-gastos"]', titulo: 'Calendário de gastos', texto: 'A intensidade mostra as despesas de cada dia. Dia sem lançamento não prova que não houve gasto: o documento pode não cobrir aquele dia. Clique num dia para ver as movimentações.' },
  { id: 'fluxo', tela: 'financeiro', alvo: '[data-testid="fluxo-dinheiro"]', titulo: 'Fluxo do dinheiro', texto: 'Mostra de onde vieram as entradas e como as saídas se distribuem no mês. É um agregado: não liga uma entrada a uma despesa específica.' },
  { id: 'patrimonio', tela: 'patrimonio', alvo: '[data-tela="patrimonio"]', titulo: 'Patrimônio e investimentos', texto: 'As posições vêm dos documentos. O Aureon não estima valor onde não há documento.' },
  { id: 'pendencias', tela: 'pendencias', alvo: '[data-tela="pendencias"]', titulo: 'Central de Pendências', texto: 'Onde você decide o que o Aureon não pode decidir sozinho. Este passeio não toma nenhuma decisão por você.' },
  { id: 'documentos', tela: 'adicionar-documentos', alvo: '[data-tela="adicionar-documentos"]', titulo: 'Documentos e fontes', texto: 'Adicione extratos e faturas aqui. A cobertura por fonte mostra de quais meses o Aureon tem documento.' },
  { id: 'insights', tela: 'home', alvo: '[data-testid="radar"], [data-tela="home"]', titulo: 'Insights, Radar e mapas', texto: 'Insights e Radar apontam o que merece atenção e levam à tela certa. Os mapas interativos ficam em Despesas e Patrimônio.' }
]
