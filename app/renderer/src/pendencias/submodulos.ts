import { DOMINIO_DA_FONTE, NIVEL_DA_FONTE, type DecisoesPendentes, type DominioDecisao, type FonteDecisao, type NivelDecisao } from '../home/useDecisoesPendentes'
import type { DadosPendencias } from './usePendenciasDados'

/**
 * Pendências — Central (UX): organização SÓ de apresentação, em quatro submódulos. Nenhuma regra financeira, contagem ou tipo de pendência novo vive aqui.
 *
 * Existem agora TRÊS eixos independentes sobre as mesmas fontes:
 *  - `DOMINIO_DA_FONTE` (Despesas × Patrimônio) e `NIVEL_DA_FONTE` (Precisa de você × Para conferir) — já existentes, intocados: alimentam gavetas, selo e Home;
 *  - `SUBMODULO_DA_FONTE` (este arquivo): onde a fonte aparece na Central. Mesmo padrão exaustivo: uma fonte nova não compila sem dono.
 * A contagem NUNCA é recalculada aqui: tudo deriva de `comporDecisoes` (via `DadosPendencias.todas`).
 */
export type Submodulo = 'despesas-receitas' | 'patrimonio' | 'documentos'
export type AbaCentral = 'visao-geral' | Submodulo
export const SUBMODULOS: Submodulo[] = ['despesas-receitas', 'patrimonio', 'documentos']
export const ABAS_CENTRAL: AbaCentral[] = ['visao-geral', ...SUBMODULOS]

export const ROTULO_ABA: Record<AbaCentral, string> = {
  'visao-geral': 'Visão geral',
  'despesas-receitas': 'Despesas e Receitas',
  patrimonio: 'Patrimônio',
  documentos: 'Documentos e Revisões'
}
export const DESCRICAO_ABA: Record<Submodulo, string> = {
  'despesas-receitas': 'Classificação de movimentos e conferência de pagamentos de cartão.',
  patrimonio: 'Ativos, titularidade, classificações e fontes patrimoniais.',
  documentos: 'Versão, duplicidade, leitura e mês dos documentos.'
}

/** Decisões sobre o DOCUMENTO (versão, duplicidade, leitura, mês) ficam em Documentos e Revisões; o chip de origem mostra o domínio. */
export const SUBMODULO_DA_FONTE: Record<FonteDecisao, Submodulo> = {
  pixTedMaterial: 'despesas-receitas',
  itens: 'patrimonio', // data de liquidação de receita BTG
  rendaPendenteQualificacao: 'patrimonio',
  ativosSemClassificacao: 'patrimonio',
  fluxosContaBtg: 'patrimonio',
  btg: 'documentos',
  santander: 'documentos',
  itau: 'documentos',
  c6: 'documentos',
  ocr: 'documentos',
  ocrConferir: 'documentos',
  ocrInterrompido: 'documentos',
  revisaoSantander: 'documentos',
  competencia: 'documentos', // Origem Patrimônio (DOMINIO_DA_FONTE)
  documentosRecusados: 'documentos',
  extratosSobrepostos: 'documentos',
  ativosDivergentes: 'patrimonio',
  naturezasPagamento: 'despesas-receitas',
  creditosFaturaAmbiguos: 'despesas-receitas',
  ativosSemTitular: 'patrimonio',
  versoesDocumento: 'documentos'
}

/** Seções "para conferir" que NÃO são decisões contadas (não são `FonteDecisao`). Nunca recebem número. */
export type SecaoForaDaContagem = 'conciliacaoCartao' | 'cartoesNovos' | 'loteCategorizacao' | 'pixSemFinalidade'
export const SECOES_FORA_DA_CONTAGEM: SecaoForaDaContagem[] = ['conciliacaoCartao', 'cartoesNovos', 'loteCategorizacao', 'pixSemFinalidade']
export type IdCartao = FonteDecisao | SecaoForaDaContagem
export const SUBMODULO_DA_SECAO: Record<SecaoForaDaContagem, Submodulo> = {
  conciliacaoCartao: 'despesas-receitas',
  cartoesNovos: 'despesas-receitas',
  loteCategorizacao: 'despesas-receitas',
  pixSemFinalidade: 'despesas-receitas'
}

