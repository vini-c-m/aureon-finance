import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarContasDosDocumentosBtg } from '../persistence/repositorio-conta-documento-btg.js'
import { calcularCoberturaBtg, naturezaDoMercado, type FonteLeituraBtg } from '../domain/cobertura-btg.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import type { CoberturaBtgDocumentoIpc, ColunaAnteriorSumarioBtgIpc } from './ipc-contract.js'

/**
 * Cobertura documental do BTG por documento: Sumário impresso × o que foi efetivamente lido. Lê os registros extraídos do processamento MAIS RECENTE de cada capacidade de cada
 * documento. Não decide competência, titular nem soma entre documentos. A NATUREZA de cada mercado é dita (posição, fluxo a liquidar, saldo) e o resultado acumulado do aluguel aparece como
 * componente próprio de Renda Variável: nada disso vira patrimônio.
 */
const TIPO_PARA_FONTE: Readonly<Record<string, FonteLeituraBtg>> = {
  'btg-posicao-acoes': 'renda-variavel',
  'btg-posicao-renda-fixa': 'renda-fixa',
  'btg-posicao-fundos': 'fundos',
  'btg-posicao-previdencia': 'previdencia',
  'btg-posicao-opcoes': 'derivativos',
  'btg-transito-lancamento': 'transito',
  'btg-saldo-conta-corrente': 'conta-corrente',
  'btg-aluguel-resultado': 'renda-variavel'
}
const TIPOS_LIDOS = ['btg-sumario', 'btg-sumario-completo', ...Object.keys(TIPO_PARA_FONTE)]
const centavos = (v: number): number => Math.round(v * 100)
const fmt = (c: number) => formatarDinheiro({ centavos: c })

interface SumarioCompleto {
  datas: string[]
  mercados: { mercado: string; porData: Record<string, { saldoBruto: number }> }[]
  totais: Record<string, { bruto: number }>
}

interface SumarioDoc {
  dataFim: string
  mercados: { mercado: string; saldoBrutoCentavos: number }[]
}

