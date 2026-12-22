import { GAP, type Faixa } from './faixas'

export type Span = number | 'tudo'
export interface CartaoDef {
  id: string
  rotulo: string
  minPx: number
  spanPadrao: Partial<Record<Faixa, Span>>
  spanMax?: Partial<Record<Faixa, Span>>
  prioridade: number
  redimensionavel: boolean
  apartirDe?: Faixa
  alturaEstimada: number
}
export type TelaLayout = 'home/visao-geral' | 'despesas/resumo' | 'patrimonio/visao-geral' | 'patrimonio/proventos'
export interface Catalogo {
  telaId: TelaLayout
  cartoes: CartaoDef[]
  colunasPorFaixa?: Partial<Record<Faixa, number>>
}

export function spanEfetivo(def: CartaoDef, faixa: Faixa, colunas: number, largura: number, preferido?: number): number {
  const minimo = Math.min(colunas, Math.ceil((def.minPx + GAP) / (largura + GAP)))
  const padrao = def.spanPadrao[faixa] ?? minimo
  const maximo = def.spanMax?.[faixa] ?? colunas
  return Math.max(minimo, Math.min(maximo === 'tudo' ? colunas : maximo, colunas,
    (def.redimensionavel ? preferido : undefined) ?? (padrao === 'tudo' ? colunas : padrao)))
}

export function ordemPadrao(catalogo: Catalogo): CartaoDef[] {
  return [...catalogo.cartoes].sort((a, b) => a.prioridade - b.prioridade)
}

function cartao(id: string, rotulo: string, minPx: number, prioridade: number, alturaEstimada: number,
  [F2, F3, F4, F5, F6]: (Span | undefined)[], apartirDe?: Faixa): CartaoDef {
  return { id, rotulo, minPx, prioridade, alturaEstimada, spanPadrao: { F1: 'tudo', F2, F3, F4, F5, F6 }, apartirDe, redimensionavel: true }
}

export const CATALOGO_DESPESAS_RESUMO: Catalogo = {
  telaId: 'despesas/resumo',
  colunasPorFaixa: { F3: 2 },
  cartoes: [
    cartao('financeiro-modulo-mes', 'Números do mês', 720, 10, 500, ['tudo', 'tudo', 2, 2, 4]),
    cartao('financeiro-despesas-categoria', 'Despesas por categoria', 558, 20, 510, [1, 1, 2, 2, 2]),
    cartao('financeiro-serie-mensal', 'Fluxo mensal', 480, 22, 380, [1, 1, 2, 2, 2]),
    cartao('insights-despesas', 'Destaques do mês', 340, 25, 500, [1, 1, 1, 1, 2]),
    cartao('radar', 'Radar financeiro', 340, 28, 190, [undefined, undefined, 1, 1, 2], 'F4'),
    cartao('fluxo-dinheiro', 'Fluxo do dinheiro', 558, 48, 600, [1, 1, 2, 2, 2]),
    cartao('mapa-despesas', 'Mapa de concentração', 558, 50, 380, [1, 1, 2, 2, 2]),
    cartao('financeiro-estabelecimentos', 'Onde mais gastei', 640, 55, 430, ['tudo', 'tudo', 2, 2, 2]),
    cartao('calendario-gastos', 'Calendário de gastos', 700, 60, 620, ['tudo', 1, 2, 2, 2]),
    cartao('financeiro-cartao-sem-detalhe', 'Cartão sem detalhe', 558, 65, 130, [1, 1, 2, 2, 2]),
    cartao('tendencias', 'Tendências', 340, 70, 275, [1, 1, 1, 1, 1]),
    cartao('cobertura', 'Cobertura documental', 340, 75, 185, [1, 1, 1, 1, 2]),
    cartao('financeiro-identificadas-recolhivel', 'Receitas identificadas', 480, 90, 54, [1, 1, 2, 2, 2]),
    cartao('financeiro-outras-recolhivel', 'Outras movimentações', 480, 92, 54, [1, 1, 2, 2, 2]),
    cartao('receitas-manuais', 'Outras receitas (cadastro manual)', 480, 95, 54, [1, 1, 2, 2, 2]),
  ],
}