/** Natureza (filtro): rótulo de apresentação derivado do tipo. Não é tipo de pendência. */
export type NaturezaPendencia = 'classificacao' | 'versao' | 'leitura' | 'data' | 'conciliacao' | 'natureza-movimento'
export const ROTULO_NATUREZA: Record<NaturezaPendencia, string> = {
  classificacao: 'Classificação',
  versao: 'Versão e duplicidade',
  leitura: 'Leitura de documento',
  data: 'Mês e datas',
  conciliacao: 'Conferência de pagamentos',
  'natureza-movimento': 'Natureza do movimento ou renda'
}
export const NATUREZA_DA_FONTE: Record<IdCartao, NaturezaPendencia> = {
  pixTedMaterial: 'classificacao',
  itens: 'data',
  rendaPendenteQualificacao: 'natureza-movimento',
  ativosSemClassificacao: 'classificacao',
  fluxosContaBtg: 'natureza-movimento',
  btg: 'versao',
  santander: 'versao',
  itau: 'versao',
  c6: 'versao',
  ocr: 'leitura',
  ocrConferir: 'leitura',
  ocrInterrompido: 'leitura',
  revisaoSantander: 'leitura',
  competencia: 'data',
  documentosRecusados: 'leitura',
  extratosSobrepostos: 'versao',
  ativosDivergentes: 'data',
  naturezasPagamento: 'natureza-movimento',
  creditosFaturaAmbiguos: 'natureza-movimento',
  ativosSemTitular: 'data',
  versoesDocumento: 'versao',
  conciliacaoCartao: 'conciliacao',
  cartoesNovos: 'classificacao',
  loteCategorizacao: 'classificacao',
  pixSemFinalidade: 'classificacao'
}

const TEXTO_FORA: Record<SecaoForaDaContagem, { titulo: string; resumo: string }> = {
  conciliacaoCartao: { titulo: 'Pagamentos de cartão e faturas', resumo: 'Saídas que podem ser pagamento de fatura. Nada aqui altera Entradas, Saídas ou Resultado.' },
  cartoesNovos: { titulo: 'Cartões novos na fatura Santander', resumo: 'Cartão sem regra definida no mesmo produto de um cartão com regra especial.' },
  loteCategorizacao: { titulo: 'Classificar movimentos em lote', resumo: 'Cada grupo reúne só movimentos idênticos; há prévia e desfazer.' },
  pixSemFinalidade: { titulo: 'PIX e TED sem finalidade, por pessoa', resumo: 'Abaixo do valor material. Não são pendências obrigatórias.' }
}

/** Nome curto da fonte (cartões "decisão registrada" e "não pôde ser lida", que não têm título de contagem). */
export const NOME_DA_FONTE: Record<FonteDecisao, string> = {
  itens: 'Itens a decidir (data de liquidação)',
  btg: 'Extratos BTG — qual vale',
  santander: 'Extratos Santander — qual vale',
  itau: 'Faturas Itaú — resolução',
  c6: 'Fatura C6 — mês e se é a mesma fatura',
  competencia: 'Mês dos documentos',
  ocr: 'Faturas lidas por OCR',
  ocrConferir: 'Faturas lidas por OCR',
  ocrInterrompido: 'Leitura OCR interrompida',
  revisaoSantander: 'Faturas Santander em revisão',
  rendaPendenteQualificacao: 'JCP BTG a confirmar',
  ativosSemClassificacao: 'Ativos sem classificação',
  fluxosContaBtg: 'Movimentos da Conta BTG',
  pixTedMaterial: 'PIX/TED de R$ 5 mil ou mais sem finalidade',
  documentosRecusados: 'Documentos recusados',
  extratosSobrepostos: 'Extratos sobrepostos',
  ativosDivergentes: 'Carteiras divergentes',
  naturezasPagamento: 'Boletos a esclarecer',
  creditosFaturaAmbiguos: 'Créditos de fatura a decidir',
  ativosSemTitular: 'Carteiras sem titular',
  versoesDocumento: 'Versões repetidas'
}

export type EstadoCartao = 'aberta' | 'registrada' | 'erro'

export interface CartaoPendencia {
  id: IdCartao
  submodulo: Submodulo
  dominio: DominioDecisao
  nivel: NivelDecisao
  natureza: NaturezaPendencia
  titulo: string
  resumo: string
  /** Contagem OFICIAL (`comporDecisoes`). `null` = sem número: seção fora da contagem, decisão só registrada ou fonte que não pôde ser lida. */
  quantidade: number | null
  foraDaContagem: boolean
  estado: EstadoCartao
  /** Meses (`AAAA-MM`) que o contrato da fonte expõe. Vazio = a fonte não informa mês. */
  meses: string[]
}

type Entradas = Pick<
  DadosPendencias,
  'todas' | 'resumo' | 'itensErro' | 'vigencia' | 'btg' | 'faturas' | 'faturaC6' | 'ocr' | 'ocrInterrompido' | 'revisaoSantander' | 'rendaPendenteQualificacao' | 'ativosSemClassificacao' | 'fluxosContaBtg' | 'revisaoLote' | 'competencias'
