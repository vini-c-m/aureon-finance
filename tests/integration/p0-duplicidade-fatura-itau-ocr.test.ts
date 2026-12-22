import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { decidirLinhaOcr, listarLinhasRevisaoOcr, persistirResultadoOcr } from '../../app/persistence/repositorio-ocr-assistido.js'
import { avaliarVigenciaItau } from '../../app/persistence/repositorio-vigencia-itau.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { obterResumoEscopoFaturas } from '../../app/application/escopo-faturas.js'
import { resolverRegimeDeLeitura } from '../../app/application/regime-de-leitura.js'
import {
  decidirCorrespondenciaOcr,
  listarCorrespondenciasOcr,
  revogarCorrespondenciaOcr,
  validarDecidirCorrespondenciaOcrInput
} from '../../app/application/correspondencia-fatura-ocr-pendencias.js'
import { obterPendenciasFaturasItau } from '../../app/application/faturas-itau-pendencias.js'
import type { ClassificacaoOcr, LinhaOcrItau, ResultadoOcrItau } from '../../app/ingestion/itau-ocr/contrato.js'
import { CHAVE, faturaItauPdf, impressaoDados, instalarCredenciaisSinteticas, type CompraItau } from './helpers-escopo-fatura.js'

/**
 * A MESMA fatura Itaú recebida como PDF digital e como documento lido por OCR assistido NÃO pode ser contabilizada duas vezes
 * (seção 12). Bancos 100% descartáveis, % sintéticos. Cada cenário confere o EFEITO NOS
 * TOTAIS (saídas e quantidade do mês do vencimento) e a preservação dos fatos — não só que a segunda importação foi aceita ou barrada.
 *
 * Valores: o total sintético é 11.140,31 (montante do cenário de duplicidade); nenhum dado real é usado.
 */
const MARCO = { ano: 2026, mes: 3 }
const VENCIMENTO_ISO = '2026-03-10'

// 4 compras: soma = 11.140,31
const COMPRAS: CompraItau[] = [
  { data: '05/02', estabelecimento: 'LOJA ALFA', valor: '5.000,00' },
  { data: '06/02', estabelecimento: 'MERCADO BETA', valor: '3.000,00' },
  { data: '07/02', estabelecimento: 'FARMACIA GAMA', valor: '2.140,31' },
  { data: '08/02', estabelecimento: 'POSTO DELTA', valor: '1.000,00' }
]
const TOTAL_CENTAVOS = 1_114_031
const TOTAL_TEXTO = '11140.31'

interface LinhaSintetica {
  data: string
  descricao: string
  valorReais: number
}
const LINHAS: LinhaSintetica[] = [
  { data: '05/02', descricao: 'LOJA ALFA', valorReais: 5000 },
  { data: '06/02', descricao: 'MERCADO BETA', valorReais: 3000 },
  { data: '07/02', descricao: 'FARMACIA GAMA', valorReais: 2140.31 },
  { data: '08/02', descricao: 'POSTO DELTA', valorReais: 1000 }
]

function linhaOcr(documentoFisicoId: string, ordem: number, l: LinhaSintetica): LinhaOcrItau {
  const bbox = { x: 100, y: 200 + ordem * 70, largura: 700, altura: 65 }
  const sugestao = { data: l.data, descricao: l.descricao, parcela: null, valorReais: l.valorReais, sinal: 'positivo' as const }
  const valorTexto = l.valorReais.toFixed(2).replace('.', ',')
  const ev = (campo: 'data' | 'descricao' | 'valor', texto: string) => ({ campo, bbox, textoEscolhido: texto, origem: 'ocr' as const, motivoRetencao: null, leituras: [{ texto, confianca: 85, variante: 'cinza-contraste' as const }] })
  return {
    chave: `1:e:${ordem}`,
    documentoFisicoId,
    pagina: 1,
    bbox,
    secao: 'lancamentos-atuais',
    // Linhas de CONFIRMAÇÃO HUMANA (classe B): estes cenários tratam de equivalência com o PDF e de decisões da pessoa. A classe A entra sozinha e tem teste próprio.
    classificacao: 'B' as ClassificacaoOcr,
    motivoRetencao: 'ambiguidade-critica',
    sugestao,
    evidencias: [ev('data', l.data), ev('descricao', l.descricao), ev('valor', valorTexto)],
    recortePng: new Uint8Array([137, 80, 78, 71])
  }
}