export const CATALOGO_PATRIMONIO_VISAO: Catalogo = {
  telaId: 'patrimonio/visao-geral',
  colunasPorFaixa: { F3: 2 },
  cartoes: [
    cartao('patrimonio-principal', 'Patrimônio informado', 720, 10, 420, ['tudo', 'tudo', 'tudo', 'tudo', 'tudo']),
    cartao('patrimonio-composicao', 'Composição', 558, 20, 475, [1, 1, 2, 3, 4]),
    cartao('evolucao', 'Evolução do patrimônio', 480, 30, 450, [1, 1, 2, 3, 4]),
    cartao('insights-patrimonio', 'Destaques do patrimônio', 340, 40, 700, ['tudo', 'tudo', 2, 2, 2]),
    cartao('mapa-patrimonio', 'Mapa de concentração', 560, 50, 380, ['tudo', 2, 2, 3, 4]),
    cartao('resumo-anual', 'Resumo anual do patrimônio', 560, 60, 300, ['tudo', 'tudo', 2, 3, 4]),
    cartao('informado-conferencia', 'Informado × conferência', 340, 70, 220, [1, 1, 1, 1, 2]),
    cartao('cobertura-patrimonio', 'Cobertura', 340, 75, 185, [1, 1, 1, 1, 2]),
    cartao('tendencias', 'Tendências', 340, 80, 275, [1, 1, 1, 1, 2]),
    cartao('pat-secao-fontes', 'Fontes e cobertura', 560, 90, 54, ['tudo', 'tudo', 2, 3, 4]),
    cartao('pat-secao-bens', 'Bens declarados', 480, 95, 54, ['tudo', 2, 2, 3, 3]),
  ],
}

export const CATALOGO_PATRIMONIO_PROVENTOS: Catalogo = {
  telaId: 'patrimonio/proventos',
  colunasPorFaixa: { F3: 2 },
  cartoes: [
    cartao('meus-proventos', 'Meus Proventos', 520, 10, 1500, ['tudo', 1, 2, 3, 4]),
    cartao('resultado-realizado', 'Resultado Realizado', 520, 20, 1400, ['tudo', 1, 2, 3, 4]),
    cartao('proventos-a-receber', 'A receber', 480, 30, 400, ['tudo', 'tudo', 2, 2, 3]),
    cartao('rendimentos-ano', 'Rendimentos por tipo e por ano', 640, 40, 460, ['tudo', 'tudo', 4, 4, 5]),
  ],
}
export const CATALOGO_HOME: Catalogo = {
  telaId: 'home/visao-geral',
  colunasPorFaixa: { F3: 2 },
  cartoes: [
    cartao('home-hero-patrimonio', 'Patrimônio', 720, 10, 330, ['tudo', 'tudo', 2, 3, 3]),
    cartao('home-fluxo', 'Fluxo financeiro', 550, 20, 530, ['tudo', 1, 2, 3, 2]),
    cartao('home-composicao', 'Composição do patrimônio', 500, 30, 480, ['tudo', 1, 2, 2, 2]),
    cartao('insights-home', 'Destaques', 340, 40, 435, [1, 1, 1, 1, 1]),
    cartao('home-decisoes', 'Decisões', 440, 50, 305, ['tudo', 1, 2, 2, 3]),
    cartao('radar', 'Radar financeiro', 340, 60, 420, [undefined, undefined, 1, 1, 1], 'F4'),
    cartao('calendario', 'Calendário de gastos', 520, 70, 475, ['tudo', 1, 2, 2, 2]),
    cartao('fluxo-dinheiro', 'Fluxo do dinheiro', 520, 80, 565, ['tudo', 1, 2, 2, 2]),
    cartao('retrospectiva', 'Retrospectiva do mês', 410, 90, 245, [1, 1, 1, 2, 2]),
    cartao('cobertura', 'Cobertura documental', 340, 100, 270, [1, 1, 2, 1, 2]),
    cartao('tendencias', 'Tendências', 340, 110, 290, [1, 1, 1, 1, 1]),
  ],
}

export const CATALOGOS = [CATALOGO_DESPESAS_RESUMO, CATALOGO_PATRIMONIO_VISAO, CATALOGO_PATRIMONIO_PROVENTOS, CATALOGO_HOME]
