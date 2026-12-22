/**
 * Conferência das opções entre duas fontes independentes — domínio puro, só LEITURA. O BTG ("Posição > Opções") e a planilha Ativos (tipo "Opção")
 * descrevem as mesmas séries com valores de datas diferentes. Aqui só se PAREIA: nada é somado, classificado ou presumido.
 *
 * Par = mesmo titular COMPROVADO + mesmo mês COMPROVADO + mesmo código de série E concordância de tipo (Call/Put), de posição (vendida/comprada) e de quantidade. Código igual com
 * qualquer um desses discordando é divergência qualitativa e NÃO pareia. Sem titular ou mês comprovado em um dos lados, não há par (nunca "o provável"). Duas linhas do mesmo lado
 * com a mesma chave são ambíguas e não pareiam.
 */
export interface OpcaoAtivos {
  id: number
  titular: string | null
  ano: number | null
  mes: number | null
  /** Código como a planilha traz (pode terminar em " (vendido)"). */
  codigo: string
  tipo: string | null
  quantidade: number | null
  /** "Vendido" quando a planilha declara a operação. */
  operacao: string | null
  valorCentavos: number
}

export interface OpcaoBtg {
  id: number
  titular: string | null
  ano: number | null
  mes: number | null
  codigo: string
  tipo: string
  posicao: string
  quantidade: number
  /** Valor de mercado do documento, com o sinal dele (vendida = negativo), em centavos. */
  valorMercadoCentavos: number
}

export type MotivoSemParAtivos = 'titular-ou-mes-nao-comprovado' | 'sem-documento-btg-no-mes' | 'codigo-ausente-no-btg-do-mes' | 'ambiguo'
export type MotivoSemParBtg = 'titular-ou-mes-nao-comprovado' | 'sem-ativos-no-mes' | 'codigo-ausente-nos-ativos-do-mes' | 'ambiguo'

export interface ParOpcao {
  ativosId: number
  btgId: number
  /** Ativos − BTG, em centavos (as duas fontes valorizam em datas e critérios diferentes; é divergência a informar, não erro). */
  diferencaValorCentavos: number
}

export interface DivergenciaQualitativa {
  ativosId: number
  btgId: number
  campos: Array<'tipo' | 'posicao' | 'quantidade'>
}

export interface ResultadoPareamentoOpcoes {
  pares: ParOpcao[]
  divergenciasQualitativas: DivergenciaQualitativa[]
  ativosSemPar: Array<{ id: number; motivo: MotivoSemParAtivos }>
  btgSemPar: Array<{ id: number; motivo: MotivoSemParBtg }>
}

export function chaveDaSerie(codigo: string): string {
  return codigo.replace(/\s*\(vendido\)\s*$/i, '').replace(/\s+/g, '').toUpperCase()
}

const tipoNormalizado = (t: string | null): string | null => (t === null ? null : t.trim().toUpperCase())

export function parearOpcoes(ativos: readonly OpcaoAtivos[], btg: readonly OpcaoBtg[]): ResultadoPareamentoOpcoes {
  const comprovado = <T extends { titular: string | null; ano: number | null; mes: number | null }>(x: T): boolean => x.titular !== null && x.ano !== null && x.mes !== null
  const escopo = (x: { titular: string | null; ano: number | null; mes: number | null }): string => `${x.titular}|${x.ano}-${x.mes}`
  const chave = (x: { titular: string | null; ano: number | null; mes: number | null; codigo: string }): string => `${escopo(x)}|${chaveDaSerie(x.codigo)}`

  const contar = (xs: readonly { titular: string | null; ano: number | null; mes: number | null; codigo: string }[]) => {
    const m = new Map<string, number>()
    for (const x of xs) if (comprovado(x)) m.set(chave(x), (m.get(chave(x)) ?? 0) + 1)
    return m
  }
  const nAtivos = contar(ativos)
  const nBtg = contar(btg)
  const btgPorChave = new Map(btg.filter(comprovado).map((b) => [chave(b), b]))
  const ativosPorChave = new Map(ativos.filter(comprovado).map((a) => [chave(a), a]))
  const escoposBtg = new Set(btg.filter(comprovado).map(escopo))
  const escoposAtivos = new Set(ativos.filter(comprovado).map(escopo))

  const r: ResultadoPareamentoOpcoes = { pares: [], divergenciasQualitativas: [], ativosSemPar: [], btgSemPar: [] }
  const usadosBtg = new Set<number>()

  for (const a of ativos) {
    if (!comprovado(a)) {
      r.ativosSemPar.push({ id: a.id, motivo: 'titular-ou-mes-nao-comprovado' })
      continue
    }
    const k = chave(a)
    if ((nAtivos.get(k) ?? 0) > 1 || (nBtg.get(k) ?? 0) > 1) {
      r.ativosSemPar.push({ id: a.id, motivo: 'ambiguo' })
      continue
    }
    const b = btgPorChave.get(k)
    if (b === undefined) {
      r.ativosSemPar.push({ id: a.id, motivo: escoposBtg.has(escopo(a)) ? 'codigo-ausente-no-btg-do-mes' : 'sem-documento-btg-no-mes' })
      continue
    }
    const campos: DivergenciaQualitativa['campos'] = []
    if (tipoNormalizado(a.tipo) !== tipoNormalizado(b.tipo)) campos.push('tipo')
    const vendidaAtivos = a.operacao !== null ? /^vendid/i.test(a.operacao) : a.quantidade !== null ? a.quantidade < 0 : null
    if (vendidaAtivos === null || vendidaAtivos !== /^vendid/i.test(b.posicao)) campos.push('posicao')
    if (a.quantidade === null || a.quantidade !== b.quantidade) campos.push('quantidade')
    if (campos.length > 0) {
      r.divergenciasQualitativas.push({ ativosId: a.id, btgId: b.id, campos })
      usadosBtg.add(b.id)
      continue
    }
    usadosBtg.add(b.id)
    r.pares.push({ ativosId: a.id, btgId: b.id, diferencaValorCentavos: a.valorCentavos - b.valorMercadoCentavos })
  }

  for (const b of btg) {
    if (usadosBtg.has(b.id)) continue
    if (!comprovado(b)) r.btgSemPar.push({ id: b.id, motivo: 'titular-ou-mes-nao-comprovado' })
    else if ((nAtivos.get(chave(b)) ?? 0) > 1 || (nBtg.get(chave(b)) ?? 0) > 1) r.btgSemPar.push({ id: b.id, motivo: 'ambiguo' })
    else if (!ativosPorChave.has(chave(b))) r.btgSemPar.push({ id: b.id, motivo: escoposAtivos.has(escopo(b)) ? 'codigo-ausente-nos-ativos-do-mes' : 'sem-ativos-no-mes' })
  }
  return r
}