export async function obterCoberturaBtg(db: Kysely<Database>): Promise<CoberturaBtgDocumentoIpc[]> {
  const linhas = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['dp.documento_fisico_id as documentoId', 'dp.id as processamentoId', 're.tipo as tipo', 're.payload_json as payload'])
    .where('re.tipo', 'in', TIPOS_LIDOS)
    .orderBy('dp.id')
    .execute()

  // Cada capacidade é um processamento próprio do documento: vale o MAIS RECENTE de cada tipo, por documento.
  // Documento sem Sumário (processado antes da F08) não declara cobertura.
  const ultimoPorTipo = new Map<string, number>()
  for (const l of linhas) ultimoPorTipo.set(`${l.documentoId}|${l.tipo}`, l.processamentoId)
  // Capacidades OPCIONAIS: só o processamento (mesmo sem registros) prova que a aba/bloco foi lido; sem ele o mercado é "não lido", nunca "lido 0".
  const processadas = await db
    .selectFrom('documento_processamento as dp')
    .where('dp.excluido_em', 'is', null)
    .where('dp.formato', '=', 'btg')
    .where('dp.capacidade', 'in', ['posicao-previdencia', 'posicao-opcoes', 'conferencia-sumario'])
    .select(['dp.documento_fisico_id as documentoId', 'dp.capacidade as capacidade'])
    .execute()
  const doc = (cap: string) => new Set(processadas.filter((l) => l.capacidade === cap).map((l) => l.documentoId))
  const comPrevidencia = doc('posicao-previdencia')
  const comOpcoes = doc('posicao-opcoes')
  const comConferencia = doc('conferencia-sumario')
  const comSumario = new Set(linhas.filter((l) => l.tipo === 'btg-sumario').map((l) => l.documentoId))

  type Doc = SumarioDoc & { lido: Record<FonteLeituraBtg, number | null>; rvPosicao: number; rvAluguel: number | null; completo: SumarioCompleto | null }
  const porDoc = new Map<string, Doc>()
  for (const l of linhas) {
    if (!comSumario.has(l.documentoId) || ultimoPorTipo.get(`${l.documentoId}|${l.tipo}`) !== l.processamentoId) continue
    const p = JSON.parse(l.payload) as Record<string, unknown>
    let d = porDoc.get(l.documentoId)
    if (!d) {
      d = {
        dataFim: '',
        mercados: [],
        lido: {
          'renda-variavel': 0,
          'renda-fixa': 0,
          fundos: 0,
          previdencia: comPrevidencia.has(l.documentoId) ? 0 : null,
          derivativos: comOpcoes.has(l.documentoId) ? 0 : null,
          transito: comConferencia.has(l.documentoId) ? 0 : null,
          'conta-corrente': null
        },
        rvPosicao: 0,
        rvAluguel: comConferencia.has(l.documentoId) ? 0 : null,
        completo: null
      }
      porDoc.set(l.documentoId, d)
    }
    if (l.tipo === 'btg-sumario') {
      d.dataFim = String(p['dataFim'])
      d.mercados = (p['mercados'] as { mercado: string; saldoBruto: number }[]).map((m) => ({ mercado: m.mercado, saldoBrutoCentavos: centavos(m.saldoBruto) }))
    } else if (l.tipo === 'btg-sumario-completo') {
      d.completo = { datas: p['datas'] as string[], mercados: p['mercados'] as SumarioCompleto['mercados'], totais: p['totais'] as SumarioCompleto['totais'] }
    } else {
      const fonte = TIPO_PARA_FONTE[l.tipo]!
      // Cada tipo contribui com o valor que fecha com o Sumário, COM o sinal do documento: opções = valor de mercado; trânsito = lançamento; conta = saldo do bloco "Posição";
      // aluguel = resultado acumulado líquido (componente de Renda Variável, não posição); demais = saldo bruto.
      const valor =
        l.tipo === 'btg-posicao-opcoes' ? p['valorMercado'] : l.tipo === 'btg-transito-lancamento' ? p['valor'] : l.tipo === 'btg-saldo-conta-corrente' ? p['saldoPosicao'] : l.tipo === 'btg-aluguel-resultado' ? (p['resultadoAcumuladoLiquido'] ?? 0) : p['saldoBruto']
      const c = centavos(Number(valor))
      if (l.tipo === 'btg-aluguel-resultado') d.rvAluguel = (d.rvAluguel ?? 0) + c
      else if (l.tipo === 'btg-posicao-acoes') d.rvPosicao += c
      d.lido[fonte] = (d.lido[fonte] ?? 0) + c
    }
  }

  // Coluna anterior do Sumário × a coluna atual do documento anterior da MESMA conta (conta comprovada pelo próprio documento; nunca por nome de arquivo).
  const contas = await listarContasDosDocumentosBtg(db, [...porDoc.keys()])
  const atualDe = (d: Doc): Map<string, number> => {
    const m = new Map<string, number>()
    if (d.completo && d.completo.datas.length > 0) {
      const ultima = d.completo.datas[d.completo.datas.length - 1]!
      for (const x of d.completo.mercados) m.set(x.mercado, centavos(x.porData[ultima]!.saldoBruto))
    } else for (const x of d.mercados) m.set(x.mercado, x.saldoBrutoCentavos)
    return m
  }
  const colunaAnterior = (id: string, d: Doc): ColunaAnteriorSumarioBtgIpc | undefined => {
    const c = d.completo
    if (!c || c.datas.length < 2) return undefined
    const anterior = c.datas[0]!
    const itens = c.mercados.map((m) => ({ mercado: m.mercado, saldoBruto: fmt(centavos(m.porData[anterior]!.saldoBruto)) }))
    const base = { data: anterior, totalBruto: fmt(centavos(c.totais[anterior]!.bruto)), itens }
    const conta = contas.get(id)
    if (conta === undefined) return { ...base, situacao: 'conta-nao-comprovada' }
    const candidatos = [...porDoc.entries()].filter(([outroId, o]) => outroId !== id && o.dataFim === anterior && contas.get(outroId) === conta)
    if (candidatos.length !== 1) return { ...base, situacao: candidatos.length === 0 ? 'sem-documento-anterior' : 'conta-nao-comprovada' }
    const alvo = atualDe(candidatos[0]![1])
    const diferencas: { mercado: string; diferenca: string }[] = []
    for (const m of c.mercados) {
      const a = centavos(m.porData[anterior]!.saldoBruto)
      const b = alvo.get(m.mercado)
      // Mercado que o documento anterior não declara tem saldo zero lá (ex.: Previdência que ainda não existia): só é diferença se o saldo daqui não for zero.
      const dif = a - (b ?? 0)
      if (Math.abs(dif) > 5) diferencas.push({ mercado: m.mercado, diferenca: fmt(dif) })
    }
    return diferencas.length === 0 ? { ...base, situacao: 'confere' } : { ...base, situacao: 'diverge', diferencas }
  }

  return [...porDoc.entries()]
    .map(([documentoFisicoId, d]) => {
      const c = calcularCoberturaBtg(d.mercados, d.lido)
      const ca = colunaAnterior(documentoFisicoId, d)
      return {
        documentoFisicoId,
        dataFim: d.dataFim,
        itens: c.itens.map((i) => ({
          mercado: i.mercado,
          declarado: fmt(i.declaradoCentavos),
          lido: i.lidoCentavos === null ? null : fmt(i.lidoCentavos),
          diferenca: i.diferencaCentavos === null ? null : fmt(i.diferencaCentavos),
          situacao: i.situacao,
          natureza: naturezaDoMercado(i.mercado),
          // Renda Variável = posições + resultado acumulado do aluguel (o Sumário soma os dois): cada parte com a sua natureza.
          ...(i.mercado === 'Renda Variável' && d.rvAluguel !== null && d.rvAluguel !== 0
            ? {
                componentes: [
                  { rotulo: 'Posições (ações, BDR, ETF e fundos listados)', natureza: 'posicao' as const, valor: fmt(d.rvPosicao) },
                  { rotulo: 'Aluguel de ações: resultado acumulado líquido', natureza: 'resultado-acumulado' as const, valor: fmt(d.rvAluguel) }
                ]
              }
            : {})
        })),
        totalDeclarado: fmt(c.totalDeclaradoCentavos),
        totalLido: fmt(c.totalLidoCentavos),
        percentualLido: c.percentualLido,
        consolidavel: c.consolidavel,
        ...(ca ? { colunaAnterior: ca } : {})
      }
    })
    .sort((a, b) => b.dataFim.localeCompare(a.dataFim) || a.documentoFisicoId.localeCompare(b.documentoFisicoId))
}
