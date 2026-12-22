import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { ambienteClassificacao, extratoClassificacaoSintetico } from './helpers-classificacao'
import { openDatabase, closeDatabase } from '../../app/persistence/database.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'

/**
 * E2E real: confirmar entidade → editar classificação pela UI real
 * (Tipo Econômico, Categoria, Subcategoria) → ver novo estado → consultar
 * histórico → fechar/reabrir → estado e histórico permanecem →
 * `entidade_definitiva` nunca é tocada pela correção (mesmo padrão de
 * comparação literal de linha usado em classificacao.spec.ts, F3-C).
 */

let tempDir: string

test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-correcao-classificacao-'))
})

test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (error) {
    console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
  }
})

test('Electron real: confirmar -> editar classificação pela UI -> histórico -> fechar/reabrir -> entidade definitiva inalterada', async () => {
  const bytesDocumento = await extratoClassificacaoSintetico()
  const hashAntes = createHash('sha256').update(bytesDocumento).digest('hex')
  const arquivoTemporario = path.join(tempDir, 'banco-a.xlsx')
  writeFileSync(arquivoTemporario, bytesDocumento)

  const dbPath = path.join(tempDir, 'e2e-correcao-classificacao.db')
  const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')

  function lancar() {
    return electron.launch({
      args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'perfil')}`],
      env: ambienteClassificacao(tempDir, dbPath)
    })
  }

  // --- Sessão 1: importa extrato sintético ---
  const sessao1 = await lancar()
  try {
    const window = await sessao1.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await window.getByTestId('nav-adicionar-documentos').click()

    const fileChooserPromise = window.waitForEvent('filechooser')
    await window.getByRole('button', { name: 'Selecionar documentos' }).click()
    const fileChooser = await fileChooserPromise
    await fileChooser.setFiles(arquivoTemporario)
    const item = window.getByTestId('documento-item').first()
    await expect(item.getByTestId('documento-estado')).toContainText('Extrato de conta corrente', { timeout: 20_000 })

    // Promoção automática (pós-F3-F): já aparece em Movimentações sem clique.
    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
    const linha = window.getByTestId('movimentacoes-lista').locator(':scope > li').first()
    await expect(linha).toBeVisible({ timeout: 10_000 })
    //  (organização financeira): sem Categoria/Tipo Econômico, mostra direção
    // observada em vez de "Sem categoria" — nunca inventa finalidade específica.
    await expect(linha.getByTestId(/movimentacao-\d+-tipo-economico/)).toHaveText(/^(Saída|Entrada) (via (PIX|TED|cartão)|não classificada)$/)
  } finally {
    await sessao1.close()
  }

  // --- Snapshot direto do banco: entidade_definitiva ANTES de qualquer correção ---
  const dbAntes = openDatabase(dbPath)
  const transacoesAntes = await listarTransacoesConfirmadas(dbAntes.db)
  const entidadeId = transacoesAntes[0]!.id
  const linhaAntes = dbAntes.sqlite.prepare('SELECT * FROM entidade_definitiva WHERE id = ?').get(entidadeId)
  await closeDatabase(dbAntes)

  // --- Sessão 2: edita a classificação pela UI real, vê novo estado e o histórico ---
  const sessao2 = await lancar()
  try {
    const window = await sessao2.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()

    const linha = window.getByTestId(`movimentacao-${entidadeId}`)
    await expect(linha).toBeVisible({ timeout: 10_000 })

    await linha.getByTestId(`classificacao-editar-${entidadeId}`).click()
    const form = linha.getByTestId(`classificacao-form-${entidadeId}`)
    await expect(form).toBeVisible()

    await form.getByTestId(`classificacao-campo-${entidadeId}-tipoEconomico-valor`).selectOption('Despesa')
    await form.getByTestId(`classificacao-campo-${entidadeId}-categoria-valor`).fill('Alimentação')
    await form.getByTestId(`classificacao-campo-${entidadeId}-subcategoria-valor`).fill('Restaurante')
    await form.getByTestId(`classificacao-salvar-${entidadeId}`).click()

    await expect(form).not.toBeVisible({ timeout: 10_000 })
    await expect(linha.getByTestId(`movimentacao-${entidadeId}-tipo-economico`)).toHaveText('Despesa')
    await expect(linha.getByTestId(`movimentacao-${entidadeId}-categoria`)).toHaveText('Alimentação / Restaurante')

    // Histórico consultado pela UI: 3 campos alterados nesta correção.
    await linha.getByTestId(`classificacao-historico-toggle-${entidadeId}`).click()
    const historico = linha.getByTestId(`classificacao-historico-${entidadeId}`)
    await expect(historico).toBeVisible()
    await expect(historico.locator('li')).toHaveCount(3)
    const textoHistorico = await historico.innerText()
    expect(textoHistorico).toMatch(/Tipo de movimentação.*\(vazio\).*Despesa/s)
    expect(textoHistorico).toMatch(/Categoria.*\(vazio\).*Alimentação/s)
    expect(textoHistorico).toMatch(/Subcategoria.*\(vazio\).*Restaurante/s)

    const textoTela = await window.locator('body').innerText()
    expect(textoTela).not.toMatch(/hash|stack|documentoFisico|processamento|undefined|\[object Object\]/i)
  } finally {
    await sessao2.close()
  }

  // --- Snapshot direto do banco: entidade_definitiva DEPOIS da correção — deve ser idêntica ---
  const dbDepois = openDatabase(dbPath)
  const linhaDepois = dbDepois.sqlite.prepare('SELECT * FROM entidade_definitiva WHERE id = ?').get(entidadeId)
  expect(linhaDepois).toEqual(linhaAntes)

  const classificacao = dbDepois.sqlite
    .prepare('SELECT tipo_economico, categoria, subcategoria, carteira, versao FROM classificacao_financeira WHERE entidade_definitiva_id = ?')
    .get(entidadeId)
  expect(classificacao).toEqual({ tipo_economico: 'Despesa', categoria: 'Alimentação', subcategoria: 'Restaurante', carteira: null, versao: 1 })

  const historicoLinhas = dbDepois.sqlite
    .prepare('SELECT campo, valor_anterior, valor_novo FROM classificacao_historico WHERE entidade_definitiva_id = ? ORDER BY id ASC')
    .all(entidadeId)
  expect(historicoLinhas).toEqual([
    { campo: 'tipoEconomico', valor_anterior: null, valor_novo: 'Despesa' },
    { campo: 'categoria', valor_anterior: null, valor_novo: 'Alimentação' },
    { campo: 'subcategoria', valor_anterior: null, valor_novo: 'Restaurante' }
  ])
  await closeDatabase(dbDepois)

  // --- Sessão 3: fecha/reabre — estado e histórico continuam refletidos pela UI ---
  const sessao3 = await lancar()
  try {
    const window = await sessao3.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()

    const linha = window.getByTestId(`movimentacao-${entidadeId}`)
    await expect(linha).toBeVisible({ timeout: 10_000 })
    await expect(linha.getByTestId(`movimentacao-${entidadeId}-tipo-economico`)).toHaveText('Despesa')
    await expect(linha.getByTestId(`movimentacao-${entidadeId}-categoria`)).toHaveText('Alimentação / Restaurante')

    await linha.getByTestId(`classificacao-historico-toggle-${entidadeId}`).click()
    await expect(linha.getByTestId(`classificacao-historico-${entidadeId}`).locator('li')).toHaveCount(3)
  } finally {
    await sessao3.close()
  }

  const hashDepois = createHash('sha256').update(readFileSync(arquivoTemporario)).digest('hex')
  expect(hashDepois).toBe(hashAntes)
})
