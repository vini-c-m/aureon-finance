import { createHash } from 'node:crypto'
import { ehTipoEconomicoValido, type TipoEconomico } from './classificacao.js'
import { determinarFluxoFinanceiro, resumirFluxoFinanceiro } from './fluxo-financeiro.js'
import { normalizarPalavraChave } from './taxonomia.js'
import { ehCreditoContaSalario } from './conta-salario.js'

/**
 * Revisão em lote da classificação (Pacote 2B) — domínio puro. Agrupa SOMENTE movimentos comprovadamente equivalentes: mesma origem,
 * mesmo sentido (pelo contrato canônico de fluxo) e MESMO texto normalizado completo (descrição + contraparte). Nunca por semelhança,
 * nunca por valor. Movimento já resolvido, ou com decisão humana (`manual`), nunca entra em grupo: decisão humana é absoluta.
 */

export const NATUREZAS_SEM_CATEGORIA: readonly TipoEconomico[] = ['PagamentoFatura', 'Estorno', 'TransferenciaInterna', 'AporteInvestimento', 'ResgateInvestimento']
export const META_RESOLVIDAS = 0.8

export type SentidoGrupo = 'saida' | 'entrada' | 'indefinido'

export interface LinhaParaGrupo {
  id: number
  /** Documento de origem (opaco para o domínio): só para o renderer poder mostrar de onde veio cada movimento. */
  documentoFisicoId?: string
  origemTipo: string
  dataBruta: string
  centavos: number
  texto: string
  categoria: string | null
  subcategoria: string | null
  tipoEconomico: string | null
  origemClassificacao: 'manual' | 'regra' | null
  versaoClassificacao: number
  /**
   * Classificada AUTOMATICAMENTE só pelo tipo de movimentação (categoria de apresentação de PIX/TED/boleto, último recurso): a categoria é visível, mas NÃO prova a finalidade.
   * Não conta como resolvida, não alimenta sugestão e continua entrando em grupo para a pessoa decidir a finalidade.
   */
  soPeloTipo?: boolean
  /**
   * Marcada como "Finalidade não identificada" (PIX/TED desconhecido abaixo da materialidade): NÃO é pendência obrigatória, não conta como resolvida e segue consultável e reclassificável.
   * Entra em grupo só no escopo 'sem-finalidade'.
   */
  semFinalidade?: boolean
}

export function estaResolvida(l: Pick<LinhaParaGrupo, 'categoria' | 'tipoEconomico' | 'soPeloTipo'>): boolean {
  return (l.categoria !== null && l.soPeloTipo !== true) || (l.tipoEconomico !== null && (NATUREZAS_SEM_CATEGORIA as readonly string[]).includes(l.tipoEconomico))
}

export function sentidoDe(l: Pick<LinhaParaGrupo, 'origemTipo' | 'centavos' | 'tipoEconomico'> & { subcategoria?: string | null }): SentidoGrupo {
  const t = ehTipoEconomicoValido(l.tipoEconomico) ? l.tipoEconomico : null
  const f = determinarFluxoFinanceiro(l.origemTipo, l.centavos, t, l.subcategoria ?? null)
  return f.tipo === 'saida' ? 'saida' : f.tipo === 'entrada' ? 'entrada' : 'indefinido'
}

/** 'obrigatorias': o que exige decisão; 'sem-finalidade': PIX/TED desconhecidos abaixo da materialidade, reclassificáveis por contraparte quando a pessoa quiser. */
export type EscopoGrupo = 'obrigatorias' | 'sem-finalidade'

export interface GrupoRevisao {
  /** Estável entre leituras (hash da chave); opaco. */
  ref: string
  escopo: EscopoGrupo
  origemTipo: string
  sentido: SentidoGrupo
  /** Texto completo observado (contraparte inclusa) — necessário para a decisão humana; só no DTO da revisão. */
  rotulo: string
  membros: LinhaParaGrupo[]
  totalCentavos: number
  /** Texto possivelmente cortado pelo emissor (largura máxima do campo): a contraparte não é inteiramente comprovada. */
  possivelmenteTruncado: boolean
  /** Crédito de conta-salário (ver `conta-salario.ts`): pode ser salário OU transferência da sua conta-salário — a decisão é do usuário. */
  creditoContaSalario: boolean
  /**
   * Seguro para UMA decisão em bloco: o texto é inteiro (contraparte comprovada), o sentido é conhecido e a natureza do crédito não é ambígua. Grupo NÃO seguro
   * (nome cortado pelo emissor, conta-salário, sentido indefinido) não é descartado: a decisão passa a ser conferida movimento a movimento.
   */
  seguroParaLote: boolean
  impressao: string
}

