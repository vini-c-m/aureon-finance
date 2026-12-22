import { ABAS_DO_GRUPO, EXPERIENCES, type ExperienceDefinition } from '../experiences'

export type DestinoNavegacao = ExperienceDefinition['id']
const SINONIMOS: Record<DestinoNavegacao, readonly string[]> = {
  home: ['início', 'home', 'panorama'],
  'adicionar-documentos': ['adicionar documentos', 'extratos', 'faturas', 'importar'],
  financeiro: ['despesas', 'receitas', 'entradas e saídas', 'financeiro', 'balanço do mês'],
  movimentacoes: ['lançamentos', 'transações', 'lista', 'a classificar'],
  patrimonio: ['composição', 'evolução patrimonial', 'investimentos'],
  'patrimonio-carteira': ['posições', 'ativos', 'minhas carteiras'],
  performance: ['performance', 'retorno informado', 'ganho sobre custo'],
  'patrimonio-proventos': ['proventos', 'dividendos', 'recebimentos', 'resultado realizado'],
  'patrimonio-fluxo-renda': ['renda anual', 'rendimentos', 'renda recebida'],
  pendencias: ['decisões', 'precisa de você', 'revisão'],
  configuracoes: ['configuração', 'preferências', 'ajustes', 'segurança']
}

/** `chave` identifica a opção (a mesma tela pode ter mais de uma entrada); `alvo` = testid do cartão para o qual a tela rola depois de abrir. */
export interface OpcaoNavegacao { id: DestinoNavegacao; chave: string; modulo: string; nome: string; sinonimos: readonly string[]; alvo?: string }

/** Só nomes públicos de telas: nenhum dado da base nem comando com efeito. */
export const CATALOGO_NAVEGACAO: readonly OpcaoNavegacao[] = EXPERIENCES
  .filter((e) => e.navegacaoPrincipal !== false)
  .flatMap((e): OpcaoNavegacao[] => {
    const abas = e.id === 'movimentacoes' || e.id === 'patrimonio' ? ABAS_DO_GRUPO[e.id] : null
    return abas
      ? abas.map((aba) => ({ id: aba.id, chave: aba.id, modulo: e.label, nome: aba.rotulo, sinonimos: SINONIMOS[aba.id] }))
      : [{ id: e.id, chave: e.id, modulo: e.id === 'home' ? 'Início' : e.label, nome: e.label, sinonimos: SINONIMOS[e.id] }]
  })
  // O Calendário de gastos é um cartão do Resumo do mês de Despesas — a entrada abre a tela e rola até ele
  .concat([{ id: 'financeiro' as DestinoNavegacao, chave: 'financeiro:calendario', modulo: 'Despesas', nome: 'Calendário de gastos', sinonimos: ['calendário', 'gastos por dia', 'dias'], alvo: 'calendario-gastos' }])

export function normalizarBusca(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR').trim().replace(/\s+/g, ' ')
}

export function pesquisarDestinos(busca: string): readonly OpcaoNavegacao[] {
  const consulta = normalizarBusca(busca)
  if (!consulta) return CATALOGO_NAVEGACAO
  const termos = consulta.split(' ')
  return CATALOGO_NAVEGACAO.map((opcao, ordem) => {
    const nome = normalizarBusca(opcao.nome)
    const contexto = normalizarBusca(`${opcao.modulo} ${opcao.nome}`)
    const campos = [contexto, ...opcao.sinonimos.map(normalizarBusca)]
    const corresponde = termos.every((t) => campos.some((c) => c.includes(t)))
    const prioridade = nome === consulta ? 0 : nome.startsWith(consulta) ? 1 : termos.every((t) => contexto.includes(t)) ? 2 : 3
    return { opcao, ordem, corresponde, prioridade }
  }).filter((r) => r.corresponde).sort((a, b) => a.prioridade - b.prioridade || a.ordem - b.ordem).map((r) => r.opcao)
}
