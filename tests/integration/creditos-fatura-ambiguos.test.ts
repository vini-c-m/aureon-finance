import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { decidirLinhaOcr, listarLinhasRevisaoOcr, persistirResultadoOcr } from '../../app/persistence/repositorio-ocr-assistido.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { consultarMovimentacoes } from '../../app/application/consultas.js'
import { obterCreditosFaturaAmbiguos } from '../../app/application/creditos-fatura-ambiguos.js'
import { resolverRegimeDeLeitura } from '../../app/application/regime-de-leitura.js'
import type { LinhaOcrItau, ResultadoOcrItau } from '../../app/ingestion/itau-ocr/contrato.js'

const DOC = 'c'.repeat(64)
const MARCO = { ano: 2026, mes: 3 }

function linha(ordem: number, valorReais: number): LinhaOcrItau {
  const bbox = { x: 100, y: 200 + ordem * 70, largura: 700, altura: 65 }
  const sugestao = { data: `0${ordem + 1}/03`, descricao: `ITEM ${ordem + 1}`, parcela: null, valorReais, sinal: valorReais < 0 ? ('negativo' as const) : ('positivo' as const) }
  const valorTexto = valorReais.toFixed(2).replace('.', ',')
  return {
    chave: `1:e:${ordem}`,
    documentoFisicoId: DOC,
    pagina: 1,
    bbox,
    secao: 'lancamentos-atuais',
    classificacao: 'B', // Classe A entra sozinha; estes testes cobrem a decisão humana (classe B)
    motivoRetencao: 'ambiguidade-critica',
    sugestao,
    evidencias: [
      { campo: 'data', bbox, textoEscolhido: sugestao.data, origem: 'ocr', motivoRetencao: null, leituras: [{ texto: sugestao.data, confianca: 90, variante: 'cinza-contraste' }] },
      { campo: 'descricao', bbox, textoEscolhido: sugestao.descricao, origem: 'ocr', motivoRetencao: null, leituras: [{ texto: sugestao.descricao, confianca: 80, variante: 'cinza-contraste' }] },
      { campo: 'valor', bbox, textoEscolhido: valorTexto, origem: 'ocr', motivoRetencao: null, leituras: [{ texto: valorTexto, confianca: 90, variante: 'cinza-contraste' }] }
    ],
    recortePng: new Uint8Array([137, 80, 78, 71])
  }
}

const VALORES = [100, -30, -50, -20] // compra; crédito a identificar (→ Estorno); pagamento (→ PagamentoFatura); compra com sinal OCR oposto (→ Despesa)

function resultado(): ResultadoOcrItau {
  return {
    documentoFisicoId: DOC,
    paginas: 1,
    paginasVazias: [],
    linhasDocumentais: VALORES.length,
    lancamentosAtuais: VALORES.length,
    classificacoes: { A: VALORES.length, B: 0, C: 0 },
    vencimento: '2026-03-10',
    totalImpressoCentavos: null,
    linhas: VALORES.map((v, i) => linha(i, v))
  }
}

let pasta: string
let dbPath: string
let opened: OpenedDatabase
let seq = 0
beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-p105-'))
  dbPath = path.join(pasta, 'teste.db')
  opened = openDatabase(dbPath)
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

async function confirmar(ordem: number) {
  const { linhas } = await listarLinhasRevisaoOcr(opened.db, DOC)
  const l = linhas[ordem]!
  const v = VALORES[ordem]!
  await decidirLinhaOcr(opened.db, {
    linhaId: l.id,
    tipo: 'confirmada',
    campos: { data: `0${ordem + 1}/03`, descricao: `ITEM ${ordem + 1}`, parcela: null, valorReais: v, sinal: v < 0 ? 'negativo' : 'positivo' },
    versaoEsperada: 0,
    chaveSolicitacao: `chave-caso86-${String(++seq).padStart(6, '0')}`
  })
}
const regime = () => resolverRegimeDeLeitura(opened.db, { modoTeste: false, env: {} })
const mes = async () => obterFinanceiroMensal(opened.db, MARCO, await regime())
const lista = async () => consultarMovimentacoes(opened.db, MARCO, await regime())
const totais = (f: Awaited<ReturnType<typeof mes>>) => ({ entradas: f.fluxo.entradasValor, saidas: f.fluxo.saidasValor, resultado: f.fluxo.resultadoValor, qtdE: f.fluxo.entradasQuantidade, qtdS: f.fluxo.saidasQuantidade })
const instantaneo = () => JSON.stringify(opened.sqlite.prepare("SELECT ed.id, ed.valor_principal_centavos v, cf.tipo_economico t, cf.categoria c FROM entidade_definitiva ed LEFT JOIN classificacao_financeira cf ON cf.entidade_definitiva_id = ed.id ORDER BY ed.id").all())