/** Um grupo é seguro para decisão em bloco quando nada nele deixa a identidade ou a natureza em dúvida. */
export function grupoEhSeguro(g: Pick<GrupoRevisao, 'sentido' | 'possivelmenteTruncado' | 'creditoContaSalario'>): boolean {
  return g.sentido !== 'indefinido' && !g.possivelmenteTruncado && !g.creditoContaSalario
}

/** Santander corta a coluna "complemento" sempre em 25 caracteres (comprovado pelo formato — ver `estrutura.ts` do Santander). */
const LARGURA_TRUNCAMENTO_SANTANDER = 25

function possivelmenteTruncado(origemTipo: string, rotulo: string): boolean {
  if (origemTipo !== 'lancamento-santander') return false
  const partes = rotulo.trim().split(/\s+/)
  // "pix enviado <contraparte>" / "ted recebida <contraparte>": a contraparte vem depois das duas primeiras palavras.
  if (!/^(pix|ted)$/i.test(partes[0] ?? '')) return false
  return partes.slice(2).join(' ').length >= LARGURA_TRUNCAMENTO_SANTANDER
}

const hash = (x: string, n: number) => createHash('sha256').update(x).digest('hex').slice(0, n)

export function montarGrupos(linhas: readonly LinhaParaGrupo[], escopo: EscopoGrupo = 'obrigatorias'): GrupoRevisao[] {
  const porChave = new Map<string, { origemTipo: string; sentido: SentidoGrupo; rotulo: string; membros: LinhaParaGrupo[] }>()
  for (const l of linhas) {
    if (estaResolvida(l) || l.origemClassificacao === 'manual') continue
    if ((l.semFinalidade === true) !== (escopo === 'sem-finalidade')) continue
    const texto = normalizarPalavraChave(l.texto)
    if (texto === '') continue
    const sentido = sentidoDe(l)
    // o mesmo nome pode ter PIX pequenos (sem finalidade) e um material (obrigatório): grupos distintos, refs distintos
    const chave = `${escopo === 'sem-finalidade' ? 'sf|' : ''}${l.origemTipo}|${sentido}|${texto}`
    const g = porChave.get(chave) ?? { origemTipo: l.origemTipo, sentido, rotulo: l.texto.trim().replace(/\s+/g, ' '), membros: [] }
    g.membros.push(l)
    porChave.set(chave, g)
  }
  const grupos: GrupoRevisao[] = []
  for (const [chave, g] of porChave) {
    const membros = [...g.membros].sort((a, b) => a.dataBruta.localeCompare(b.dataBruta) || a.id - b.id)
    const truncado = possivelmenteTruncado(g.origemTipo, g.rotulo)
    const contaSalario = membros.length > 0 && membros.every((m) => ehCreditoContaSalario(g.origemTipo, m.texto, m.centavos))
    grupos.push({
      ref: `g${hash(chave, 12)}`,
      escopo,
      origemTipo: g.origemTipo,
      sentido: g.sentido,
      rotulo: g.rotulo,
      membros,
      totalCentavos: membros.reduce((s, m) => s + Math.abs(m.centavos), 0),
      possivelmenteTruncado: truncado,
      creditoContaSalario: contaSalario,
      seguroParaLote: grupoEhSeguro({ sentido: g.sentido, possivelmenteTruncado: truncado, creditoContaSalario: contaSalario }),
      impressao: hash(JSON.stringify([chave, membros.map((m) => [m.id, m.versaoClassificacao, m.centavos])]), 32)
    })
  }
  // Prioridade = IMPACTO NA COBERTURA: o grupo que resolve mais movimentos com uma decisão vem primeiro; desempate por grupo seguro e por ref (determinístico).
  // O VALOR financeiro nunca entra na ordem: ele diz quanto dinheiro passou, não quanta decisão a pessoa economiza.
  return grupos.sort((a, b) => b.membros.length - a.membros.length || Number(b.seguroParaLote) - Number(a.seguroParaLote) || a.ref.localeCompare(b.ref))
}

