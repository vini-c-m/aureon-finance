import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { ambienteClassificacao } from './helpers-classificacao.js'
import { irParaFinanceiro, irParaMovimentacoes } from './helpers-navegacao.js'

/**
 * Crédito de fatura ambíguo vira decisão na Central de Pendências, no Electron REAL (banco, perfil e dados 100% descartáveis/sintéticos).
 * Antes da decisão nenhum valor muda; "Ver movimentação" leva ao mês e à busca; ao classificar em Movimentações, a pendência, o selo, a nota do mês e o estado
 * "parcial" se resolvem sozinhos pelos mecanismos que já existiam, e o resultado persiste ao reiniciar.
 */
const FEV = { ano: 2026, mes: 2 }
let tempDir: string
test.beforeEach(() => { tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-caso86-')) })
test.afterEach(() => { try { rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* handle do SQLite no Windows */ } })

const dbPath = () => path.join(tempDir, 'caso86.db')
async function lancar(): Promise<{ app: ElectronApplication; w: Page }> {
  const app = await electron.launch({ args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(tempDir, 'perfil')}`], env: { ...ambienteClassificacao(tempDir, dbPath()), AUREON_SEM_CONFIG_PROJETO: 'true', AUREON_FILTRO_VIGENCIA_ITAU: 'desligado' } }) // fatura semeada direto nas tabelas: sem o gate de vigência Itaú (a vigência é coberta no teste de integração, em regime de produção)
  const w = await app.firstWindow()
  await w.waitForLoadState('domcontentloaded')
  await w.setViewportSize({ width: 1600, height: 1000 })
  await expect(w.getByTestId('nav-home')).toBeVisible({ timeout: 30_000 })
  return { app, w }
}

/**
 * Fatura de cartão sintética (Itaú), direto nas tabelas (mesmo recurso de outros E2E). Em duas etapas: o documento com uma compra (que, sem escopo, já gera a sua própria
 * decisão de Itaú — o selo parte de 1) e, depois, o crédito SEM classificação, que acrescenta exatamente uma decisão.
 */
function inserirLancamento(db: InstanceType<typeof Database>, proc: number | bigint, ordem: number, descricao: string, centavos: number): number {
  const agora = '2026-02-20T00:00:00.000Z'
  const reg = db.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'lancamento-fatura-itau', ?, '{}', '{}', ?)").run(proc, ordem, agora).lastInsertRowid
  const item = db.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-fatura-itau', '{}', ?)").run(reg, agora).lastInsertRowid
  const payload = JSON.stringify({ portadorObservado: null, data: '2026-02-12', descricao })
  return Number(db.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', ?, ?, ?, 2026, 2)").run(item, centavos, payload, agora).lastInsertRowid)
}
function semearBase(): number {
  const db = new Database(dbPath())
  try {
    return db.transaction(() => {
      db.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run('doc-itau-sintetico', '2026-02-20T00:00:00.000Z', 'Fatura sintética')
      const proc = db.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'itau-fatura', 'transacoes', 1, ?)").run('doc-itau-sintetico', '2026-02-20T00:00:00.000Z').lastInsertRowid
      return inserirLancamento(db, proc, 0, 'COMPRA SINTETICA ALFA', 5000)
    })()
  } finally { db.close() }
}
function semearCredito(): number {
  const db = new Database(dbPath())
  try {
    const proc = (db.prepare("SELECT id FROM documento_processamento WHERE documento_fisico_id = 'doc-itau-sintetico'").get() as { id: number }).id
    return inserirLancamento(db, proc, 1, 'CREDITO SINTETICO LOJA', -5590)
  } finally { db.close() }
}
const retrato = () => {
  const db = new Database(dbPath(), { readonly: true })
  try { return JSON.stringify(db.prepare('SELECT ed.id, ed.valor_principal_centavos v, cf.tipo_economico t, cf.categoria c FROM entidade_definitiva ed LEFT JOIN classificacao_financeira cf ON cf.entidade_definitiva_id = ed.id ORDER BY ed.id').all()) } finally { db.close() }
}
const mes = (w: Page) => w.evaluate((p) => window.aureon.financeiro.resumoMensal(p), FEV)
const totais = async (w: Page) => { const f = (await mes(w)).fluxo; return { e: f.entradasValor, s: f.saidasValor, r: f.resultadoValor, qe: f.entradasQuantidade, qs: f.saidasQuantidade } }

test('crédito de fatura ambíguo: aparece na Central, nada muda antes da decisão, e classificar em Movimentações resolve pendência, selo, mês e totais', async () => {
  test.setTimeout(240_000)
  let { app, w } = await lancar()
  const ids = { compra: 0, credito: 0 }
  try {
    ids.compra = semearBase()
    await w.reload()
    await w.waitForLoadState('domcontentloaded')
    await expect(w.getByTestId('nav-home')).toBeVisible({ timeout: 30_000 })
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveText('1', { timeout: 20_000 }) // a decisão de Itaú do próprio documento semeado (sem escopo)
    ids.credito = semearCredito()
    await w.reload()
    await w.waitForLoadState('domcontentloaded')
    await expect(w.getByTestId('nav-home')).toBeVisible({ timeout: 30_000 })

    // ===== antes: o crédito é ambíguo, fica fora de Entradas e Saídas e o mês é parcial; o selo conta a decisão (uma vez só) =====
    const antes = await totais(w)
    expect(antes).toEqual({ e: '0.00', s: '50.00', r: '-50.00', qe: 0, qs: 1 })
    expect((await mes(w)).fluxo.ambiguosQuantidade).toBe(1)
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveText('2', { timeout: 20_000 }) // 1 do documento semeado + 1 do crédito (contado uma vez só)
    const bancoAntes = retrato()

    await w.getByTestId('nav-pendencias').click()
    const secao = w.getByTestId('creditos-fatura')
    // a Central abre na visão geral, com um cartão por decisão; o detalhe hospeda a seção completa
    await expect(w.getByTestId('pc-abrir-creditosFaturaAmbiguos')).toHaveAttribute('aria-label', /1 crédito de fatura precisa de decisão/, { timeout: 20_000 })
    await w.getByTestId('pc-abrir-creditosFaturaAmbiguos').click()
    await expect(secao).toBeVisible({ timeout: 20_000 })
    await expect(w.getByTestId('creditos-fatura-cabecalho')).toHaveText('1 crédito de fatura precisa de decisão')
    const cartao = w.getByTestId(`credito-fatura-${ids.credito}`)
    await expect(cartao).toContainText('CREDITO SINTETICO LOJA')
    await expect(cartao).toContainText('R$ 55,90')
    await expect(w.getByTestId(`credito-fatura-detalhe-${ids.credito}`)).toContainText('12/02/2026')
    await expect(w.getByTestId(`credito-fatura-detalhe-${ids.credito}`)).toContainText('lido em fevereiro de 2026')
    await expect(w.getByTestId(`credito-fatura-motivo-${ids.credito}`)).toContainText('não presume que seja estorno')
    await expect(w.getByTestId(`credito-fatura-${ids.compra}`)).toHaveCount(0) // a compra tem direção definida: nunca é pendência

    // ver a pendência não altera nada: mesmos totais, mesmas classificações, mesmo selo
    expect(await totais(w)).toEqual(antes)
    expect(retrato()).toBe(bancoAntes)
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveText('2')

    // ===== "Ver movimentação": mês efetivo + busca textual =====
    await w.getByTestId(`credito-fatura-ver-${ids.credito}`).click()
    const lista = w.getByTestId('movimentacoes-lista')
    const linha = lista.locator(':scope > li').filter({ hasText: 'CREDITO SINTETICO LOJA' })
    await expect(linha).toHaveCount(1, { timeout: 20_000 })
    await expect(linha.getByTestId(`movimentacao-${ids.credito}-fluxo`).or(linha)).toContainText(/Crédito na fatura|ambígu|fora de Entradas/i)

    // ===== decisão da pessoa (nunca presumida): classificar =====
    await linha.getByTestId(`classificacao-editar-${ids.credito}`).click()
    const form = linha.getByTestId(`classificacao-form-${ids.credito}`)
    await form.getByTestId(`classificacao-campo-${ids.credito}-tipoEconomico-valor`).selectOption('Estorno')
    await form.getByTestId(`classificacao-salvar-${ids.credito}`).click()

    // ===== depois: tudo se atualiza sozinho, sem reiniciar =====
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveText('1', { timeout: 20_000 }) // só sobra a decisão do documento semeado
    await expect.poll(async () => (await mes(w)).fluxo.ambiguosQuantidade, { timeout: 20_000 }).toBe(0)
    const depois = { e: '55.90', s: '50.00', r: '5.90', qe: 1, qs: 1 } // Classificado como estorno, passa a ser Entrada do mês
    expect(await totais(w)).toEqual(depois)
    await w.getByTestId('nav-pendencias').click()
    await expect(w.getByTestId('creditos-fatura')).toHaveCount(0, { timeout: 15_000 })
    await irParaFinanceiro(w)
    await expect(w.getByTestId('financeiro-ambiguos')).toHaveCount(0)

    // ===== persiste ao reiniciar =====
    await app.close()
    ;({ app, w } = await lancar())
    expect(await totais(w)).toEqual(depois)
    expect((await mes(w)).fluxo.ambiguosQuantidade).toBe(0)
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveText('1')
    await irParaMovimentacoes(w)
  } finally {
    await app.close().catch(() => undefined)
  }
})

test('desempenho: a leitura da pendência é rápida e não é repetida quando nada mudou (cache por geração)', async () => {
  test.setTimeout(120_000)
  const { app, w } = await lancar()
  try {
    semearBase()
    semearCredito()
    await w.reload()
    await expect(w.getByTestId('nav-home')).toBeVisible({ timeout: 30_000 })
    const medir = (n: number) => w.evaluate(async (vezes) => {
      const t: number[] = []
      for (let i = 0; i < vezes; i++) { const a = performance.now(); await window.aureon.financeiro.creditosFaturaAmbiguos(); t.push(performance.now() - a) }
      return t
    }, n)
    const frio = await medir(1)
    const quente = await medir(20)
    const media = quente.reduce((s, x) => s + x, 0) / quente.length
    console.log(`creditosFaturaAmbiguos: 1ª leitura ${frio[0]!.toFixed(1)} ms; média das 20 seguintes ${media.toFixed(2)} ms`)
    expect(frio[0]!).toBeLessThan(1500)
    expect(media).toBeLessThan(50)
  } finally {
    await app.close()
  }
})
