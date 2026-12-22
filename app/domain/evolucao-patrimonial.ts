import { chaveEquivalente, criarUnificador } from './grafias-equivalentes.js'
import { dinheiroDeTextoDecimal } from './dinheiro.js'
import { ativosTemSnapshotsRepetidos, type OrigemPatrimonial } from './resumo-carteira.js'
import { btgTemSobreposicao } from './sobreposicao-btg.js'

/**
 * Evolução do patrimônio ("Evolução Patrimonial" = variação do saldo entre dois pontos
 * misturando mercado + aportes + resgates + proventos SEM decompor; nunca é rentabilidade).
 *
 * Série por FONTE (BTG, XP, Ativos), nunca somando fontes (o gate de dupla contagem segue aberto). Um ponto só existe quando há posição
 * com período RESOLVIDO (evidência interna do documento ou competência declarada pelo usuário). Posição sem período não entra em nenhum
 * mês — é contada à parte, nunca atribuída a um mês por suposição. Mês sem posição é LACUNA: não existe ponto, não há interpolação nem
 * zero. A variação entre dois pontos só existe entre meses de calendário adjacentes, ambos inequívocos e com a mesma cobertura de
 * titulares; do contrário a variação é indisponível com o motivo declarado. Módulo puro.
 */

export interface PosicaoParaEvolucao {
  origem: OrigemPatrimonial
  periodoAno: number | null
  periodoMes: number | null
  /** Titular provado pelo PRÓPRIO documento (hoje só XP); `null` quando o documento não prova. */
  titular: string | null
  documentoFisicoId: string
  /** Conta (HMAC opaco) provada pelo documento; `null` = conta desconhecida (nunca presumida). Só BTG usa. */
  contaId?: string | null
  /** Identidade do ativo dentro do documento (código de negociação, senão nome) — para detectar a MESMA posição em dois documentos. */
  identidadeAtivo?: string
  /** Data-base da posição quando o formato a traz (BTG Fundos, XP); `null` quando não. */
  dataBase?: string | null
  categoria: string | null
  subcategoria: string | null
  saldoBrutoTexto: string
}

export type MotivoSemVariacao = 'primeiro-ponto' | 'mes-anterior-ausente' | 'ambiguo' | 'cobertura-diferente' | 'base-nao-positiva'

export interface CategoriaDoPonto {
  categoria: string | null
  subcategoria: string | null
  centavos: number
}

export interface PontoEvolucao {
  ano: number
  mes: number
  /** `ambiguo`: mais de um documento disputa o mesmo mês sem poder ser somado com segurança → sem total. */
  estado: 'ok' | 'ambiguo'
  totalCentavos: number | null
  quantidadePosicoes: number
  documentos: number
  titulares: string[]
  /** Só BTG: contas (HMAC opaco) com documento no mês, ordenadas; `desconhecida` quando o documento não prova a conta. Nunca exposta por IPC. */
  contas: string[]
  composicaoPorCategoria: CategoriaDoPonto[]
  variacao: { centavos: number; percentual: number } | null
  semVariacao: MotivoSemVariacao | null
}

export interface SerieEvolucao {
  origem: OrigemPatrimonial
  pontos: PontoEvolucao[]
}

export interface EvolucaoPatrimonial {
  series: SerieEvolucao[]
  /** Posições sem período resolvido, por fonte — ficam fora de qualquer mês. */
  semCompetencia: Array<{ origem: OrigemPatrimonial; quantidadePosicoes: number }>
}

const ORIGENS: readonly OrigemPatrimonial[] = ['Ativos', 'XP', 'BTG']
const CONTA_DESCONHECIDA = 'desconhecida'

/**
 * Dois pontos só são comparáveis quando cobrem os mesmos titulares E as mesmas contas BTG. Sem isso, a entrada de uma segunda conta
 * parece valorização (BTG fev→mar). Conta desconhecida em qualquer dos lados: não há prova de mesma cobertura → não compara.
 */
function mesmaCobertura(a: Pick<PontoEvolucao, 'titulares' | 'contas'>, b: Pick<PontoEvolucao, 'titulares' | 'contas'>): boolean {
  if (a.titulares.join('|') !== b.titulares.join('|')) return false
  if (a.contas.includes(CONTA_DESCONHECIDA) || b.contas.includes(CONTA_DESCONHECIDA)) return false
  return a.contas.join('|') === b.contas.join('|')
}
const indiceMes = (ano: number, mes: number) => ano * 12 + (mes - 1)

/**
 * Mais de um documento no mesmo mês é ambíguo: Ativos só soma quando cada documento tem um titular identificado DIFERENTE (mesma
 * regra do Resumo); sem titular, ou o mesmo titular em dois arquivos, são snapshots concorrentes; XP só soma
 * quando cada documento prova um titular DIFERENTE. BTG soma os documentos do mês (capacidades distintas do mesmo formato — mesma regra
 * do Resumo da Carteira) SALVO sobreposição da mesma posição (ver `btgTemSobreposicao`).
 */
