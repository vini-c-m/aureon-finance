import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'
import { ambienteClassificacao } from './helpers-classificacao'
import { formatarMoedaExibicao } from '../../app/renderer/src/format'

/**
 *  (auditoria final independente, 10/11/2026) — Electron REAL, banco/perfil descartáveis, extrato 100% SINTÉTICO com os mesmos números do achado
 * Entradas R$ 10.500,00 · Saídas R$ 7.562,41 · Resultado R$ 2.937,59, com um PIX de R$ 6.000,00 sem finalidade.
 * Depois de confirmar uma decisão na gaveta, TODAS as superfícies mostram o mesmo estado da consulta atual (`financeiro.resumoMensal`), sem trocar de aba nem reiniciar:
 * Resumo (KPIs, contagens, pizza), faixa, cabeçalho da gaveta, selo do menu, Movimentações, Central de Pendências e Home. Cobre mudança de natureza (PIX → transferência),
 * categoria em lote, desfazer e persistência após reiniciar. Nenhum valor esperado do "depois" é ajustado à tela: o oráculo é sempre a consulta do próprio aplicativo. Requer `npm run build`.
 */
const ABRIL = { ano: 2026, mes: 4 }
const linhas = [
  ['03/04/2026', 'Entrada sintetica', 'Origem sintetica', '50001', '10.500,00', 'Entrada'],
  ['05/04/2026', 'PIX ENVIADO', 'PESSOA TRES SINTETICA', '40001', '-6000,00', 'Saída'],
  ['06/04/2026', 'PIX ENVIADO', 'PESSOA UM SINTETICA', '40002', '-150,00', 'Saída'],
  ['10/04/2026', 'COMPRA LOTE SINTETICA', 'LOJA LOTE SINTETICA', '30000', '-300,00', 'Saída'],
  ['11/04/2026', 'COMPRA LOTE SINTETICA', 'LOJA LOTE SINTETICA', '30001', '-300,00', 'Saída'],
  ['12/04/2026', 'Compra sintetica unica', 'Estabelecimento sintetico', '20001', '-812,41', 'Saída']
]

let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-af01-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