> & { revisaoSantanderAberta: boolean; documentosRecusados?: DadosPendencias['documentosRecusados']; extratosSobrepostos?: DadosPendencias['extratosSobrepostos']; ativosDivergentes?: DadosPendencias['ativosDivergentes']; naturezasPagamento?: DadosPendencias['naturezasPagamento']; creditosFaturaAmbiguos?: DadosPendencias['creditosFaturaAmbiguos']; ativosSemTitular?: DadosPendencias['ativosSemTitular']; versoesDocumento?: DadosPendencias['versoesDocumento'] }

const mm = (n: number) => String(n).padStart(2, '0')

/**
 * Cartões da Central: UM por fonte que tem algo a mostrar — decisão aberta (contagem oficial), decisão já registrada (continua visível para revisão/revogação,
 * como na lista completa), fonte que não pôde ser lida (nunca vira "nenhuma pendência") e, sempre, as quatro seções fora da contagem. Nada é inventado.
 */
export function montarCartoes(e: Entradas): CartaoPendencia[] {
  const cartoes: CartaoPendencia[] = []
  const abertas = new Set<FonteDecisao>()
  const meses: Partial<Record<FonteDecisao, string[]>> = {}
  if (e.vigencia.estado === 'ok') meses.santander = [...new Set(e.vigencia.grupos.map((g) => `${g.ano}-${mm(g.mes)}`))]
  if (e.faturas.estado === 'ok') meses.itau = [...new Set(e.faturas.grupos.map((g) => g.vencimento.slice(0, 7)))]

  for (const d of e.todas.decisoes) {
    abertas.add(d.fonte)
    cartoes.push({
      id: d.fonte,
      submodulo: SUBMODULO_DA_FONTE[d.fonte],
      dominio: DOMINIO_DA_FONTE[d.fonte],
      nivel: d.nivel,
      natureza: NATUREZA_DA_FONTE[d.fonte],
      titulo: d.titulo,
      resumo: d.detalhe,
      quantidade: d.quantidade,
      foraDaContagem: false,
      estado: 'aberta',
      meses: meses[d.fonte] ?? []
    })
  }

  const sem = (fonte: FonteDecisao, estado: 'registrada' | 'erro', resumo: string) => {
    if (abertas.has(fonte)) return
    cartoes.push({
      id: fonte,
      submodulo: SUBMODULO_DA_FONTE[fonte],
      dominio: DOMINIO_DA_FONTE[fonte],
      nivel: NIVEL_DA_FONTE[fonte],
      natureza: NATUREZA_DA_FONTE[fonte],
      titulo: estado === 'erro' ? `${NOME_DA_FONTE[fonte]} — não pôde ser lida` : `${NOME_DA_FONTE[fonte]} — decisões registradas`,
      resumo,
      quantidade: null,
      foraDaContagem: false,
      estado,
      meses: meses[fonte] ?? []
    })
    abertas.add(fonte)
  }
  const REGISTRADA = 'Decisões já registradas continuam visíveis para revisão ou revogação. Nada está pendente aqui.'
  const ERRO = 'Esta fonte não pôde ser lida agora. Isso não significa que não haja decisões: abra para tentar de novo.'

  // fontes com erro de leitura (a contagem as marca como `incompleto`, mas sem cartão a pendência ficaria escondida)
  if (e.itensErro) sem('itens', 'erro', ERRO)
  if (e.vigencia.estado === 'erro') sem('santander', 'erro', ERRO)
  if (e.btg?.estado === 'erro') sem('btg', 'erro', ERRO)
  if (e.faturas.estado === 'erro') sem('itau', 'erro', ERRO)
  if (e.faturaC6.estado === 'erro') sem('c6', 'erro', ERRO)
  if (e.ocr?.estado === 'erro') sem('ocr', 'erro', ERRO)
  if (e.ocrInterrompido?.estado === 'erro') sem('ocrInterrompido', 'erro', ERRO)
  if (e.revisaoSantander?.estado === 'erro') sem('revisaoSantander', 'erro', ERRO)
  if (e.rendaPendenteQualificacao?.estado === 'erro') sem('rendaPendenteQualificacao', 'erro', ERRO)
  if (e.ativosSemClassificacao === 'erro' || e.ativosSemClassificacao?.estado === 'erro') sem('ativosSemClassificacao', 'erro', ERRO)
  if (e.fluxosContaBtg === 'erro' || e.fluxosContaBtg?.estado === 'erro') sem('fluxosContaBtg', 'erro', ERRO)
  if (e.revisaoLote === 'erro' || e.revisaoLote?.estado === 'erro') sem('pixTedMaterial', 'erro', ERRO)
  if (e.competencias === 'erro') sem('competencia', 'erro', ERRO)
  if (e.documentosRecusados?.estado === 'erro') sem('documentosRecusados', 'erro', ERRO)
  if (e.extratosSobrepostos?.estado === 'erro') sem('extratosSobrepostos', 'erro', ERRO)
  if (e.ativosDivergentes?.estado === 'erro') sem('ativosDivergentes', 'erro', ERRO)
  if (e.naturezasPagamento?.estado === 'erro') sem('naturezasPagamento', 'erro', ERRO)
  if (e.creditosFaturaAmbiguos?.estado === 'erro') sem('creditosFaturaAmbiguos', 'erro', ERRO)
  if (e.ativosSemTitular?.estado === 'erro') sem('ativosSemTitular', 'erro', ERRO)
  if (e.versoesDocumento?.estado === 'erro') sem('versoesDocumento', 'erro', ERRO)

  // decisões já registradas (mesmos critérios de "não vazio" da lista completa)
  if (e.vigencia.estado === 'ok' && e.vigencia.grupos.length > 0) sem('santander', 'registrada', REGISTRADA)
  if (e.faturas.estado === 'ok' && (e.faturas.grupos.length > 0 || e.faturas.semResolucao.length > 0 || e.faturas.correspondenciasOcr.length > 0)) sem('itau', 'registrada', REGISTRADA)
  if (e.faturaC6.estado === 'ok' && e.faturaC6.decisoesAtivas.length > 0) sem('c6', 'registrada', REGISTRADA)
  if (e.revisaoSantanderAberta) sem('revisaoSantander', 'registrada', 'Revisão em andamento ou concluída nesta sessão.')
  // A versão escolhida (pela regra ou por você) continua acessível para trocar ou desfazer.
  if (e.versoesDocumento && e.versoesDocumento.estado === 'ok' && e.versoesDocumento.decididos.length > 0) sem('versoesDocumento', 'registrada', 'Há versão em uso escolhida entre arquivos repetidos. Nada está pendente aqui; você pode trocar.')
  if (e.fluxosContaBtg && e.fluxosContaBtg !== 'erro' && e.fluxosContaBtg.estado === 'ok' && e.fluxosContaBtg.resumo.comDecisao > 0) sem('fluxosContaBtg', 'registrada', REGISTRADA)

  for (const s of SECOES_FORA_DA_CONTAGEM) {
    cartoes.push({
      id: s,
      submodulo: SUBMODULO_DA_SECAO[s],
      dominio: 'despesas',
      nivel: 'para-conferir',
      natureza: NATUREZA_DA_FONTE[s],
      titulo: TEXTO_FORA[s].titulo,
      resumo: TEXTO_FORA[s].resumo,
      quantidade: null,
      foraDaContagem: true,
      estado: 'aberta',
      meses: []
    })
  }
  return cartoes.sort((a, b) => ORDEM_NA_TELA.indexOf(a.id) - ORDEM_NA_TELA.indexOf(b.id))
}

