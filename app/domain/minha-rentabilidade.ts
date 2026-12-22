import type { GrupoRetornoInformado } from './retorno-informado.js'

/**
 * Minha Rentabilidade. Escopo ÚNICO e declarado: Fundos do BTG, onde o documento traz
 * saldo anterior, saldo líquido, retorno publicado do mês e movimentações. Nenhuma outra fonte do corpus separa aporte/resgate de
 * compra/venda, então Renda Fixa, Ações, XP e "Ativos" NÃO têm rentabilidade calculável — a ausência é declarada, nunca estimada.
 *
 * Regra de prova (nada de suposição): o retorno do mês de um fundo é (saldo líquido − saldo anterior) / saldo anterior SOMENTE quando
 *  1. o mês não teve fluxo declarado (aplicações/resgates nulos ou zero) — sem datas de fluxo não há base de capital correta; e
 *  2. o resultado CONFERE com o retorno publicado pelo BTG para o mesmo fundo e mês (tolerância: meia casa do arredondamento
 *     publicado). Se não confere, existe fluxo, imposto provisionado ou outra causa que o documento não explica → indisponível.
 * Nunca se usa a posição atual para inventar histórico, nem se confunde variação de saldo com rentabilidade. A carteira do mês só tem
 * valor quando TODOS os fundos do documento são calculáveis; senão fica indisponível (cobertura parcial não vira número). Módulo puro.
 */

export type MotivoIndisponivel =
  | 'emissoes-divergentes'
  | 'sem-posicao'
  | 'sem-saldo-inicial'
  | 'saldo-inicial-nao-positivo'
  | 'sem-retorno-publicado'
  | 'fluxo-no-mes'
  | 'nao-confere-com-publicado'
  | 'fundo-do-mes-anterior-ausente'

export type FundoCalculado =
  | { nomeFundo: string; estado: 'calculada'; saldoInicialCentavos: number; saldoFinalCentavos: number; percentual: number; publicado: number }
  | { nomeFundo: string; estado: 'indisponivel'; motivo: MotivoIndisponivel }

export type MesRentabilidade =
  | {
      competencia: string
      estado: 'calculada'
      saldoInicialCentavos: number
      saldoFinalCentavos: number
      ganhoCentavos: number
      percentual: number
      fundos: FundoCalculado[]
    }
  | { competencia: string; estado: 'indisponivel'; fundos: FundoCalculado[]; motivos: Array<{ motivo: MotivoIndisponivel | 'sem-fundos'; quantidade: number }> }

export interface AcumuladoNoAno {
  desde: string
  ate: string
  meses: number
  percentual: number
  /** `true` só quando a cadeia contínua começa em janeiro; senão é "desde o primeiro mês contínuo disponível". */
  inicioEmJaneiro: boolean
}

export interface ContaRentabilidade {
  contaId: string
  contaMascarada: string
  meses: Array<MesRentabilidade & { acumuladoNoAno: AcumuladoNoAno | null }>
}

/** Meia casa do arredondamento de 2 casas do retorno publicado (+ folga de ponto flutuante). */
export const TOLERANCIA_PUBLICADO = 0.005 + 1e-6

const centavos = (valor: number) => Math.round(valor * 100)
const indiceCompetencia = (c: string) => {
  const [ano, mes] = c.split('-')
  return Number(ano) * 12 + Number(mes) - 1
}
const chaveNome = (n: string) => n.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()

function calcularFundo(f: GrupoRetornoInformado['fundos'][number]): FundoCalculado {
  const nomeFundo = f.nomeFundo
  if (f.divergente || !f.valores) return { nomeFundo, estado: 'indisponivel', motivo: 'emissoes-divergentes' }
  const v = f.valores
  if (!v.posicao) return { nomeFundo, estado: 'indisponivel', motivo: 'sem-posicao' }
  if (v.posicao.saldoAnterior === null) return { nomeFundo, estado: 'indisponivel', motivo: 'sem-saldo-inicial' }
  const inicial = centavos(v.posicao.saldoAnterior)
  if (inicial <= 0) return { nomeFundo, estado: 'indisponivel', motivo: 'saldo-inicial-nao-positivo' }
  if (v.mes.fundo === null) return { nomeFundo, estado: 'indisponivel', motivo: 'sem-retorno-publicado' }
  if ((v.aplicacoesLiquidas ?? 0) !== 0 || (v.resgatesLiquidos ?? 0) !== 0) return { nomeFundo, estado: 'indisponivel', motivo: 'fluxo-no-mes' }
  const final = centavos(v.posicao.saldoLiquido)
  const percentual = ((final - inicial) / inicial) * 100
  if (Math.abs(percentual - v.mes.fundo) > TOLERANCIA_PUBLICADO) return { nomeFundo, estado: 'indisponivel', motivo: 'nao-confere-com-publicado' }
  return { nomeFundo, estado: 'calculada', saldoInicialCentavos: inicial, saldoFinalCentavos: final, percentual, publicado: v.mes.fundo }
}