export interface ResumoMeta {
  total: number
  /** Com FINALIDADE identificada (categoria que não é só de apresentação do tipo de movimentação). */
  comCategoria: number
  /** Classificadas só pelo tipo de movimentação (PIX/TED/boleto sem finalidade): visíveis, mas ainda pendentes. */
  soPeloTipo: number
  /** PIX/TED marcados "Finalidade não identificada": fora das pendências obrigatórias, mas nunca contados como resolvidos. */
  semFinalidade: number
  resolvidas: number
  /** Pendências OBRIGATÓRIAS (não resolvidas e fora de "Finalidade não identificada"). */
  pendentes: number
  /** Pendentes que NÃO estão em nenhum grupo (decisão humana anterior sem categoria, ou texto vazio). */
  foraDeGrupo: number
  metaResolvidas: number
  faltam: number
  /** Menor número de decisões de grupo (maiores primeiro) para atingir a meta; `null` se mesmo decidindo todos os grupos não chega. */
  decisoesEstimadas: number | null
  movimentosEmGrupos: number
}

export function resumirMeta(linhas: readonly LinhaParaGrupo[], grupos: readonly GrupoRevisao[]): ResumoMeta {
  const total = linhas.length
  const resolvidas = linhas.filter(estaResolvida).length
  const semFinalidade = linhas.filter((l) => l.semFinalidade === true && !estaResolvida(l)).length
  const metaResolvidas = Math.ceil(META_RESOLVIDAS * total)
  const faltam = Math.max(0, metaResolvidas - resolvidas)
  let acc = 0
  let decisoes: number | null = faltam === 0 ? 0 : null
  if (faltam > 0) {
    for (let i = 0; i < grupos.length; i++) {
      acc += grupos[i]!.membros.length
      if (acc >= faltam) {
        decisoes = i + 1
        break
      }
    }
  }
  const emGrupos = grupos.reduce((s, g) => s + g.membros.length, 0)
  return {
    total,
    comCategoria: linhas.filter((l) => l.categoria !== null && l.soPeloTipo !== true).length,
    soPeloTipo: linhas.filter((l) => l.soPeloTipo === true && !estaResolvida(l) && l.semFinalidade !== true).length,
    semFinalidade,
    resolvidas,
    pendentes: total - resolvidas - semFinalidade,
    foraDeGrupo: total - resolvidas - semFinalidade - emGrupos,
    metaResolvidas,
    faltam,
    decisoesEstimadas: decisoes,
    movimentosEmGrupos: emGrupos
  }
}

export interface AlvoLote {
  categoria: string | null
  subcategoria: string | null
  tipoEconomico: TipoEconomico | null
}

export type MotivoAlvoInvalidoLote = 'vazio' | 'tipo-invalido' | 'natureza-com-categoria' | 'categoria-incompleta' | 'fora-da-taxonomia' | 'sentido-incompativel'

/** Valida a decisão humana contra a taxonomia efetiva e o sentido do grupo. Nada inventado: categoria só se existir exatamente na taxonomia. */
export function validarAlvoLote(
  alvo: { categoria: string | null; subcategoria: string | null; tipoEconomico: string | null },
  sentido: SentidoGrupo,
  taxonomia: ReadonlyArray<{ categoria: string; subcategoria: string }>,
  /** Compra de terceiros só existe na correção por fatura; no lote por grupo continua inválida. */
  permiteTerceiros = false
): { valido: true; alvo: AlvoLote } | { valido: false; motivo: MotivoAlvoInvalidoLote } {
  const tipo = alvo.tipoEconomico
  if (tipo !== null && !ehTipoEconomicoValido(tipo)) return { valido: false, motivo: 'tipo-invalido' }
  if (tipo === 'CompraTerceiros') {
    if (!permiteTerceiros) return { valido: false, motivo: 'tipo-invalido' }
    if (sentido !== 'saida') return { valido: false, motivo: 'sentido-incompativel' }
    if ((alvo.categoria === null) !== (alvo.subcategoria === null)) return { valido: false, motivo: 'categoria-incompleta' }
    if (alvo.categoria !== null && !taxonomia.some((t) => t.categoria === alvo.categoria && t.subcategoria === alvo.subcategoria)) return { valido: false, motivo: 'fora-da-taxonomia' }
    return { valido: true, alvo: { categoria: alvo.categoria, subcategoria: alvo.subcategoria, tipoEconomico: tipo } }
  }
  const temCategoria = alvo.categoria !== null || alvo.subcategoria !== null
  if (tipo === null && !temCategoria) return { valido: false, motivo: 'vazio' }
  if (tipo !== null && (NATUREZAS_SEM_CATEGORIA as readonly string[]).includes(tipo)) {
    if (temCategoria) return { valido: false, motivo: 'natureza-com-categoria' }
    if ((tipo === 'PagamentoFatura' || tipo === 'AporteInvestimento') && sentido !== 'saida') return { valido: false, motivo: 'sentido-incompativel' }
    if (tipo === 'ResgateInvestimento' && sentido !== 'entrada') return { valido: false, motivo: 'sentido-incompativel' }
    return { valido: true, alvo: { categoria: null, subcategoria: null, tipoEconomico: tipo } }
  }
  if (alvo.categoria === null || alvo.subcategoria === null) return { valido: false, motivo: 'categoria-incompleta' }
  if (!taxonomia.some((t) => t.categoria === alvo.categoria && t.subcategoria === alvo.subcategoria)) return { valido: false, motivo: 'fora-da-taxonomia' }
  if (tipo === 'Despesa' && sentido !== 'saida') return { valido: false, motivo: 'sentido-incompativel' }
  if (tipo === 'Receita' && sentido !== 'entrada') return { valido: false, motivo: 'sentido-incompativel' }
  return { valido: true, alvo: { categoria: alvo.categoria, subcategoria: alvo.subcategoria, tipoEconomico: tipo as TipoEconomico | null } }
}