function resultadoOcr(documentoFisicoId: string, linhas: LinhaSintetica[], opcoes: { vencimento?: string | null; totalCentavos?: number | null } = {}): ResultadoOcrItau {
  return {
    documentoFisicoId,
    paginas: 1,
    paginasVazias: [],
    linhasDocumentais: linhas.length,
    lancamentosAtuais: linhas.length,
    classificacoes: { A: 0, B: linhas.length, C: 0 },
    vencimento: opcoes.vencimento === undefined ? VENCIMENTO_ISO : opcoes.vencimento,
    totalImpressoCentavos: opcoes.totalCentavos === undefined ? TOTAL_CENTAVOS : opcoes.totalCentavos,
    linhas: linhas.map((l, i) => linhaOcr(documentoFisicoId, i, l))
  }
}

const OCR_1 = '1'.repeat(64)
const OCR_2 = '2'.repeat(64)

let seq = 0
const chave = () => `chave-p0-${String(++seq).padStart(6, '0')}`

let tempDir: string
let dbPath: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-p0-fatura-ocr-'))
  dbPath = path.join(tempDir, 'aureon.db')
  opened = openDatabase(dbPath)
  instalarCredenciaisSinteticas(tempDir)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(e as Error).message}`)
    }
  }
})

const proc = () => criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
const pdf = (o: Parameters<typeof faturaItauPdf>[0] = {}) => faturaItauPdf({ compras: COMPRAS, ...o })
const idDe = (b: Uint8Array) => identificarDocumentoFisico(b).id

async function importarOcr(id: string, linhas: LinhaSintetica[], opcoes: Parameters<typeof resultadoOcr>[2] = {}) {
  await persistirResultadoOcr(opened.db, resultadoOcr(id, linhas, opcoes))
}
/** Confirma a linha `ordem` do documento OCR com os campos dados (default = a própria sugestão). */
async function confirmar(id: string, ordem: number, campos: Partial<LinhaSintetica> = {}) {
  const { linhas } = await listarLinhasRevisaoOcr(opened.db, id)
  const l = linhas[ordem]!
  const base = LINHAS[ordem]!
  const c = { data: campos.data ?? base.data, descricao: campos.descricao ?? base.descricao, valorReais: campos.valorReais ?? base.valorReais }
  await decidirLinhaOcr(opened.db, {
    linhaId: l.id,
    tipo: 'confirmada',
    campos: { ...c, parcela: null, sinal: c.valorReais < 0 ? 'negativo' : 'positivo' },
    versaoEsperada: l.decisao?.versao ?? 0,
    chaveSolicitacao: chave()
  })
}
async function confirmarTodas(id: string, ajustes: Record<number, Partial<LinhaSintetica>> = {}) {
  for (let i = 0; i < LINHAS.length; i++) await confirmar(id, i, ajustes[i] ?? {})
}

const regime = (db = opened.db, filtroItauDesligado = false) => resolverRegimeDeLeitura(db, filtroItauDesligado ? { modoTeste: true, env: { AUREON_FILTRO_VIGENCIA_ITAU: '' } } : { modoTeste: false, env: {} })
/** Totais do mês do vencimento no regime de PRODUÇÃO (filtro Itaú ligado). */
async function marco(filtroItauDesligado = false) {
  const f = await obterFinanceiroMensal(opened.db, MARCO, await regime(opened.db, filtroItauDesligado))
  return { saidas: f.fluxo.saidasValor, quantidade: f.fluxo.saidasQuantidade, despesasItau: f.despesasIdentificadas.parcelas.compraFaturaItau }
}
const n = (tabela: string) => (opened.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${tabela}`).get() as { n: number }).n

async function reabrir() {
  await closeDatabase(opened)
  opened = openDatabase(dbPath)
}

