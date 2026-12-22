/**
 * Leitura "Informado" da página Performance: retorno PUBLICADO pelo BTG,
 * agrupado por conta + competência. Nada aqui calcula retorno — só reúne o
 * que os documentos declararam e detecta DIVERGÊNCIA entre emissões do mesmo
 * (conta, período). Divergência não tem vencedor automático: o valor
 * definitivo fica `null` até existir regra aprovada de precedência.
 */

export interface JanelaRetorno {
  fundo: number | null
  benchmark: number | null
}

export interface ValoresFundoInformado {
  mes: JanelaRetorno
  ano: JanelaRetorno
  dozeMeses: JanelaRetorno
  posicao: {
    saldoAnterior: number | null
    variacaoNominal: number
    saldoLiquido: number
    dataReferencia: string
  } | null
  aplicacoesLiquidas: number | null
  resgatesLiquidos: number | null
}

export interface FundoDocumentoInformado extends ValoresFundoInformado {
  nomeFundo: string
  benchmark: string | null
}

export interface DocumentoRetornoInformado {
  documentoFisicoId: string
  contaId: string
  contaMascarada: string
  periodoInicio: string
  periodoFim: string
  emitidoEm: string
  fundos: FundoDocumentoInformado[]
}

export interface EmissaoInformada {
  documentoFisicoId: string
  emitidoEm: string
}

export interface FundoInformadoAgrupado {
  nomeFundo: string
  benchmark: string | null
  /** `true` quando emissões do mesmo (conta, período) divergem para este fundo (valores diferentes OU presença só em parte delas). */
  divergente: boolean
  /** Valores definitivos (emissão mais recente) — `null` quando divergente: nenhuma emissão vence automaticamente. */
  valores: ValoresFundoInformado | null
  /** Só quando divergente: o que cada emissão declarou (`null` = fundo ausente naquela emissão), na ordem de `emissoes`. */
  porEmissao: Array<ValoresFundoInformado | null>
}

export interface GrupoRetornoInformado {
  contaId: string
  contaMascarada: string
  competencia: string
  periodoInicio: string
  periodoFim: string
  /** Emissões em ordem crescente de emissão. */
  emissoes: EmissaoInformada[]
  fundos: FundoInformadoAgrupado[]
}

function chaveNome(nome: string): string {
  return nome.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
}

function valores(f: FundoDocumentoInformado): ValoresFundoInformado {
  return {
    mes: f.mes,
    ano: f.ano,
    dozeMeses: f.dozeMeses,
    posicao: f.posicao,
    aplicacoesLiquidas: f.aplicacoesLiquidas,
    resgatesLiquidos: f.resgatesLiquidos
  }
}

function iguais(a: ValoresFundoInformado, b: ValoresFundoInformado): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function agruparRetornoInformado(documentos: readonly DocumentoRetornoInformado[]): GrupoRetornoInformado[] {
  const grupos = new Map<string, DocumentoRetornoInformado[]>()
  for (const d of documentos) {
    const chave = `${d.contaId}|${d.periodoInicio}|${d.periodoFim}`
    const lista = grupos.get(chave)
    if (lista) lista.push(d)
    else grupos.set(chave, [d])
  }

  const resultado: GrupoRetornoInformado[] = []
  for (const docs of grupos.values()) {
    const ordenados = [...docs].sort((a, b) => a.emitidoEm.localeCompare(b.emitidoEm) || a.documentoFisicoId.localeCompare(b.documentoFisicoId))
    const maisRecente = ordenados[ordenados.length - 1]!

    const nomesOrdenados: string[] = []
    const vistos = new Set<string>()
    for (const d of [maisRecente, ...ordenados]) {
      for (const f of d.fundos) {
        const k = chaveNome(f.nomeFundo)
        if (!vistos.has(k)) {
          vistos.add(k)
          nomesOrdenados.push(k)
        }
      }
    }

    const fundos: FundoInformadoAgrupado[] = nomesOrdenados.map((k) => {
      const porEmissao = ordenados.map((d) => d.fundos.find((f) => chaveNome(f.nomeFundo) === k) ?? null)
      const referencia = porEmissao[porEmissao.length - 1] ?? porEmissao.find((f) => f !== null)!
      const presentes = porEmissao.filter((f): f is FundoDocumentoInformado => f !== null)
      const divergente =
        presentes.length !== porEmissao.length || presentes.some((f) => !iguais(valores(f), valores(presentes[0]!))) || new Set(presentes.map((f) => f.benchmark)).size > 1
      const base = referencia ?? presentes[0]!
      return {
        nomeFundo: base.nomeFundo,
        benchmark: base.benchmark,
        divergente,
        valores: divergente ? null : valores(base),
        porEmissao: divergente ? porEmissao.map((f) => (f ? valores(f) : null)) : []
      }
    })

    resultado.push({
      contaId: maisRecente.contaId,
      contaMascarada: maisRecente.contaMascarada,
      competencia: maisRecente.periodoFim.slice(0, 7),
      periodoInicio: maisRecente.periodoInicio,
      periodoFim: maisRecente.periodoFim,
      emissoes: ordenados.map((d) => ({ documentoFisicoId: d.documentoFisicoId, emitidoEm: d.emitidoEm })),
      fundos
    })
  }

  return resultado.sort(
    (a, b) => b.competencia.localeCompare(a.competencia) || a.contaId.localeCompare(b.contaId)
  )
}
