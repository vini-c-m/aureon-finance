import { chaveEquivalente, criarUnificador } from './grafias-equivalentes.js'
import { dinheiroDeTextoDecimal } from './dinheiro.js'
import { btgTemSobreposicao } from './sobreposicao-btg.js'

/**
 * Resumo da Carteira mensal (Fase 5
 * ponto 1) — agregação SEMPRE dentro de uma única fonte (BTG, XP ou
 * Ativos), nunca cruzando fontes. O gate de dupla contagem entre "Ativos"
 * e "BTG"/"XP" permanece ABERTO (evidência real: mesma quantidade e mesmo
 * saldoBruto/valorAtual, ao centavo, para CPFE3/GRND3/ODPV3/POMO3/SMTO3
 * entre BTG Ações e "Ativos", titular A Mar-2026) — por isso não existe aqui
 * nenhuma função de "patrimônio total consolidado"; cada função abaixo
 * soma exclusivamente as posições da MESMA origem já resolvida por
 * `origemDeOrigemTipo`.
 *
 * Dentro de uma única origem, somar é seguro: BTG Ações/Renda Fixa/Fundos
 * são capacidades estruturalmente distintas do mesmo documento (nenhum
 * ticker repetido entre elas); XP e "Ativos" já são listas planas de
 * posições distintas dentro do próprio documento.
 */

export type OrigemPatrimonial = 'BTG' | 'XP' | 'Ativos'

/** Nunca usa marca/instituição comprovada por conteúdo (`app/domain/instituicao.ts` continua retornando `null` para todas) — é só o agrupamento por FORMATO já conhecido deterministicamente por `origemTipo`, rotulado para a UI como "origem". */
export function origemDeOrigemTipo(origemTipo: string): OrigemPatrimonial | null {
  switch (origemTipo) {
    case 'posicao-btg':
    case 'posicao-btg-renda-fixa':
    case 'posicao-btg-fundos':
      return 'BTG'
    case 'posicao-xp':
      return 'XP'
    case 'posicao-ativos':
      return 'Ativos'
    default:
      return null
  }
}

/**
 * Fonte CANÔNICA ÚNICA dos formatos sem nenhuma evidência de data por
 * posição (`resolverPeriodoEntidade` sempre devolve `null` para estes três)
 * — usada tanto por `origemTipoSemDataDeReferencia` abaixo (Resumo da
 * Carteira, Fase 5) quanto por `app/persistence/repositorio-competencia.ts`
 * (elegibilidade para competência declarada
 * §auditoria pós-implementação). As duas perguntas são o MESMO fato de
 * domínio visto de dois ângulos — nunca duas listas hardcoded que possam
 * divergir. Auditoria pós-Fase-5 explicitamente proibiu ampliar este
 * conjunto nesta correção; qualquer mudança aqui precisa de decisão humana
 * nova, registrada.
 */
export const ORIGENS_TIPO_SEM_DATA_DE_REFERENCIA = ['posicao-btg', 'posicao-btg-renda-fixa', 'posicao-ativos'] as const

/**
 * `true` quando este `origemTipo` nunca tem evidência de data por posição —
 * essas posições devem aparecer independentemente do mês selecionado (mesmo
 * princípio já testado em `tests/integration/btg-renda-fixa-fundos.test.ts`:
 * "Renda Fixa nunca aparece filtrado por mês... continua visível sem filtro
 * de mês — ausência de período não é ausência de dado"), nunca escondidas
 * atrás de um mês que não podem provar.
 */
export function origemTipoSemDataDeReferencia(origemTipo: string): boolean {
  return (ORIGENS_TIPO_SEM_DATA_DE_REFERENCIA as readonly string[]).includes(origemTipo)
}