function ehAmbiguo(origem: OrigemPatrimonial, posicoes: readonly PosicaoParaEvolucao[]): boolean {
  const porDocumento = new Map<string, Set<string | null>>()
  for (const p of posicoes) {
    const t = porDocumento.get(p.documentoFisicoId) ?? new Set<string | null>()
    t.add(p.titular)
    porDocumento.set(p.documentoFisicoId, t)
  }
  if (porDocumento.size <= 1) return false
  if (origem === 'BTG') return btgTemSobreposicao(posicoes)
  // Ativos: mesma regra do Resumo da Carteira (uma só definição). Dois titulares IDENTIFICADOS em documentos distintos somam; o mesmo titular
  // — ou um documento sem titular comprovado — em dois documentos continua ambíguo (snapshots concorrentes).
  if (origem === 'Ativos') return ativosTemSnapshotsRepetidos(posicoes.map((p) => ({ semDataDeReferencia: false, documentoFisicoId: p.documentoFisicoId, titular: p.titular })))
  // XP: ambíguo se algum titular (ou ausência de titular) aparece em mais de um documento.
  const vistos = new Set<string | null>()
  for (const titulares of porDocumento.values()) {
    for (const t of titulares) {
      if (t === null || vistos.has(t)) return true
      vistos.add(t)
    }
  }
  return false
}

export function calcularEvolucaoPatrimonial(posicoes: readonly PosicaoParaEvolucao[]): EvolucaoPatrimonial {
  const semCompetencia = new Map<OrigemPatrimonial, number>()
  const porFonteMes = new Map<OrigemPatrimonial, Map<number, PosicaoParaEvolucao[]>>()

  for (const p of posicoes) {
    if (p.periodoAno === null || p.periodoMes === null) {
      semCompetencia.set(p.origem, (semCompetencia.get(p.origem) ?? 0) + 1)
      continue
    }
    const meses = porFonteMes.get(p.origem) ?? new Map<number, PosicaoParaEvolucao[]>()
    const chave = indiceMes(p.periodoAno, p.periodoMes)
    const lista = meses.get(chave) ?? []
    lista.push(p)
    meses.set(chave, lista)
    porFonteMes.set(p.origem, meses)
  }

  const series: SerieEvolucao[] = []
  for (const origem of ORIGENS) {
    const meses = porFonteMes.get(origem)
    if (!meses) continue
    const pontos: PontoEvolucao[] = []
    for (const chave of [...meses.keys()].sort((a, b) => a - b)) {
      const lista = meses.get(chave)!
      const ano = Math.floor(chave / 12)
      const mes = (chave % 12) + 1
      const ambiguo = ehAmbiguo(origem, lista)
      const titulares = [...new Set(lista.map((p) => p.titular).filter((t): t is string => t !== null))].sort()
      const documentos = new Set(lista.map((p) => p.documentoFisicoId)).size
      const contas = origem === 'BTG' ? [...new Set(lista.map((p) => p.contaId ?? CONTA_DESCONHECIDA))].sort() : []

      let totalCentavos: number | null = null
      let composicao: CategoriaDoPonto[] = []
      if (!ambiguo) {
        const porCategoria = new Map<string, CategoriaDoPonto>()
        totalCentavos = 0
        const unificar = criarUnificador(lista) // Grafias equivalentes (caixa/acento/espaço, mesma categoria) numó
        for (const p of lista) {
          const centavos = dinheiroDeTextoDecimal(p.saldoBrutoTexto).centavos
          totalCentavos += centavos
          const k = chaveEquivalente(p.categoria, p.subcategoria)
          const acc = porCategoria.get(k) ?? { ...unificar(p.categoria, p.subcategoria), centavos: 0 }
          acc.centavos += centavos
          porCategoria.set(k, acc)
        }
        composicao = [...porCategoria.values()].sort((a, b) => b.centavos - a.centavos)
      }

      const ponto: PontoEvolucao = {
        ano,
        mes,
        estado: ambiguo ? 'ambiguo' : 'ok',
        totalCentavos,
        quantidadePosicoes: lista.length,
        documentos,
        titulares,
        contas,
        composicaoPorCategoria: composicao,
        variacao: null,
        semVariacao: null
      }

      const anterior = pontos[pontos.length - 1]
      if (!anterior) ponto.semVariacao = 'primeiro-ponto'
      else if (indiceMes(anterior.ano, anterior.mes) !== chave - 1) ponto.semVariacao = 'mes-anterior-ausente'
      else if (anterior.estado === 'ambiguo' || ponto.estado === 'ambiguo') ponto.semVariacao = 'ambiguo'
      else if (!mesmaCobertura(anterior, ponto)) ponto.semVariacao = 'cobertura-diferente'
      else if (anterior.totalCentavos === null || ponto.totalCentavos === null || anterior.totalCentavos <= 0) ponto.semVariacao = 'base-nao-positiva'
      else {
        const centavos = ponto.totalCentavos - anterior.totalCentavos
        ponto.variacao = { centavos, percentual: (centavos / anterior.totalCentavos) * 100 }
      }
      pontos.push(ponto)
    }
    series.push({ origem, pontos })
  }

  return {
    series,
    semCompetencia: ORIGENS.filter((o) => semCompetencia.has(o)).map((o) => ({ origem: o, quantidadePosicoes: semCompetencia.get(o)! }))
  }
}