/** Ordem estável = a ordem em que a lista completa já mostra as seções (as prioridades existentes não mudam). */
export const ORDEM_NA_TELA: IdCartao[] = [
  'documentosRecusados', 'extratosSobrepostos', 'ativosDivergentes', 'naturezasPagamento', 'creditosFaturaAmbiguos', 'ativosSemTitular', 'versoesDocumento', 'competencia', 'itens', 'santander', 'btg', 'itau', 'c6', 'pixTedMaterial', 'ocrInterrompido', 'ocr',
  'ocrConferir', 'revisaoSantander', 'rendaPendenteQualificacao', 'conciliacaoCartao', 'cartoesNovos', 'loteCategorizacao', 'pixSemFinalidade', 'ativosSemClassificacao', 'fluxosContaBtg'
]

export type FiltroModulo = 'todos' | DominioDecisao
export type FiltroSituacao = 'abertas' | 'precisa' | 'conferir' | 'registradas'
export interface FiltrosCentral {
  modulo: FiltroModulo
  situacao: FiltroSituacao
  natureza: NaturezaPendencia | 'todas'
  mes: string | 'todos'
}
export const FILTROS_PADRAO: FiltrosCentral = { modulo: 'todos', situacao: 'abertas', natureza: 'todas', mes: 'todos' }
export const filtrosAtivos = (f: FiltrosCentral) => f.modulo !== 'todos' || f.situacao !== 'abertas' || f.natureza !== 'todas' || f.mes !== 'todos'