function calcularMes(grupo: GrupoRetornoInformado, anterior: GrupoRetornoInformado | undefined): MesRentabilidade {
  const fundos = grupo.fundos.map(calcularFundo)
  // Fundo que existia com saldo no mês anterior e sumiu deste documento: o ganho dele (ou o resgate total) ficou de fora.
  if (anterior) {
    const atuais = new Set(grupo.fundos.map((f) => chaveNome(f.nomeFundo)))
    for (const f of anterior.fundos) {
      const saldo = f.valores?.posicao?.saldoLiquido
      if (saldo !== undefined && saldo > 0 && !atuais.has(chaveNome(f.nomeFundo))) {
        fundos.push({ nomeFundo: f.nomeFundo, estado: 'indisponivel', motivo: 'fundo-do-mes-anterior-ausente' })
      }
    }
  }
  const calculados = fundos.filter((f): f is Extract<FundoCalculado, { estado: 'calculada' }> => f.estado === 'calculada')
  if (fundos.length === 0 || calculados.length !== fundos.length) {
    const contagem = new Map<MotivoIndisponivel | 'sem-fundos', number>()
    if (fundos.length === 0) contagem.set('sem-fundos', 1)
    for (const f of fundos) if (f.estado === 'indisponivel') contagem.set(f.motivo, (contagem.get(f.motivo) ?? 0) + 1)
    return { competencia: grupo.competencia, estado: 'indisponivel', fundos, motivos: [...contagem].map(([motivo, quantidade]) => ({ motivo, quantidade })) }
  }
  const inicial = calculados.reduce((s, f) => s + f.saldoInicialCentavos, 0)
  const final = calculados.reduce((s, f) => s + f.saldoFinalCentavos, 0)
  return {
    competencia: grupo.competencia,
    estado: 'calculada',
    saldoInicialCentavos: inicial,
    saldoFinalCentavos: final,
    ganhoCentavos: final - inicial,
    percentual: ((final - inicial) / inicial) * 100,
    fundos
  }
}

/** Encadeia (1+r) dos meses calculados e CONTÍGUOS que terminam em `indice`, dentro do mesmo ano. Qualquer lacuna ou mês indisponível interrompe a cadeia. */
function acumular(meses: readonly MesRentabilidade[], indice: number): AcumuladoNoAno | null {
  const porIndice = new Map(meses.map((m) => [indiceCompetencia(m.competencia), m]))
  const ano = Math.floor(indice / 12)
  let fator = 1
  let n = 0
  let desde = indice
  for (let i = indice; Math.floor(i / 12) === ano; i--) {
    const m = porIndice.get(i)
    if (!m || m.estado !== 'calculada') break
    fator *= 1 + m.percentual / 100
    n += 1
    desde = i
  }
  if (n === 0) return null
  const rot = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`
  return { desde: rot(desde), ate: rot(indice), meses: n, percentual: (fator - 1) * 100, inicioEmJaneiro: desde % 12 === 0 }
}

export function calcularMinhaRentabilidade(grupos: readonly GrupoRetornoInformado[]): ContaRentabilidade[] {
  const porConta = new Map<string, GrupoRetornoInformado[]>()
  for (const g of grupos) porConta.set(g.contaId, [...(porConta.get(g.contaId) ?? []), g])

  return [...porConta.values()].map((lista) => {
    const ordenados = [...lista].sort((a, b) => a.competencia.localeCompare(b.competencia))
    const mesesBase = ordenados.map((g, i) => {
      const anterior = i > 0 && indiceCompetencia(ordenados[i - 1]!.competencia) === indiceCompetencia(g.competencia) - 1 ? ordenados[i - 1] : undefined
      return calcularMes(g, anterior)
    })
    return {
      contaId: ordenados[0]!.contaId,
      contaMascarada: ordenados[ordenados.length - 1]!.contaMascarada,
      meses: mesesBase.map((m) => ({ ...m, acumuladoNoAno: m.estado === 'calculada' ? acumular(mesesBase, indiceCompetencia(m.competencia)) : null }))
    }
  })
}