export interface PosicaoParaResumo {
  id: number
  ativo: string
  codigoAtivo: string | null
  categoria: string | null
  subcategoria: string | null
  /** Já formatado (`formatarDinheiro`) — decimal exato, nunca `number` fracionário. */
  saldoBrutoTexto: string
  /** `true` quando o formato de origem nunca tem data-base por posição (`origemTipoSemDataDeReferencia`) — usado para detectar ambiguidade temporal (múltiplos snapshots sem data coexistindo). */
  semDataDeReferencia: boolean
  /** Documento físico de origem — usado só para contar snapshots distintos entre posições sem data-base, nunca exposto por IPC. */
  documentoFisicoId: string
  /** Só BTG, para detectar sobreposição documental (`sobreposicao-btg.ts`): conta provada pelo documento (HMAC opaco) — `null`/ausente = desconhecida. Nunca exposta. */
  contaId?: string | null
  /** Só BTG: identidade do ativo (código ou nome normalizado) para comparar a MESMA posição entre documentos. */
  identidadeAtivo?: string
  /** Só BTG: data-base da posição quando o formato a traz (Fundos). */
  dataBase?: string | null
  /** Titular observado no documento OU declarado pelo usuário; `null`/ausente = sem titular comprovado. */
  titular?: string | null
}

export interface AtivoResumoCarteira {
  id: number
  ativo: string
  codigoAtivo: string | null
  categoria: string | null
  subcategoria: string | null
  centavos: number
  /** Percentual DENTRO desta fonte apenas — nunca do patrimônio total consolidado (gate aberto). */
  percentualDentroDaFonte: number
}

export interface CategoriaResumoCarteira {
  /** `null` = "Sem classificação identificada" — nunca omitido do agregado, sempre participa do total da fonte. */
  categoria: string | null
  subcategoria: string | null
  centavos: number
  quantidade: number
  percentualDentroDaFonte: number
}

export interface ResumoFonte {
  origem: OrigemPatrimonial
  /** `false` quando não há nenhuma posição confirmada nesta fonte, no escopo aplicável — ausência declarada, nunca total R$0,00 fabricado. */
  temCobertura: boolean
  totalCentavos: number | null
  quantidadePosicoes: number
  quantidadeSemClassificacao: number
  composicaoPorCategoria: CategoriaResumoCarteira[]
  composicaoPorAtivo: AtivoResumoCarteira[]
  /**
   * `true` quando esta fonte mistura posições de MAIS DE UM documento físico distinto entre as
   * que não têm data-base por posição (`semDataDeReferencia`) — ex.: "Ativos Fev" e "Ativos Mar"
   * confirmados no mesmo banco, nenhum dos dois com evidência de a qual mês pertence. Sinal de
   * que `totalCentavos`/`quantidadePosicoes` desta fonte acumulam múltiplos snapshots sobrepostos
   *  — nunca resolvido escolhendo um deles nem invented um mês; só
   * declarado explicitamente para a camada de aplicação decidir (ex.: nunca usar esta fonte como
   * base do patrimônio total consolidado enquanto ambíguo).
   */
  ambiguidadeTemporal: boolean
  /**
   * `true` (só BTG) quando a MESMA posição (ativo + data-base) aparece em mais de um documento sem que os documentos provem contas
   * distintas (`sobreposicao-btg.ts`, a mesma regra da Evolução Patrimonial). Então NÃO há subtotal, composição nem percentual válidos:
   * `totalCentavos` é `null` e as composições ficam vazias; nenhuma emissão é escolhida. `quantidadePosicoes` segue sendo a contagem real.
   */
  sobreposicaoDocumental: boolean
  /**
   * `true` (só Ativos): mais de um snapshot DATADO (competência já resolvida) do MESMO titular — ou de documentos sem titular
   * comprovado, que não se pode provar distintos — coexiste no recorte. Somá-los contaria a mesma carteira duas vezes (
   * pendente: reimportar substitui ou vira histórico?). Então `totalCentavos` é `null` e não há composição; nenhum snapshot é escolhido.
   */
  snapshotsRepetidos: boolean
}

/** Snapshots Ativos DATADOS (competência resolvida) de um mesmo titular — ou sem titular comprovado — em documentos distintos. */
export function ativosTemSnapshotsRepetidos(posicoes: ReadonlyArray<Pick<PosicaoParaResumo, 'semDataDeReferencia' | 'documentoFisicoId' | 'titular'>>): boolean {
  const docsPorTitular = new Map<string, Set<string>>()
  for (const p of posicoes) {
    if (p.semDataDeReferencia) continue
    const k = p.titular ?? '\u0000sem-titular'
    docsPorTitular.set(k, (docsPorTitular.get(k) ?? new Set<string>()).add(p.documentoFisicoId))
  }
  return [...docsPorTitular.values()].some((docs) => docs.size > 1)
}