describe('Mesma fatura em PDF digital e por leitura assistida: totais e preservação', () => {
  it('1. PDF primeiro, OCR depois: a equivalência é provada, o OCR sai dos totais e o total NÃO dobra (11.140,31)', async () => {
    await proc()(pdf())
    expect(await marco()).toMatchObject({ saidas: TOTAL_TEXTO, quantidade: 4 })
    await importarOcr(OCR_1, LINHAS)
    await confirmarTodas(OCR_1)

    expect(await marco()).toMatchObject({ saidas: TOTAL_TEXTO, quantidade: 4 })
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.documentosVigentes.has(OCR_1)).toBe(false)
    expect(v.documentosVigentes.has(idDe(pdf()))).toBe(true)
    expect(v.documentosOcrExcluidosPorCorrespondencia).toBe(1)
    expect(v.correspondenciasOcrPendentes).toBe(0)
    expect(v.correspondenciasOcr).toHaveLength(1)
    expect(v.correspondenciasOcr[0]).toMatchObject({ estado: 'equivalente-automatica', parOrigem: 'texto', vencimento: VENCIMENTO_ISO, excluidos: [OCR_1] })

    // Efeito real, não só "bloqueou a segunda importação": os 4 + 4 fatos continuam persistidos (nada é apagado); só o OCR fica fora da soma.
    expect(n('entidade_definitiva')).toBe(8)
    expect(n('ocr_promocao')).toBe(4)
  })

  it('2. OCR primeiro, PDF depois: mesmo resultado, independentemente da ordem de importação', async () => {
    await importarOcr(OCR_1, LINHAS)
    await confirmarTodas(OCR_1)
    expect(await marco()).toMatchObject({ saidas: TOTAL_TEXTO, quantidade: 4 }) // OCR sozinho conta (é a única fonte)
    await proc()(pdf())

    expect(await marco()).toMatchObject({ saidas: TOTAL_TEXTO, quantidade: 4 })
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.documentosVigentes.has(OCR_1)).toBe(false)
    expect(v.documentosVigentes.has(idDe(pdf()))).toBe(true)
    expect(n('entidade_definitiva')).toBe(8)
  })

  it('3. reimportação de ambos: nada duplica, totais e fatos idênticos', async () => {
    await proc()(pdf())
    await importarOcr(OCR_1, LINHAS)
    await confirmarTodas(OCR_1)
    const antes = { totais: await marco(), dados: impressaoDados(opened.sqlite), entidades: n('entidade_definitiva') }

    await proc()(pdf()) // mesmos bytes do PDF
    await importarOcr(OCR_1, LINHAS) // mesma leitura OCR
    const depois = { totais: await marco(), dados: impressaoDados(opened.sqlite), entidades: n('entidade_definitiva') }
    expect(depois).toEqual(antes)
    expect(depois.totais.saidas).toBe(TOTAL_TEXTO)
  })

  it('4. reabrir o banco: a equivalência (recalculada do conteúdo) e as decisões humanas persistem', async () => {
    await proc()(pdf())
    await importarOcr(OCR_1, LINHAS)
    await confirmarTodas(OCR_1)
    await reabrir()
    expect(await marco()).toMatchObject({ saidas: TOTAL_TEXTO, quantidade: 4 })
    expect((await avaliarVigenciaItau(opened.db)).correspondenciasOcr[0]).toMatchObject({ estado: 'equivalente-automatica' })

    // Decisão humana sobre o par provado ("não é a mesma fatura"): persiste após reabrir e prevalece.
    const [c] = await listarCorrespondenciasOcr(opened.db)
    expect(await decidirCorrespondenciaOcr(opened.db, { correspondencia: c!.correspondencia, impressao: c!.impressao, escolha: 'contar-ambos', correcoesReconhecidas: 0 })).toEqual({ resultado: 'aplicado' })
    expect((await marco()).saidas).toBe('22280.62')
    await reabrir()
    expect((await marco()).saidas).toBe('22280.62')
    expect((await listarCorrespondenciasOcr(opened.db))[0]).toMatchObject({ estado: 'decidida', decisaoAtiva: { escolha: 'contar-ambos' } })
  })

  it('5. diferenças de OCR na descrição (acento, espaço, 1 caractere): ainda é provada a equivalência', async () => {
    await proc()(pdf())
    await importarOcr(OCR_1, LINHAS)
    await confirmarTodas(OCR_1, {
      0: { descricao: 'L0JA ALFA' },
      1: { descricao: 'MERCADO  BETA' },
      2: { descricao: 'FARMÁCIA GAMA' },
      3: { descricao: 'POSTO DELTA.' }
    })
    expect(await marco()).toMatchObject({ saidas: TOTAL_TEXTO, quantidade: 4 })
    expect((await avaliarVigenciaItau(opened.db)).correspondenciasOcr[0]).toMatchObject({ estado: 'equivalente-automatica' })
  })

  it('5b. descrição lida por OCR é MAIS LONGA que a do PDF (carrega texto extra e o k/n): contenção aproximada ainda prova a equivalência', async () => {
    await proc()(pdf())
    await importarOcr(OCR_1, LINHAS)
    await confirmarTodas(OCR_1, {
      0: { descricao: 'LOJA ALFA 01/03 SAO PAULO' },
      1: { descricao: 'MERCADO BETA FILIAL 02' },
      2: { descricao: 'FARMACIA GAMA CENTRO' },
      3: { descricao: 'POSTO DELTA BR 116' }
    })
    expect(await marco()).toMatchObject({ saidas: TOTAL_TEXTO, quantidade: 4 })
    expect((await avaliarVigenciaItau(opened.db)).correspondenciasOcr[0]).toMatchObject({ estado: 'equivalente-automatica' })
  })

  it('5c. total impresso diferente (seções que o PDF não extrai) mas ≥ 5 linhas fortes e todas casadas: equivalência por linhas — o OCR não soma de novo', async () => {
    const cinco: LinhaSintetica[] = [
      ...LINHAS,
      { data: '09/02', descricao: 'PADARIA EPSILON', valorReais: 30 }
    ]
    const comprasCinco: CompraItau[] = [...COMPRAS, { data: '09/02', estabelecimento: 'PADARIA EPSILON', valor: '30,00' }]
    await proc()(faturaItauPdf({ compras: comprasCinco }))
    await importarOcr(OCR_1, cinco, { totalCentavos: TOTAL_CENTAVOS + 12_345 }) // o total impresso inclui o que o PDF não traz
    for (let i = 0; i < cinco.length; i++) await confirmar(OCR_1, i, cinco[i]!)
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.correspondenciasOcr[0]).toMatchObject({ estado: 'equivalente-automatica' })
    expect(v.correspondenciasOcr[0]!.comparacao).toMatchObject({ motivo: 'prova-por-linhas', totalIgual: false, linhasCasadas: 5, linhasFracas: 0 })
    expect(await marco()).toMatchObject({ saidas: '11170.31', quantidade: 5 })
  })

  it('6. documentos DISTINTOS com valor total e vencimento iguais, mas lançamentos diferentes: nenhuma equivalência — os dois contam', async () => {
    await proc()(pdf())
    const outras: LinhaSintetica[] = [
      { data: '01/02', descricao: 'RESTAURANTE OMEGA', valorReais: 6000 },
      { data: '02/02', descricao: 'LIVRARIA SIGMA', valorReais: 5140.31 }
    ]
    await persistirResultadoOcr(opened.db, resultadoOcr(OCR_1, outras))
    for (let i = 0; i < outras.length; i++) {
      const { linhas } = await listarLinhasRevisaoOcr(opened.db, OCR_1)
      const l = linhas[i]!
      await decidirLinhaOcr(opened.db, { linhaId: l.id, tipo: 'confirmada', campos: { data: outras[i]!.data, descricao: outras[i]!.descricao, parcela: null, valorReais: outras[i]!.valorReais, sinal: 'positivo' }, versaoEsperada: 0, chaveSolicitacao: chave() })
    }
    // total impresso igual (11.140,31) e mesmo vencimento, mas nenhum lançamento coincide → pendência por coincidência de total, NUNCA equivalência.
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.documentosOcrExcluidosPorCorrespondencia).toBe(0)
    expect(v.documentosVigentes.has(OCR_1)).toBe(true)
    expect(v.correspondenciasOcr[0]).toMatchObject({ estado: 'pendente' })
    expect(v.correspondenciasOcr[0]!.comparacao).toMatchObject({ motivo: 'linhas-sem-correspondencia', linhasCasadas: 0, totalIgual: true })
    expect(await marco()).toMatchObject({ saidas: '22280.62', quantidade: 6 }) // ambos contam; nada escondido
  })

  it('6b. total e lançamentos diferentes (outra fatura qualquer do mesmo vencimento): nenhuma relação e nenhuma pendência', async () => {
    await proc()(pdf())
    const outras: LinhaSintetica[] = [{ data: '01/02', descricao: 'RESTAURANTE OMEGA', valorReais: 50 }]
    await persistirResultadoOcr(opened.db, resultadoOcr(OCR_1, outras, { totalCentavos: 5000 }))
    const { linhas } = await listarLinhasRevisaoOcr(opened.db, OCR_1)
    await decidirLinhaOcr(opened.db, { linhaId: linhas[0]!.id, tipo: 'confirmada', campos: { data: '01/02', descricao: 'RESTAURANTE OMEGA', parcela: null, valorReais: 50, sinal: 'positivo' }, versaoEsperada: 0, chaveSolicitacao: chave() })
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.correspondenciasOcr).toEqual([])
    expect(await marco()).toMatchObject({ saidas: '11190.31', quantidade: 5 })
  })

  it('7. fatura de OUTRO cartão (PDF) no mesmo vencimento: sem regressão — as duas faturas de PDF continuam somando e o OCR só se relaciona com quem tem o mesmo conteúdo', async () => {
    const outroCartao: CompraItau[] = [{ data: '03/02', estabelecimento: 'CINEMA ZETA', valor: '100,00' }]
    await proc()(pdf())
    await proc()(faturaItauPdf({ cartao: '9999.XXXX.XXXX.1111', portadorFinal: '2222', compras: outroCartao }))
    expect(await marco()).toMatchObject({ saidas: '11240.31', quantidade: 5 })
    await importarOcr(OCR_1, LINHAS)
    await confirmarTodas(OCR_1)
    // O OCR é equivalente SÓ ao PDF de mesmo conteúdo; o outro cartão segue intacto.
    expect(await marco()).toMatchObject({ saidas: '11240.31', quantidade: 5 })
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.correspondenciasOcr).toHaveLength(1)
    expect(v.correspondenciasOcr[0]!.excluidos).toEqual([OCR_1])
  })

  it('8. estado parcial: só parte das linhas confirmadas e coincidentes (OCR contido no PDF) já não soma; linhas pendentes não contam', async () => {
    await proc()(pdf())
    await importarOcr(OCR_1, LINHAS)
    await confirmar(OCR_1, 0)
    await confirmar(OCR_1, 1)
    expect(await marco()).toMatchObject({ saidas: TOTAL_TEXTO, quantidade: 4 })
    expect((await avaliarVigenciaItau(opened.db)).correspondenciasOcr[0]).toMatchObject({ estado: 'equivalente-automatica' })
    // Terminar a revisão não muda o efeito.
    await confirmar(OCR_1, 2)
    await confirmar(OCR_1, 3)
    expect(await marco()).toMatchObject({ saidas: TOTAL_TEXTO, quantidade: 4 })
  })

  it('9. linha confirmada que NÃO existe no PDF (compra legítima ausente do PDF): correspondência parcial — nada é escondido, ambos contam e vira pendência', async () => {
    await proc()(pdf())
    await importarOcr(OCR_1, [...LINHAS, { data: '09/02', descricao: 'PADARIA EXTRA', valorReais: 25 }], { totalCentavos: TOTAL_CENTAVOS + 2500 })
    await confirmarTodas(OCR_1)
    await confirmar(OCR_1, 4, { data: '09/02', descricao: 'PADARIA EXTRA', valorReais: 25 }).catch(() => undefined)
    const { linhas } = await listarLinhasRevisaoOcr(opened.db, OCR_1)
    if (!linhas[4]!.promovida) {
      await decidirLinhaOcr(opened.db, { linhaId: linhas[4]!.id, tipo: 'confirmada', campos: { data: '09/02', descricao: 'PADARIA EXTRA', parcela: null, valorReais: 25, sinal: 'positivo' }, versaoEsperada: 0, chaveSolicitacao: chave() })
    }
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.correspondenciasOcr[0]).toMatchObject({ estado: 'pendente' })
    expect(v.correspondenciasOcr[0]!.comparacao).toMatchObject({ motivo: 'correspondencia-parcial', linhasCasadas: 4, linhasOcr: 5, linhasFracas: 0 })
    expect(v.documentosOcrExcluidosPorCorrespondencia).toBe(0)
    expect(v.correspondenciasOcrPendentes).toBe(1)
    expect((await marco()).quantidade).toBe(9) // 4 (PDF) + 5 (OCR): declarado como pendência, nunca assumido
  })

  it('10. OCR sem total impresso legível: sem prova — pendência, ambos contam', async () => {
    await proc()(pdf())
    await importarOcr(OCR_1, LINHAS, { totalCentavos: null })
    await confirmarTodas(OCR_1)
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.correspondenciasOcr[0]).toMatchObject({ estado: 'pendente' })
    expect(v.correspondenciasOcr[0]!.comparacao.motivo).toBe('corroboracao-insuficiente') // 4 linhas fortes < mínimo sem total conferido
    expect((await marco()).saidas).toBe('22280.62')
  })

  it('11. OCR SEM vencimento: o par é procurado pelo CONTEÚDO (todas as linhas + total impresso); provado, o OCR vira só evidência e não dobra — nas duas ordens', async () => {
    await proc()(pdf())
    const soTexto = await marco()
    await importarOcr(OCR_1, LINHAS, { vencimento: null })
    await confirmarTodas(OCR_1)
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.correspondenciasOcr).toHaveLength(1)
    expect(v.correspondenciasOcr[0]).toMatchObject({ estado: 'equivalente-automatica', vencimentoOcrAusente: true, vencimento: VENCIMENTO_ISO, excluidos: [OCR_1] })
    expect(v.documentosOcrConfirmados).toBe(0)
    expect(await marco()).toEqual(soTexto)
    // nada apagado: as linhas e as decisões do OCR continuam no banco
    expect(opened.sqlite.prepare('SELECT COUNT(*) FROM ocr_linha WHERE documento_fisico_id = ?').pluck().get(OCR_1)).toBe(4)
  })

  it('11b. OCR sem vencimento, ordem inversa (OCR primeiro, PDF depois): mesmo resultado e idempotente ao reapresentar', async () => {
    await importarOcr(OCR_1, LINHAS, { vencimento: null })
    await confirmarTodas(OCR_1)
    expect((await marco()).quantidade).toBe(0) // sozinho: sem vencimento não tem mês atribuído (nada é inventado)
    await proc()(pdf())
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.correspondenciasOcr[0]).toMatchObject({ estado: 'equivalente-automatica', vencimentoOcrAusente: true })
    const depois = await marco()
    expect(depois).toMatchObject({ saidas: TOTAL_TEXTO, quantidade: 4 })
    await proc()(pdf()) // reapresentar o mesmo PDF
    await importarOcr(OCR_1, LINHAS, { vencimento: null })
    expect(await marco()).toEqual(depois)
  })

  it('11c. OCR sem vencimento e fatura DIFERENTE (outros valores): nunca se relaciona — ambos contam', async () => {
    await proc()(pdf({ compras: [{ data: '05/03', estabelecimento: 'OUTRA LOJA', valor: '10,00' }, { data: '06/03', estabelecimento: 'OUTRO LUGAR', valor: '20,00' }] }))
    await importarOcr(OCR_1, LINHAS, { vencimento: null })
    await confirmarTodas(OCR_1)
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.correspondenciasOcr).toEqual([])
    expect(v.documentosOcrConfirmados).toBe(1)
  })

  it('11d. OCR sem vencimento que corrobora DUAS faturas (mesmo conteúdo em dois vencimentos): confusão possível — nenhuma vira automática, vira pendência', async () => {
    await proc()(pdf())
    await proc()(pdf({ vencimento: '10/04/2026', emissao: '01/04/2026' })) // mesmo conteúdo, outra fatura (outro vencimento)
    await importarOcr(OCR_1, LINHAS, { vencimento: null })
    await confirmarTodas(OCR_1)
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.correspondenciasOcr).toHaveLength(2)
    expect(v.correspondenciasOcr.every((c) => c.estado === 'pendente' && c.vencimentoOcrAusente)).toBe(true)
    expect(v.correspondenciasOcrPendentes).toBe(2)
    expect(v.documentosOcrConfirmados).toBe(1) // continua contando até a pessoa decidir
  })
})