/**
 * Créditos de fatura ambíguos viram decisão na Central. A leitura reaproveita o `fluxoFinanceiro` do motor (nada é reescrito), é somente leitura (nenhum valor nem
 * classificação muda) e some sozinha quando a pessoa classifica. 100% sintético, regime de PRODUÇÃO.
 */
describe('Créditos de fatura ambíguos: lista, não altera nada e se resolve pela classificação', () => {
  beforeEach(async () => {
    await persistirResultadoOcr(opened.db, resultado())
    await confirmar(0) // compra +100 → Saída
    await confirmar(1) // crédito −30 → ambíguo
  })

  it('lista exatamente o crédito ambíguo (estabelecimento, valor, data, competência efetiva, motivo) e não presume estorno', async () => {
    const r = await obterCreditosFaturaAmbiguos(opened.db, await regime())
    expect(r.estado).toBe('ok')
    if (r.estado !== 'ok') return
    expect(r.abertos).toHaveLength(1)
    const c = r.abertos[0]!
    expect(c).toMatchObject({ estabelecimento: 'ITEM 2', valor: '-30.00', motivo: 'credito-fatura-sem-contrato', competencia: MARCO })
    expect(c.data).toMatch(/03/)
    // o conjunto é o MESMO que o motor declara como ambíguo no mês (contador do mês = pendência)
    expect(r.abertos.map((a) => a.id)).toEqual((await lista()).filter((m) => m.fluxoFinanceiro.tipo === 'ambiguo').map((m) => m.id))
    expect((await mes()).fluxo.ambiguosQuantidade).toBe(r.abertos.length)
    // compra confirmada (saída) e qualquer movimentação com direção definida nunca entram
    expect(r.abertos.some((a) => a.estabelecimento === 'ITEM 1')).toBe(false)
  })

  it('somente leitura: nenhum valor, classificação, total ou estado do mês muda por listar (e a lista é idempotente)', async () => {
    const antesBanco = instantaneo()
    const antesTotais = totais(await mes())
    const a = await obterCreditosFaturaAmbiguos(opened.db, await regime())
    const b = await obterCreditosFaturaAmbiguos(opened.db, await regime())
    expect(b).toEqual(a)
    expect(instantaneo()).toBe(antesBanco)
    expect(totais(await mes())).toEqual(antesTotais)
    expect(antesTotais).toMatchObject({ entradas: '0.00', saidas: '100.00', resultado: '-100.00' }) // o crédito segue fora de Entradas/Saídas
    expect((await mes()).fluxo.ambiguosQuantidade).toBe(1) // o sinal que torna o mês "parcial" segue igual
  })

  it('resolução completa: ao classificar, a pendência some, o contador do mês zera (o sinal de mês parcial some)', async () => {
    const m = (await lista()).find((x) => x.descricao === 'ITEM 2')!
    await corrigirClassificacao(opened.db, m.id, m.versao, { tipoEconomico: { acao: 'definir', valor: 'Estorno' } })
    const r = await obterCreditosFaturaAmbiguos(opened.db, await regime())
    expect(r).toEqual({ estado: 'ok', abertos: [] })
    const f = await mes()
    expect(f.fluxo.ambiguosQuantidade).toBe(0)
    expect(totais(f)).toMatchObject({ entradas: '30.00', saidas: '100.00', resultado: '-70.00', qtdE: 1 }) // Classificado como estorno, é Entrada
    expect((await lista()).find((x) => x.descricao === 'ITEM 2')!.fluxoFinanceiro).toEqual({ tipo: 'entrada', estorno: true })
    expect(f.fluxo.estornos).toEqual({ quantidade: 1, valor: '30.00' })
  })

  it('classificar de outro jeito (Despesa) também resolve, pela mesma regra do motor — o Aureon não impõe estorno', async () => {
    const m = (await lista()).find((x) => x.descricao === 'ITEM 2')!
    await corrigirClassificacao(opened.db, m.id, m.versao, { tipoEconomico: { acao: 'definir', valor: 'Despesa' } })
    expect(await obterCreditosFaturaAmbiguos(opened.db, await regime())).toEqual({ estado: 'ok', abertos: [] })
    expect((await mes()).fluxo.ambiguosQuantidade).toBe(0)
  })

  it('falha de leitura nunca vira "nenhuma pendência"', async () => {
    const quebrado = { selectFrom: () => { throw new Error('falha-simulada') } } as unknown as typeof opened.db
    expect(await obterCreditosFaturaAmbiguos(quebrado, {})).toEqual({ estado: 'erro' })
  })
})