/**
 * Resumo anual do patrimônio (por FONTE, nunca somando fontes). Base temporal: o ENCERRAMENTO de um ano é o ponto de dezembro daquele
 * ano; o crescimento é encerramento(Y) − encerramento(Y−1), ambos dezembros inequívocos e com os mesmos titulares com documento. Nunca
 * soma snapshots mensais, nunca assume zero para mês/ano sem dado e nunca troca dezembro por "o último mês disponível" para calcular
 * crescimento — esse último mês só é informado como referência parcial. É variação do SALDO (mercado + aportes + resgates + proventos),
 * NÃO é rentabilidade. Módulo puro.
 */
export type MotivoSemCrescimentoAnual =
  | 'encerramento-indisponivel'
  | 'ano-anterior-sem-encerramento'
  | 'ambiguo'
  | 'cobertura-diferente'
  | 'base-nao-positiva'

export interface ResumoAnoPatrimonial {
  ano: number
  /** Dezembro com total inequívoco; `null` quando ausente ou ambíguo. */
  encerramentoCentavos: number | null
  /** `fechado`: dezembro presente · `ambiguo`: dezembro disputado · `sem-dezembro`: ano sem dezembro (em curso ou documento ausente). */
  encerramento: 'fechado' | 'ambiguo' | 'sem-dezembro'
  /** Último mês do ano com posição (referência parcial; nunca base de crescimento). */
  ultimoMesComPosicao: number
  mesesComPosicao: number
  crescimento: { centavos: number; percentual: number } | null
  semCrescimento: MotivoSemCrescimentoAnual | null
}

export interface ResumoAnualFonte {
  origem: OrigemPatrimonial
  anos: ResumoAnoPatrimonial[]
}

export function resumirAnosPatrimonio(evolucao: EvolucaoPatrimonial): ResumoAnualFonte[] {
  return evolucao.series.map((serie) => {
    const dezembro = new Map<number, PontoEvolucao>()
    const porAno = new Map<number, PontoEvolucao[]>()
    for (const p of serie.pontos) {
      const lista = porAno.get(p.ano) ?? []
      lista.push(p)
      porAno.set(p.ano, lista)
      if (p.mes === 12) dezembro.set(p.ano, p)
    }
    const anos: ResumoAnoPatrimonial[] = [...porAno.keys()]
      .sort((a, b) => a - b)
      .map((ano) => {
        const pontos = porAno.get(ano)!
        const dez = dezembro.get(ano)
        const encerramento: ResumoAnoPatrimonial['encerramento'] = !dez ? 'sem-dezembro' : dez.estado === 'ambiguo' ? 'ambiguo' : 'fechado'
        const resumo: ResumoAnoPatrimonial = {
          ano,
          encerramentoCentavos: encerramento === 'fechado' ? dez!.totalCentavos : null,
          encerramento,
          ultimoMesComPosicao: Math.max(...pontos.map((p) => p.mes)),
          mesesComPosicao: pontos.length,
          crescimento: null,
          semCrescimento: null
        }
        const anterior = dezembro.get(ano - 1)
        if (encerramento !== 'fechado') resumo.semCrescimento = encerramento === 'ambiguo' ? 'ambiguo' : 'encerramento-indisponivel'
        else if (!anterior) resumo.semCrescimento = 'ano-anterior-sem-encerramento'
        else if (anterior.estado === 'ambiguo') resumo.semCrescimento = 'ambiguo'
        else if (!mesmaCobertura(anterior, dez!)) resumo.semCrescimento = 'cobertura-diferente'
        else if (anterior.totalCentavos === null || dez!.totalCentavos === null || anterior.totalCentavos <= 0) resumo.semCrescimento = 'base-nao-positiva'
        else {
          const centavos = dez!.totalCentavos - anterior.totalCentavos
          resumo.crescimento = { centavos, percentual: (centavos / anterior.totalCentavos) * 100 }
        }
        return resumo
      })
    return { origem: serie.origem, anos }
  })
}