describe('Decisão humana: ambiguidade, revisão, invalidação e reconhecimento', () => {
  async function cenarioAmbiguo() {
    await proc()(pdf())
    await importarOcr(OCR_1, LINHAS, { totalCentavos: null })
    await confirmarTodas(OCR_1)
    const [c] = await listarCorrespondenciasOcr(opened.db)
    return c!
  }

  it('contar-par: o OCR sai da totalização, persiste, e a revogação devolve o estado anterior (nada apagado)', async () => {
    const c = await cenarioAmbiguo()
    expect(c.estado).toBe('pendente')
    expect((await marco()).saidas).toBe('22280.62')
    const dadosAntes = impressaoDados(opened.sqlite)

    expect(await decidirCorrespondenciaOcr(opened.db, { correspondencia: c.correspondencia, impressao: c.impressao, escolha: 'contar-par', correcoesReconhecidas: 0 })).toEqual({ resultado: 'aplicado' })
    expect(await marco()).toMatchObject({ saidas: TOTAL_TEXTO, quantidade: 4 })
    expect(impressaoDados(opened.sqlite)).toBe(dadosAntes) // nenhum fato/classificação alterado
    await reabrir()
    expect((await marco()).saidas).toBe(TOTAL_TEXTO)

    const [d] = await listarCorrespondenciasOcr(opened.db)
    expect(d).toMatchObject({ estado: 'decidida', decisaoAtiva: { escolha: 'contar-par' } })
    expect(await revogarCorrespondenciaOcr(opened.db, { correspondencia: d!.correspondencia, decisao: d!.decisaoAtiva!.id })).toEqual({ resultado: 'aplicado' })
    expect((await marco()).saidas).toBe('22280.62') // volta a pendente, ambos contam
    expect(n('fatura_ocr_correspondencia_decisao')).toBe(1) // registro permanece (revogada)
    expect(opened.sqlite.prepare('SELECT estado FROM fatura_ocr_correspondencia_decisao').get()).toEqual({ estado: 'revogada' })
  })

  it('contar-ocr: só a leitura assistida soma (o PDF sai); contar-ambos: as duas somam por decisão explícita', async () => {
    const c = await cenarioAmbiguo()
    await decidirCorrespondenciaOcr(opened.db, { correspondencia: c.correspondencia, impressao: c.impressao, escolha: 'contar-ocr', correcoesReconhecidas: 0 })
    expect(await marco()).toMatchObject({ saidas: TOTAL_TEXTO, quantidade: 4 })
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.documentosVigentes.has(OCR_1)).toBe(true)
    expect(v.documentosVigentes.has(idDe(pdf()))).toBe(false)
    const [c2] = await listarCorrespondenciasOcr(opened.db)
    await decidirCorrespondenciaOcr(opened.db, { correspondencia: c2!.correspondencia, impressao: c2!.impressao, escolha: 'contar-ambos', correcoesReconhecidas: 0 })
    expect((await marco()).saidas).toBe('22280.62')
    // a decisão anterior ficou como substituída (histórico preservado)
    expect(opened.sqlite.prepare("SELECT COUNT(*) AS n FROM fatura_ocr_correspondencia_decisao WHERE estado = 'substituida'").get()).toEqual({ n: 1 })
  })

  it('conteúdo mudou depois da decisão (linha nova promovida): a decisão NÃO vale mais, não é reaplicada e é sinalizada', async () => {
    await proc()(pdf())
    await importarOcr(OCR_1, LINHAS, { totalCentavos: null })
    for (let i = 0; i < 3; i++) await confirmar(OCR_1, i)
    const [c] = await listarCorrespondenciasOcr(opened.db)
    await decidirCorrespondenciaOcr(opened.db, { correspondencia: c!.correspondencia, impressao: c!.impressao, escolha: 'contar-par', correcoesReconhecidas: 0 })
    expect((await marco()).saidas).toBe(TOTAL_TEXTO)

    await confirmar(OCR_1, 3) // mais uma linha promovida → impressão do par muda
    const [c2] = await listarCorrespondenciasOcr(opened.db)
    expect(c2).toMatchObject({ estado: 'pendente', decisaoAtiva: null, decisaoInvalidadaPorMudanca: true })
    expect((await marco()).saidas).toBe('22280.62') // nunca reaplicada em silêncio
  })

  it('estado antigo: decisão com impressão desatualizada é recusada e nada é gravado', async () => {
    const c = await cenarioAmbiguo()
    const r = await decidirCorrespondenciaOcr(opened.db, { correspondencia: c.correspondencia, impressao: 'f'.repeat(32), escolha: 'contar-par', correcoesReconhecidas: 0 })
    expect(r).toMatchObject({ resultado: 'recusado', motivo: 'estado-antigo', requerRevisao: true })
    expect(n('fatura_ocr_correspondencia_decisao')).toBe(0)
  })

  it('a MESMA solicitação devolve o desfecho sem duplicar', async () => {
    const c = await cenarioAmbiguo()
    const input = { correspondencia: c.correspondencia, impressao: c.impressao, escolha: 'contar-par' as const, correcoesReconhecidas: 0 }
    expect(await decidirCorrespondenciaOcr(opened.db, input)).toEqual({ resultado: 'aplicado' })
    expect(await decidirCorrespondenciaOcr(opened.db, input)).toEqual({ resultado: 'reaproveitado' })
    expect(n('fatura_ocr_correspondencia_decisao')).toBe(1)
  })

  it('correção manual na fatura que sai da contagem: exige reconhecimento EXATO; nada é copiado nem apagado', async () => {
    const c = await cenarioAmbiguo()
    // corrige UMA transação do documento OCR (que sairia da contagem em `contar-par`)
    const idEntidade = (opened.sqlite
      .prepare('SELECT ed.id AS id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id JOIN registro_extraido re ON re.id = ip.registro_extraido_id JOIN documento_processamento dp ON dp.id = re.processamento_id WHERE dp.documento_fisico_id = ? ORDER BY ed.id LIMIT 1')
      .get(OCR_1) as { id: number }).id
    const alvo = (await listarTransacoesConfirmadas(opened.db)).find((x) => x.id === idEntidade)!
    await corrigirClassificacao(opened.db, alvo.id, alvo.versao, { categoria: { acao: 'definir', valor: 'Lazer' }, subcategoria: { acao: 'definir', valor: 'Lazer' } })
    const [atual] = await listarCorrespondenciasOcr(opened.db)
    expect(atual!.documentoOcr.correcoesManuais).toBe(1)
    const dadosAntes = impressaoDados(opened.sqlite)

    expect(await decidirCorrespondenciaOcr(opened.db, { correspondencia: c.correspondencia, impressao: atual!.impressao, escolha: 'contar-par', correcoesReconhecidas: 0 })).toMatchObject({ resultado: 'recusado' })
    expect(await decidirCorrespondenciaOcr(opened.db, { correspondencia: c.correspondencia, impressao: atual!.impressao, escolha: 'contar-par', correcoesReconhecidas: 2 })).toMatchObject({ resultado: 'recusado' })
    expect(n('fatura_ocr_correspondencia_decisao')).toBe(0)
    expect(await decidirCorrespondenciaOcr(opened.db, { correspondencia: c.correspondencia, impressao: atual!.impressao, escolha: 'contar-par', correcoesReconhecidas: 1 })).toEqual({ resultado: 'aplicado' })
    expect(impressaoDados(opened.sqlite)).toBe(dadosAntes)
  })

  it('duas leituras OCR do mesmo vencimento: mesmo equivalentes, não há fonte estruturada — pendência humana, ambas contam até decidir', async () => {
    await importarOcr(OCR_1, LINHAS)
    await importarOcr(OCR_2, LINHAS)
    await confirmarTodas(OCR_1)
    await confirmarTodas(OCR_2)
    expect(await marco()).toMatchObject({ saidas: '22280.62', quantidade: 8 })
    const [c] = await listarCorrespondenciasOcr(opened.db)
    expect(c).toMatchObject({ estado: 'pendente', motivo: 'dois-ocr' })
    await decidirCorrespondenciaOcr(opened.db, { correspondencia: c!.correspondencia, impressao: c!.impressao, escolha: 'contar-ocr', correcoesReconhecidas: 0 })
    expect(await marco()).toMatchObject({ saidas: TOTAL_TEXTO, quantidade: 4 })
  })

  it('PDF não vigente (grupo sem escolha) não é fonte de equivalência: o OCR continua contando sozinho', async () => {
    await proc()(pdf())
    await proc()(pdf({ ruido: ['Aviso'], compras: [...COMPRAS.slice(1), { data: '09/02', estabelecimento: 'LOJA EXTRA', valor: '1,00' }] })) // conteúdo divergente do PDF, sem escolha → grupo inteiro excluído (reemissão idêntica resolveria sozinha)
    await importarOcr(OCR_1, LINHAS)
    await confirmarTodas(OCR_1)
    expect((await avaliarVigenciaItau(opened.db)).correspondenciasOcr).toEqual([])
    expect(await marco()).toMatchObject({ saidas: TOTAL_TEXTO, quantidade: 4 })
  })
})

