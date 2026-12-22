import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { decidirLinhaOcr, listarLinhasRevisaoOcr, persistirResultadoOcr } from '../../app/persistence/repositorio-ocr-assistido.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { consultarMovimentacoes } from '../../app/application/consultas.js'
import { resolverRegimeDeLeitura } from '../../app/application/regime-de-leitura.js'
import type { LinhaOcrItau, ResultadoOcrItau } from '../../app/ingestion/itau-ocr/contrato.js'

/**
 * Semântica financeira da fatura Itaú lida por OCR. A direção (Entrada/Saída), o rótulo e as parcelas de Despesas vêm do
 * contrato canônico (`determinarFluxoFinanceiro`) e NUNCA do sinal cru: na fatura, valor POSITIVO é compra (Saída); valor
 * NEGATIVO é crédito de natureza não identificada (`ambiguo`) até o usuário classificar (Estorno, PagamentoFatura, Despesa…).
 * Ambiguidade não vira zero, não vira Entrada nem Saída e não é escondida (aparece em "ambíguos"). Valores simples e conhecidos;
 * 100% sintético; regime de PRODUÇÃO (gates ligados) com a fatura vigente pela confirmação humana.
 */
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
    chaveSolicitacao: `chave-p105-${String(++seq).padStart(6, '0')}`
  })
}
const regime = () => resolverRegimeDeLeitura(opened.db, { modoTeste: false, env: {} })
async function lista() {
  return consultarMovimentacoes(opened.db, MARCO, await regime())
}
const item = async (n: number) => (await lista()).find((m) => m.descricao === `ITEM ${n}`)!
async function marco() {
  const f = await obterFinanceiroMensal(opened.db, MARCO, await regime())
  const d = f.despesasIdentificadas
  return {
    entradas: f.fluxo.entradasValor,
    entradasQtd: f.fluxo.entradasQuantidade,
    saidas: f.fluxo.saidasValor,
    saidasQtd: f.fluxo.saidasQuantidade,
    resultado: f.fluxo.resultadoValor,
    ambiguos: [f.fluxo.ambiguosQuantidade, f.fluxo.ambiguosValor],
    despesasTotal: d.total,
    compraFaturaItau: d.parcelas.compraFaturaItau,
    despesaExplicita: d.parcelas.despesaExplicita,
    creditosAmbiguos: d.foraDoSubtotal.creditosFaturaAmbiguos,
    estornos: d.foraDoSubtotal.estornos,
    pagamentosSemVinculo: d.cobertura.pagamentosCartaoSemVinculoComprovado
  }
}
async function classificar(n: number, tipo: 'Estorno' | 'PagamentoFatura' | 'Despesa') {
  const m = await item(n)
  await corrigirClassificacao(opened.db, m.id, m.versao, { tipoEconomico: { acao: 'definir', valor: tipo } })
}

describe('Compra/crédito/pagamento de fatura no fluxo OCR seguem o contrato canônico, não o sinal bruto', () => {
  beforeEach(async () => {
    await persistirResultadoOcr(opened.db, resultado())
  })

  it('1. compra confirmada (+100): é Saída — nunca Entrada, nem no rótulo; entra em Despesas', async () => {
    await confirmar(0)
    const m = await item(1)
    expect(m.direcaoObservada).toBe('entrada') // sinal cru: a convenção da fatura é oposta — por isso nunca é usado para exibir
    expect(m.fluxoFinanceiro).toEqual({ tipo: 'saida' })
    expect(m.apresentacaoAusente).toEqual({ principal: 'Saída não classificada', secundario: null, meio: null })
    expect(await marco()).toMatchObject({
      entradas: '0.00',
      entradasQtd: 0,
      saidas: '100.00',
      saidasQtd: 1,
      resultado: '-100.00',
      despesasTotal: '100.00',
      compraFaturaItau: { quantidade: 1, total: '100.00' }
    })
  })

  it('4 e 5. valor negativo confirmado (crédito/compra com sinal OCR oposto): NÃO vira zero, Entrada, Saída nem rótulo de direção; é declarado como ambíguo', async () => {
    await confirmar(0)
    await confirmar(1)
    const m = await item(2)
    expect(m.fluxoFinanceiro).toEqual({ tipo: 'ambiguo', motivo: 'credito-fatura-sem-contrato' })
    expect(m.apresentacaoAusente).toEqual({ principal: 'Crédito na fatura', secundario: 'Natureza não identificada (pagamento, estorno ou ajuste)', meio: null })
    expect(`${m.apresentacaoAusente!.principal} ${m.apresentacaoAusente!.secundario}`).not.toMatch(/entrada|saída|saida/i)
    const f = await marco()
    // Totais NÃO são afetados pelo ambíguo; ele é contado à parte (nunca zero) e declarado em Despesas como crédito ambíguo.
    expect(f).toMatchObject({ entradas: '0.00', saidas: '100.00', saidasQtd: 1, resultado: '-100.00', ambiguos: [1, '30.00'], creditosAmbiguos: { quantidade: 1, total: '30.00' } })
    expect(f.despesasTotal).toBe('100.00')
  })

  it('3. crédito identificado como Estorno: sai de "ambíguo", conta como Entrada e é declarado como estorno', async () => {
    await confirmar(0)
    await confirmar(1)
    await classificar(2, 'Estorno')
    expect((await item(2)).fluxoFinanceiro).toEqual({ tipo: 'entrada', estorno: true })
    expect(await marco()).toMatchObject({ entradas: '30.00', saidas: '100.00', resultado: '-70.00', ambiguos: [0, '0.00'], estornos: { quantidade: 1, total: '30.00' } })
  })

  it('2. pagamento de fatura (−50 → PagamentoFatura): fora de Entradas/Saídas e da despesa econômica; a compra não duplica', async () => {
    await confirmar(0)
    await confirmar(2)
    expect((await item(3)).fluxoFinanceiro.tipo).toBe('ambiguo') // antes de classificar: indeterminado, nunca "Saída"
    await classificar(3, 'PagamentoFatura')
    expect((await item(3)).fluxoFinanceiro).toEqual({ tipo: 'excluido', motivo: 'PagamentoFatura' })
    const f = await marco()
    expect(f).toMatchObject({ entradas: '0.00', saidas: '100.00', saidasQtd: 1, despesasTotal: '100.00', pagamentosSemVinculo: { quantidade: 1, total: '50.00' } })
  })

  it('5. compra com sinal OCR oposto (−20) identificada pelo usuário como Despesa: passa a Saída pela natureza, pelo valor absoluto', async () => {
    await confirmar(0)
    await confirmar(3)
    await classificar(4, 'Despesa')
    expect((await item(4)).fluxoFinanceiro).toEqual({ tipo: 'saida' })
    expect(await marco()).toMatchObject({ entradas: '0.00', saidas: '120.00', saidasQtd: 2, despesaExplicita: { quantidade: 1, total: '20.00' } })
  })

  it('6 e 7. reinício: a semântica permanece e a compra OCR confirmada continua entrando com o filtro Itaú ligado', async () => {
    await confirmar(0)
    await confirmar(1)
    await classificar(2, 'Estorno')
    expect((await regime()).filtroVigenciaItau).toBe(true)
    const antes = await marco()
    await closeDatabase(opened)
    opened = openDatabase(dbPath)
    expect(await marco()).toEqual(antes)
    expect((await item(1)).apresentacaoAusente?.principal).toBe('Saída não classificada')
    expect((await item(2)).fluxoFinanceiro).toEqual({ tipo: 'entrada', estorno: true })
  })
})