export interface ImpactoFluxo {
  entradasAntesCentavos: number
  saidasAntesCentavos: number
  entradasDepoisCentavos: number
  saidasDepoisCentavos: number
  mudaFluxo: boolean
}

/** Efeito da decisão nas Entradas/Saídas dos movimentos escolhidos, pelo MESMO contrato canônico de fluxo. Categoria sozinha nunca muda o fluxo; a natureza pode. */
export function calcularImpactoFluxo(membros: ReadonlyArray<Pick<LinhaParaGrupo, 'origemTipo' | 'centavos' | 'tipoEconomico'> & { subcategoria?: string | null }>, tipoNovo: TipoEconomico | null): ImpactoFluxo {
  const paraTipo = (t: string | null): TipoEconomico | null => (ehTipoEconomicoValido(t) ? t : null)
  const antes = resumirFluxoFinanceiro(membros.map((m) => ({ origemTipo: m.origemTipo, centavos: m.centavos, tipoEconomico: paraTipo(m.tipoEconomico), subcategoria: m.subcategoria ?? null })))
  const depois = resumirFluxoFinanceiro(membros.map((m) => ({ origemTipo: m.origemTipo, centavos: m.centavos, tipoEconomico: tipoNovo ?? paraTipo(m.tipoEconomico), subcategoria: tipoNovo ? null : (m.subcategoria ?? null) })))
  return {
    entradasAntesCentavos: antes.entradasCentavos,
    saidasAntesCentavos: antes.saidasCentavos,
    entradasDepoisCentavos: depois.entradasCentavos,
    saidasDepoisCentavos: depois.saidasCentavos,
    mudaFluxo: antes.entradasCentavos !== depois.entradasCentavos || antes.saidasCentavos !== depois.saidasCentavos
  }
}

export interface SugestaoGrupo {
  categoria: string
  subcategoria: string
  baseadaEm: number
}

/**
 * Sugestão a partir do que JÁ foi classificado (regra do usuário ou decisão humana) para o MESMO texto completo e o MESMO sentido, em
 * qualquer origem. Só vale quando todos os movimentos classificados concordam em um único destino; divergência = sem sugestão. Nunca é aplicada
 * sozinha: só pré-seleciona a escolha que o usuário ainda confirma.
 */
export function sugestoesPorTexto(linhas: readonly LinhaParaGrupo[]): Map<string, SugestaoGrupo | null> {
  const mapa = new Map<string, SugestaoGrupo | null>()
  for (const l of linhas) {
    if (l.categoria === null || l.subcategoria === null || l.soPeloTipo === true) continue // categoria de apresentação não é decisão sobre a finalidade
    const texto = normalizarPalavraChave(l.texto)
    if (texto === '') continue
    const chave = `${sentidoDe(l)}|${texto}`
    const atual = mapa.get(chave)
    if (atual === undefined) mapa.set(chave, { categoria: l.categoria, subcategoria: l.subcategoria, baseadaEm: 1 })
    else if (atual === null) continue
    else if (atual.categoria === l.categoria && atual.subcategoria === l.subcategoria) atual.baseadaEm++
    else mapa.set(chave, null)
  }
  return mapa
}

export const chaveSugestao = (sentido: SentidoGrupo, rotulo: string): string => `${sentido}|${normalizarPalavraChave(rotulo)}`