/**
 * Calcula o resumo de UMA fonte a partir das posições JÁ FILTRADAS por
 * origem (e, quando aplicável, por mês) pelo chamador — esta função nunca
 * decide QUAIS posições entram, só agrega o que recebe. `composicaoPorAtivo`
 * nunca agrupa por nome de ativo entre posições distintas (`id` diferente)
 * — cada posição observada permanece sua própria linha, mesmo principío já
 * usado pela UI existente de Patrimônio (nunca somar Titulares
 * silenciosamente quando a fonte não prova titularidade, ex.: BTG).
 */
export function calcularResumoFonte(origem: OrigemPatrimonial, posicoes: readonly PosicaoParaResumo[]): ResumoFonte {
  const documentosSemData = new Set(posicoes.filter((p) => p.semDataDeReferencia).map((p) => p.documentoFisicoId))
  const ambiguidadeTemporal = documentosSemData.size > 1
  const snapshotsRepetidos = origem === 'Ativos' && ativosTemSnapshotsRepetidos(posicoes)

  if (posicoes.length === 0) {
    return {
      origem,
      temCobertura: false,
      totalCentavos: null,
      quantidadePosicoes: 0,
      quantidadeSemClassificacao: 0,
      composicaoPorCategoria: [],
      composicaoPorAtivo: [],
      ambiguidadeTemporal,
      sobreposicaoDocumental: false,
      snapshotsRepetidos: false
    }
  }

  if (snapshotsRepetidos) {
    return {
      origem,
      temCobertura: true,
      totalCentavos: null,
      quantidadePosicoes: posicoes.length,
      quantidadeSemClassificacao: 0,
      composicaoPorCategoria: [],
      composicaoPorAtivo: [],
      ambiguidadeTemporal,
      sobreposicaoDocumental: false,
      snapshotsRepetidos: true
    }
  }

  if (origem === 'BTG' && btgTemSobreposicao(posicoes)) {
    // Mesma posição em mais de um documento sem prova de contas distintas: nenhum subtotal/composição válido e nenhuma emissão escolhida.
    return {
      origem,
      temCobertura: true,
      totalCentavos: null,
      quantidadePosicoes: posicoes.length,
      quantidadeSemClassificacao: 0,
      composicaoPorCategoria: [],
      composicaoPorAtivo: [],
      ambiguidadeTemporal,
      sobreposicaoDocumental: true,
      snapshotsRepetidos: false
    }
  }

  const centavosPorId = new Map<number, number>()
  let totalCentavos = 0
  for (const p of posicoes) {
    const centavos = dinheiroDeTextoDecimal(p.saldoBrutoTexto).centavos
    centavosPorId.set(p.id, centavos)
    totalCentavos += centavos
  }

  const porCategoria = new Map<string, { categoria: string | null; subcategoria: string | null; centavos: number; quantidade: number }>()
  // Grafias equivalentes (só caixa/acento/espaço, mesma categoria) viram UMA fatia, com a grafia mais usada; o total não muda
  const unificar = criarUnificador(posicoes)
  for (const p of posicoes) {
    const chave = chaveEquivalente(p.categoria, p.subcategoria)
    const acc = porCategoria.get(chave) ?? { ...unificar(p.categoria, p.subcategoria), centavos: 0, quantidade: 0 }
    acc.centavos += centavosPorId.get(p.id)!
    acc.quantidade += 1
    porCategoria.set(chave, acc)
  }

  const composicaoPorCategoria: CategoriaResumoCarteira[] = [...porCategoria.values()]
    .map((c) => ({ ...c, percentualDentroDaFonte: totalCentavos === 0 ? 0 : (c.centavos / totalCentavos) * 100 }))
    .sort((a, b) => b.centavos - a.centavos)

  const composicaoPorAtivo: AtivoResumoCarteira[] = posicoes
    .map((p) => {
      const centavos = centavosPorId.get(p.id)!
      return {
        id: p.id,
        ativo: p.ativo,
        codigoAtivo: p.codigoAtivo,
        categoria: p.categoria,
        subcategoria: p.subcategoria,
        centavos,
        percentualDentroDaFonte: totalCentavos === 0 ? 0 : (centavos / totalCentavos) * 100
      }
    })
    .sort((a, b) => b.centavos - a.centavos)

  return {
    origem,
    temCobertura: true,
    totalCentavos,
    quantidadePosicoes: posicoes.length,
    quantidadeSemClassificacao: posicoes.filter((p) => p.categoria === null).length,
    composicaoPorCategoria,
    composicaoPorAtivo,
    ambiguidadeTemporal,
    sobreposicaoDocumental: false,
    snapshotsRepetidos: false
  }
}