async function lancar(): Promise<{ app: ElectronApplication; w: Page }> {
  const dbPath = path.join(tempDir, 'af01.db')
  const app = await electron.launch({ args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(tempDir, 'perfil')}`], env: { ...ambienteClassificacao(tempDir, dbPath), AUREON_SEM_CONFIG_PROJETO: 'true' } })
  const w = await app.firstWindow()
  await w.waitForLoadState('domcontentloaded')
  await w.setViewportSize({ width: 1600, height: 1000 })
  return { app, w }
}

const consulta = (w: Page) => w.evaluate((p) => window.aureon.financeiro.resumoMensal(p), ABRIL)
const decisoesPrecisam = (w: Page) => w.evaluate(async () => (await window.aureon.revisaoLote.obter()) as unknown as { estado: string; resumo: { pixTedMateriais?: { quantidade: number } } }).then((r) => r.resumo.pixTedMateriais?.quantidade ?? 0)

/** O Resumo do mês mostra exatamente o que a consulta atual devolve (valores, contagens e categorias). */
async function resumoIgualAConsulta(w: Page) {
  const r = await consulta(w)
  await expect(w.getByTestId('financeiro-entradas')).toContainText(formatarMoedaExibicao(r.fluxo.entradasValor), { timeout: 15_000 })
  await expect(w.getByTestId('financeiro-saidas')).toContainText(formatarMoedaExibicao(r.fluxo.saidasValor), { timeout: 15_000 })
  await expect(w.getByTestId('financeiro-resultado')).toContainText(formatarMoedaExibicao(r.fluxo.resultadoValor), { timeout: 15_000 })
  await expect(w.locator('.fin-mes__valor--saidas .fin-mes__aux')).toHaveText(`${r.fluxo.saidasQuantidade} ${r.fluxo.saidasQuantidade === 1 ? 'movimentação' : 'movimentações'}`)
  for (const c of r.despesasPorCategoria) await expect(w.getByTestId(`financeiro-categoria-${c.categoria}`)).toContainText(formatarMoedaExibicao(c.valor), { timeout: 15_000 })
  if (r.despesasPorCategoria.length === 0) await expect(w.getByTestId('financeiro-despesas-categoria')).toHaveCount(0)
  return r
}

async function importar(w: Page) {
  const arquivo = path.join(tempDir, 'extrato-sintetico.xlsx')
  writeFileSync(arquivo, await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ...linhas]))
  await w.getByTestId('nav-adicionar-documentos').click()
  await w.getByTestId('input-arquivo').setInputFiles(arquivo)
  await expect(w.getByTestId('documento-item').last().getByTestId('documento-estado')).toContainText('Extrato de conta corrente', { timeout: 30_000 })
}

async function irParaResumo(w: Page) {
  await w.getByTestId('nav-movimentacoes').click()
  await w.getByTestId('aba-financeiro').click()
  await expect(w.getByTestId('financeiro-resumo')).toBeVisible({ timeout: 20_000 })
}

test('Decisão na gaveta atualiza Resumo, contagens, selo, Movimentações, Central e Home sem trocar de aba; persiste ao reiniciar', async () => {
  test.setTimeout(300_000)
  const s1 = await lancar()
  let categoriaDoLote = ''
  try {
    const w = s1.w
    await importar(w)
    await irParaResumo(w)

    // ===== estado inicial: os números do achado =====
    await expect(w.getByTestId('financeiro-entradas')).toContainText('R$ 10.500,00', { timeout: 15_000 })
    await expect(w.getByTestId('financeiro-saidas')).toContainText('R$ 7.562,41')
    await expect(w.getByTestId('financeiro-resultado')).toContainText('R$ 2.937,59')
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveText('1')
    await expect(w.getByTestId('faixa-precisa')).toContainText('1 decisão precisa de você')

    // ===== gaveta de pendências aberta SOBRE o Resumo: tudo abaixo acontece sem trocar de aba =====
    await w.getByTestId('faixa-precisa').click()
    const gaveta = w.getByTestId('gaveta-pendencias')
    await expect(gaveta.getByTestId('pendencias-cabecalho')).toContainText('1 decisão precisa de você', { timeout: 20_000 })
    // O parágrafo usa a mesma moeda brasileira do cartão logo abaixo
    await expect(gaveta.getByTestId('revisao-pix-material-explicacao')).toContainText('R$ 6.000,00 no total')
    await expect(gaveta.getByTestId('revisao-pix-material-explicacao')).not.toContainText('6000.00')

    // ----- categoria em lote (duas compras idênticas): a pizza do Resumo por trás ganha a categoria; Entradas/Saídas/Resultado não mudam -----
    const grupoLote = gaveta.getByTestId('revisao-lote').locator('li[data-testid^="lote-grupo-g"]', { hasText: 'LOJA LOTE' })
    await expect(grupoLote).toBeVisible({ timeout: 20_000 })
    const refLote = (await grupoLote.getAttribute('data-testid'))!.replace('lote-grupo-', '')
    await gaveta.getByTestId(`lote-grupo-${refLote}-decidir`).click()
    const cat = gaveta.getByTestId(`lote-grupo-${refLote}-categoria`)
    categoriaDoLote = (await cat.locator('option').nth(1).getAttribute('value')) as string
    await cat.selectOption(categoriaDoLote)
    const sub = gaveta.getByTestId(`lote-grupo-${refLote}-subcategoria`)
    await sub.selectOption((await sub.locator('option').nth(1).getAttribute('value')) as string)
    await gaveta.getByTestId(`lote-grupo-${refLote}-previa`).click()
    await expect(gaveta.getByTestId(`lote-grupo-${refLote}-confirmacao`)).toContainText('2')
    await gaveta.getByTestId(`lote-grupo-${refLote}-confirmar`).click()
    await expect.poll(async () => (await consulta(w)).despesasPorCategoria.find((c) => c.categoria === categoriaDoLote)?.valor, { timeout: 30_000 }).toBe('600.00')
    const r2 = await resumoIgualAConsulta(w)
    expect(r2.fluxo.saidasValor).toBe('7562.41') // categoria não muda Entradas/Saídas/Resultado
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveText('1') // o PIX continua pendente

    // ----- PIX material → transferência entre contas próprias -----
    const decidirPix = async () => {
      const grupo = gaveta.getByTestId('revisao-pix-material').locator('li[data-testid^="lote-grupo-g"]').first()
      await expect(grupo).toBeVisible({ timeout: 20_000 })
      const ref = (await grupo.getAttribute('data-testid'))!.replace('lote-grupo-', '')
      await gaveta.getByTestId(`lote-grupo-${ref}-decidir`).click()
      await gaveta.getByTestId(`lote-grupo-${ref}-natureza`).selectOption('TransferenciaInterna')
      await gaveta.getByTestId(`lote-grupo-${ref}-previa`).click()
      await expect(gaveta.getByTestId(`lote-grupo-${ref}-fluxo`)).toContainText('MUDA os totais')
      await gaveta.getByTestId(`lote-grupo-${ref}-confirmar`).click()
      await expect.poll(() => decisoesPrecisam(w), { timeout: 30_000 }).toBe(0) // o banco registrou
    }
    await decidirPix()
    const depoisPix = await consulta(w)
    expect(depoisPix.fluxo.saidasValor).toBe('1562.41')
    expect(depoisPix.fluxo.resultadoValor).toBe('8937.59')

    // COM A GAVETA AINDA ABERTA: cabeçalho da gaveta, selo do menu e o Resumo por trás já mostram o estado novo
    await expect(gaveta.getByTestId('decisoes-despesas-vazio')).toBeVisible({ timeout: 15_000 }) // "Nenhuma decisão pendente em Despesas"
    await expect(gaveta.getByTestId('pendencias-cabecalho')).toHaveCount(0)
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveCount(0)
    await resumoIgualAConsulta(w)
    await expect(w.getByTestId('financeiro-saidas')).toContainText('R$ 1.562,41')
    await expect(w.getByTestId('financeiro-resultado')).toContainText('R$ 8.937,59')

    // ----- desfazer a decisão do PIX: os totais e as contagens voltam na hora, ainda com a gaveta aberta -----
    const lotePix = gaveta.getByTestId('revisao-lote-recentes').locator('li[data-testid^="lote-recente-"]', { hasText: 'PESSOA TRES' })
    const refRecente = (await lotePix.getAttribute('data-testid'))!.replace('lote-recente-', '')
    await gaveta.getByTestId(`lote-recente-${refRecente}-desfazer`).click()
    await gaveta.getByTestId(`lote-recente-${refRecente}-confirmar`).click()
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveText('1', { timeout: 15_000 })
    await expect(gaveta.getByTestId('pendencias-cabecalho')).toContainText('1 decisão precisa de você', { timeout: 15_000 })
    const r3 = await resumoIgualAConsulta(w)
    expect(r3.fluxo.saidasValor).toBe('7562.41')

    // ----- refaz a decisão (estado final do cenário) e fecha com Esc: nada volta ao valor antigo -----
    await decidirPix()
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveCount(0, { timeout: 15_000 })
    await w.keyboard.press('Escape')
    await expect(gaveta).toHaveCount(0)
    await expect(w.getByTestId('faixa-calma')).toBeVisible({ timeout: 15_000 })
    const final = await resumoIgualAConsulta(w)
    expect(final.fluxo.saidasValor).toBe('1562.41')
    await expect(w.getByTestId('financeiro-saidas')).not.toContainText('7.562,41')

    // ===== demais superfícies: Movimentações, Central de Pendências e Home concordam com a mesma consulta =====
    await w.getByTestId('aba-movimentacoes').click()
    await expect(w.getByTestId('despesas-kpi-saidas')).toContainText(formatarMoedaExibicao(final.fluxo.saidasValor), { timeout: 20_000 })
    await expect(w.getByTestId('despesas-kpi-entradas')).toContainText(formatarMoedaExibicao(final.fluxo.entradasValor))
    await expect(w.getByTestId('faixa-calma')).toBeVisible()

    await w.getByTestId('nav-pendencias').click()
    await expect(w.getByTestId('pendencias-vazio')).toBeVisible({ timeout: 20_000 })
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveCount(0)

    await w.getByTestId('nav-home').click()
    await expect(w.getByTestId('home-fluxo-saidas')).toContainText(formatarMoedaExibicao(final.fluxo.saidasValor), { timeout: 20_000 })
    await expect(w.getByTestId('home-fluxo-entradas')).toContainText(formatarMoedaExibicao(final.fluxo.entradasValor))
  } finally {
    await s1.app.close()
  }

  // ===== persistência: reiniciar mostra os mesmos números, sem a decisão voltar =====
  const s2 = await lancar()
  try {
    const w = s2.w
    await irParaResumo(w)
    const r = await resumoIgualAConsulta(w)
    expect(r.fluxo.entradasValor).toBe('10500.00')
    expect(r.fluxo.saidasValor).toBe('1562.41')
    expect(r.fluxo.resultadoValor).toBe('8937.59')
    expect(r.despesasPorCategoria.find((c) => c.categoria === categoriaDoLote)?.valor).toBe('600.00')
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveCount(0)
    await expect(w.getByTestId('faixa-calma')).toBeVisible({ timeout: 15_000 })
  } finally {
    await s2.app.close()
  }
})

test('Decisão em lote com a gaveta aberta em Movimentações atualiza a lista e os totais do recorte na hora', async () => {
  test.setTimeout(240_000)
  const { app, w } = await lancar()
  try {
    await importar(w)
    await w.getByTestId('nav-movimentacoes').click()
    await w.getByTestId('aba-movimentacoes').click()
    await expect(w.getByTestId('despesas-resumo')).toContainText('6 movimentações', { timeout: 20_000 })
    await expect(w.getByTestId('despesas-kpi-saidas')).toContainText('R$ 7.562,41', { timeout: 15_000 })

    await w.getByTestId('faixa-precisa').click()
    const gaveta = w.getByTestId('gaveta-pendencias')
    const grupo = gaveta.getByTestId('revisao-pix-material').locator('li[data-testid^="lote-grupo-g"]').first()
    await expect(grupo).toBeVisible({ timeout: 20_000 })
    const ref = (await grupo.getAttribute('data-testid'))!.replace('lote-grupo-', '')
    await gaveta.getByTestId(`lote-grupo-${ref}-decidir`).click()
    await gaveta.getByTestId(`lote-grupo-${ref}-natureza`).selectOption('TransferenciaInterna')
    await gaveta.getByTestId(`lote-grupo-${ref}-previa`).click()
    await gaveta.getByTestId(`lote-grupo-${ref}-confirmar`).click()
    await expect.poll(async () => (await consulta(w)).fluxo.saidasValor, { timeout: 30_000 }).toBe('1562.41') // o banco registrou

    // gaveta ainda aberta: os totais do recorte e o selo já são os da consulta
    await expect(w.getByTestId('despesas-kpi-saidas')).toContainText('R$ 1.562,41', { timeout: 15_000 })
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveCount(0)
    await w.keyboard.press('Escape')
    await expect(w.getByTestId('despesas-kpi-saidas')).toContainText('R$ 1.562,41')
    await expect(w.getByTestId('faixa-calma')).toBeVisible({ timeout: 15_000 })
  } finally {
    await app.close()
  }
})