/** ``: o filtro de mês só atua sobre quem expõe mês; os demais ficam de fora (e a tela diz quantos). */
export function passaFiltros(c: CartaoPendencia, f: FiltrosCentral): boolean {
  if (f.modulo !== 'todos' && c.dominio !== f.modulo) return false
  if (f.natureza !== 'todas' && c.natureza !== f.natureza) return false
  if (f.mes !== 'todos' && !c.meses.includes(f.mes)) return false
  if (f.situacao === 'registradas') return c.estado === 'registrada'
  // "Abertas" mostra tudo (as registradas ficam em seção própria); os recortes por nível excluem o que já foi decidido
  if (f.situacao === 'abertas') return true
  if (c.estado === 'registrada') return false
  if (f.situacao === 'precisa') return c.nivel === 'precisa-de-voce'
  if (f.situacao === 'conferir') return c.nivel === 'para-conferir'
  return true
}
export const mesesDisponiveis = (cartoes: CartaoPendencia[]): string[] => [...new Set(cartoes.flatMap((c) => c.meses))].sort().reverse()
export function cartoesSemMes(cartoes: CartaoPendencia[], f: FiltrosCentral): number {
  if (f.mes === 'todos') return 0
  const base = { ...f, mes: 'todos' as const }
  return cartoes.filter((c) => passaFiltros(c, base) && !c.meses.includes(f.mes)).length
}

export interface TotaisNivel {
  precisa: number
  conferir: number
}
/** Contagens por submódulo, domínio e natureza: SOMA das decisões oficiais de `comporDecisoes` (nunca recontadas a partir das telas). */
export function totaisPor<K extends string>(decisoes: DecisoesPendentes['decisoes'], chave: (fonte: FonteDecisao) => K): Record<K, TotaisNivel> {
  const out = {} as Record<K, TotaisNivel>
  for (const d of decisoes) {
    const k = chave(d.fonte)
    const t = (out[k] ??= { precisa: 0, conferir: 0 })
    if (d.nivel === 'precisa-de-voce') t.precisa += d.quantidade
    else t.conferir += d.quantidade
  }
  return out
}
export const totalDe = (t: TotaisNivel | undefined): TotaisNivel => t ?? { precisa: 0, conferir: 0 }

export type EstadoFonte = 'ok' | 'erro' | 'ausente'
/** Status de leitura por fonte (Visão geral). `ausente` = a fonte não existe neste ambiente. */
export function estadoDasFontes(e: Pick<Entradas, 'resumo' | 'itensErro' | 'vigencia' | 'btg' | 'faturas' | 'faturaC6' | 'ocr' | 'ocrInterrompido' | 'revisaoSantander' | 'rendaPendenteQualificacao' | 'ativosSemClassificacao' | 'fluxosContaBtg' | 'revisaoLote' | 'competencias'> & Pick<Entradas, 'documentosRecusados' | 'extratosSobrepostos' | 'ativosDivergentes' | 'naturezasPagamento' | 'creditosFaturaAmbiguos' | 'ativosSemTitular' | 'versoesDocumento'>): Record<FonteDecisao, EstadoFonte> {
  const opc = (v: { estado: string } | 'erro' | undefined): EstadoFonte => (v === undefined ? 'ausente' : v === 'erro' || v.estado === 'erro' ? 'erro' : 'ok')
  return {
    itens: e.itensErro ? 'erro' : 'ok',
    santander: opc(e.vigencia),
    btg: opc(e.btg),
    itau: opc(e.faturas),
    c6: opc(e.faturaC6),
    ocr: opc(e.ocr),
    ocrConferir: opc(e.ocr),
    ocrInterrompido: opc(e.ocrInterrompido),
    revisaoSantander: opc(e.revisaoSantander),
    rendaPendenteQualificacao: opc(e.rendaPendenteQualificacao),
    ativosSemClassificacao: opc(e.ativosSemClassificacao),
    fluxosContaBtg: opc(e.fluxosContaBtg),
    pixTedMaterial: opc(e.revisaoLote),
    competencia: e.competencias === 'erro' ? 'erro' : 'ok',
    documentosRecusados: opc(e.documentosRecusados),
    extratosSobrepostos: opc(e.extratosSobrepostos),
    ativosDivergentes: opc(e.ativosDivergentes),
    naturezasPagamento: opc(e.naturezasPagamento),
    creditosFaturaAmbiguos: opc(e.creditosFaturaAmbiguos),
    ativosSemTitular: opc(e.ativosSemTitular),
    versoesDocumento: opc(e.versoesDocumento)
  }
}