describe('Superfícies: aviso, pendências e validação de entrada', () => {
  it('o aviso declara a leitura assistida fora dos totais e a pendência sem prova (mesma fonte que filtra)', async () => {
    await proc()(pdf())
    await importarOcr(OCR_1, LINHAS)
    await confirmarTodas(OCR_1)
    expect(await obterResumoEscopoFaturas(opened.db, true)).toMatchObject({ estado: 'ok', ocrForaDosTotais: 1, correspondenciasOcrPendentes: 0, documentosOcrConfirmados: 1 })

    await importarOcr(OCR_2, LINHAS, { totalCentavos: null })
    await confirmarTodas(OCR_2)
    const r = await obterResumoEscopoFaturas(opened.db, true)
    expect(r).toMatchObject({ estado: 'ok', ocrForaDosTotais: 1, correspondenciasOcrPendentes: expect.any(Number), requerAtencao: true })
  })

  it('as pendências devolvem as correspondências sem hash, cartão ou conteúdo de lançamento', async () => {
    await proc()(pdf())
    await importarOcr(OCR_1, LINHAS, { totalCentavos: null })
    await confirmarTodas(OCR_1)
    const p = await obterPendenciasFaturasItau(opened.db, true, false)
    expect(p.estado).toBe('ok')
    if (p.estado !== 'ok') return
    expect(p.correspondenciasOcr).toHaveLength(1)
    const texto = JSON.stringify(p.correspondenciasOcr)
    expect(texto).not.toContain(OCR_1)
    expect(texto).not.toContain(idDe(pdf()))
    expect(texto).not.toContain('LOJA ALFA')
    expect(texto).not.toContain('1234')
    expect(p.correspondenciasOcr[0]).toMatchObject({ correspondencia: expect.stringMatching(/^c[0-9a-f]{24}$/), impressao: expect.stringMatching(/^[0-9a-f]{32}$/), estado: 'pendente' })
  })

  it('validação de fronteira recusa token, escolha e reconhecimento inválidos', () => {
    const ok = { correspondencia: 'c' + 'a'.repeat(24), impressao: 'b'.repeat(32), escolha: 'contar-par', correcoesReconhecidas: 0 }
    expect(() => validarDecidirCorrespondenciaOcrInput(ok)).not.toThrow()
    expect(() => validarDecidirCorrespondenciaOcrInput({ ...ok, correspondencia: 'x' })).toThrow()
    expect(() => validarDecidirCorrespondenciaOcrInput({ ...ok, escolha: 'apagar' })).toThrow()
    expect(() => validarDecidirCorrespondenciaOcrInput({ ...ok, correcoesReconhecidas: -1 })).toThrow()
    expect(() => validarDecidirCorrespondenciaOcrInput(null)).toThrow()
  })
})