/**
 *  (confirmação do usuário
 * "a planilha Ativos é um consolidado"): evidência real prova cobertura
 * de 100% dos códigos de BTG Ações dentro de "Ativos" (mesmo código,
 * mesmo mês/titular, valor idêntico ou próximo ao centavo na maioria dos
 * casos) — BTG Ações está PROVADAMENTE subsumido por "Ativos" sempre que
 * "Ativos" está presente. Por isso, qualquer lista combinada de posições
 * (nunca as fontes isoladas do Resumo da Carteira, que continuam exibindo
 * cada uma seu próprio total sem depender desta função) precisa excluir
 * `posicao-btg` (Ações) quando `posicao-ativos` também estiver presente,
 * para não contar a mesma posição duas vezes.
 *
 * Deliberadamente NÃO exclui `posicao-btg-renda-fixa`/`posicao-btg-fundos`
 * nem `posicao-xp`: a mesma auditoria NÃO encontrou correspondência de
 * valor confiável entre essas capacidades e "Ativos" (categorias com nome
 * parecido, ex. "Debênture incentivada"/"Fundo Multimercado", mas valores
 * que não batem) — evidência insuficiente para afirmar duplicação
 * ("ambiguidade material → decisão humana explícita"; nunca
 * somar/nunca inventar na dúvida). Continuam visíveis, nunca escondidas.
 */
export function excluirBtgAcoesQuandoAtivosPresente<T extends { origemTipo: string }>(posicoes: readonly T[]): T[] {
  const temAtivos = posicoes.some((p) => p.origemTipo === 'posicao-ativos')
  if (!temAtivos) return [...posicoes]
  return posicoes.filter((p) => p.origemTipo !== 'posicao-btg')
}

/**
 * De que MÊS é a posição Ativos que compõe o patrimônio informado. A nota antiga ("não necessariamente do mês selecionado… o formato não tem data") era verdadeira
 * antes; hoje o mês é identificado pela posição XP do mesmo titular (ou declarado pela pessoa). Só vale `mes-do-documento` quando TODAS as posições Ativos incluídas têm mês
 * resolvido e igual ao pedido; qualquer outra situação (sem mês, outro mês, nenhuma posição) continua `sem-data`, onde o texto antigo segue verdadeiro. Leitura pura: não decide nada.
 */
export type ReferenciaPatrimonio =
  | { tipo: 'mes-do-documento'; periodo: { ano: number; mes: number }; origem: 'identificada-pelo-xp' | 'declarada-por-voce' | 'misto'; titulares: string[] }
  | { tipo: 'sem-data' }

export function calcularReferenciaPatrimonio(
  ativos: ReadonlyArray<{ documentoFisicoId: string; titular: string | null; periodoAno: number | null; periodoMes: number | null; semDataDeReferencia: boolean }>,
  periodo: { ano: number; mes: number },
  origemPorDocumento: ReadonlyMap<string, 'identificada-pelo-xp' | 'pessoa'>
): ReferenciaPatrimonio {
  if (ativos.length === 0) return { tipo: 'sem-data' }
  if (ativos.some((p) => p.semDataDeReferencia || p.periodoAno !== periodo.ano || p.periodoMes !== periodo.mes)) return { tipo: 'sem-data' }
  const origens = new Set([...new Set(ativos.map((p) => p.documentoFisicoId))].map((d) => origemPorDocumento.get(d) ?? 'pessoa'))
  const origem = origens.size > 1 ? 'misto' : origens.has('identificada-pelo-xp') ? 'identificada-pelo-xp' : 'declarada-por-voce'
  const titulares = [...new Set(ativos.map((p) => p.titular).filter((t): t is string => t !== null))].sort()
  return { tipo: 'mes-do-documento', periodo: { ano: periodo.ano, mes: periodo.mes }, origem, titulares }
}
