import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { ambienteClassificacao, extratoClassificacaoSintetico } from './helpers-classificacao'
import { openDatabase, closeDatabase } from '../../app/persistence/database.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { extrairRegistrosBancoA } from '../../app/ingestion/banco-a/extrair.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { importarRegras } from '../../app/persistence/repositorio-regras.js'

/**
 * E2E real: prova a LIGAÇÃO do motor de regra ao app real
 * documento sintético → regra válida (seed explícita, categoria
 * sintética de teste, nunca a taxonomia real do usuário) → categoria
 * aparece em Movimentações com o indicador "Categoria sugerida por
 * regra" → corrigir manualmente pela UI → fechar/reabrir → correção
 * manual prevalece e persiste.
 *
 * A palavra-chave da regra semeada é derivada da descrição sintética
 * do primeiro lançamento (nunca hardcoded/impressa) — só para tornar o
 * match determinístico neste teste; a categoria/subcategoria alvo é
 * puramente sintética ("Teste E2E"/"Regra Aplicada"), nunca confundida com
 * Plano de Contas do usuário. Este teste não lê o corpus real.
 */

let tempDir: string

test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-classificacao-automatica-'))
})

test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (error) {
    console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
  }
})

test('Electron real: documento sintético -> regra válida -> categoria em Movimentações -> corrigir manualmente -> fechar/reabrir -> correção permanece', async () => {
  const bytesDocumento = await extratoClassificacaoSintetico()
  const hashAntes = createHash('sha256').update(bytesDocumento).digest('hex')
  const arquivoTemporario = path.join(tempDir, 'banco-a.xlsx')
  writeFileSync(arquivoTemporario, bytesDocumento)

  // Palavra-chave derivada em memória — nunca logada nem comparada como assertion de texto.
  // Usa a descrição COMPLETA (não só a primeira palavra) e escolhe a primeira que não é
  // substring de nenhuma outra descrição do exemplar — evita match acidental em mais de um
  // lançamento sintético quando dois começam com o mesmo prefixo genérico.
  const registros = (await extrairRegistrosBancoA(new Uint8Array(bytesDocumento))).registros
  const descricoesNormalizadas = registros.map((r) => r.descricaoLancamento.trim().toLowerCase())
  const indiceAlvo = descricoesNormalizadas.findIndex(
    (desc, indice) => desc.length > 0 && descricoesNormalizadas.every((outra, j) => j === indice || !outra.includes(desc))
  )
  expect(indiceAlvo).toBeGreaterThanOrEqual(0)
  const palavraChave = descricoesNormalizadas[indiceAlvo]!

  const CATEGORIA_TESTE = 'Teste E2E'
  const SUBCATEGORIA_TESTE = 'Regra Aplicada'
  const CATEGORIA_MANUAL = 'Correção Manual'
  const SUBCATEGORIA_MANUAL = 'Subcategoria Manual'

  const dbPath = path.join(tempDir, 'e2e-classificacao-automatica.db')
  const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')

  function lancar() {
    return electron.launch({
      args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'perfil')}`],
      env: ambienteClassificacao(tempDir, dbPath)
    })
  }

  // --- Seed explícita da regra, ANTES de qualquer sessão Electron ---
  const dbSeed = openDatabase(dbPath)
  await importarTaxonomia(dbSeed.db, [{ categoria: CATEGORIA_TESTE, subcategoria: SUBCATEGORIA_TESTE }])
  await importarRegras(dbSeed.db, [{ palavraChave, categoria: CATEGORIA_TESTE, subcategoria: SUBCATEGORIA_TESTE }])
  await closeDatabase(dbSeed)

  // --- Sessão 1: importa o documento sintético ---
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

    // Promoção automática (pós-F3-F): as 7 movimentações sintéticas já
    // viraram entidade definitiva sozinhas, sem passar por Pendências. Localiza a linha do item
    // semeado com a regra sintética pelo texto de categoria (distintivo, nunca por posição).
    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
    await expect(window.getByTestId('movimentacoes-lista').locator(':scope > li')).toHaveCount(7, { timeout: 10_000 })
    const linha = window.getByTestId('movimentacoes-lista').locator(':scope > li').filter({ hasText: CATEGORIA_TESTE })
    await expect(linha).toHaveCount(1)

    // Motor ligado ao fluxo real: categoria já aparece sem nenhuma ação manual.
    await expect(linha.getByTestId(/movimentacao-\d+-categoria/)).toHaveText(`${CATEGORIA_TESTE} / ${SUBCATEGORIA_TESTE}`)
    await expect(linha.getByTestId(/classificacao-origem-regra-\d+/)).toHaveText('Classificado automaticamente')

    const textoTela = await window.locator('body').innerText()
    expect(textoTela).not.toMatch(/hash|stack|documentoFisico|processamento|undefined|\[object Object\]/i)
  } finally {
    await sessao1.close()
  }

  const dbAposConfirmacao = openDatabase(dbPath)
  const transacoes = await listarTransacoesConfirmadas(dbAposConfirmacao.db)
  expect(transacoes).toHaveLength(7)
  const entidadeSemeada = transacoes.find((t) => t.categoria === CATEGORIA_TESTE)!
  expect(entidadeSemeada).toMatchObject({ categoria: CATEGORIA_TESTE, subcategoria: SUBCATEGORIA_TESTE, origem: 'regra' })
  const entidadeId = entidadeSemeada.id
  await closeDatabase(dbAposConfirmacao)

  // --- Sessão 2: corrige manualmente pela UI real — deve prevalecer sobre a regra ---
  const sessao2 = await lancar()
  try {
    const window = await sessao2.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()

    const linha = window.getByTestId(`movimentacao-${entidadeId}`)
    await expect(linha).toBeVisible({ timeout: 10_000 })
    await expect(linha.getByTestId(`classificacao-origem-regra-${entidadeId}`)).toBeVisible()

    await linha.getByTestId(`classificacao-editar-${entidadeId}`).click()
    const form = linha.getByTestId(`classificacao-form-${entidadeId}`)
    await expect(form).toBeVisible()

    await form.getByTestId(`classificacao-campo-${entidadeId}-categoria-valor`).fill(CATEGORIA_MANUAL)
    await form.getByTestId(`classificacao-campo-${entidadeId}-subcategoria-valor`).fill(SUBCATEGORIA_MANUAL)
    await form.getByTestId(`classificacao-salvar-${entidadeId}`).click()

    await expect(form).not.toBeVisible({ timeout: 10_000 })
    await expect(linha.getByTestId(`movimentacao-${entidadeId}-categoria`)).toHaveText(`${CATEGORIA_MANUAL} / ${SUBCATEGORIA_MANUAL}`)
    // Indicador de regra some assim que a origem vira manual.
    await expect(linha.getByTestId(`classificacao-origem-regra-${entidadeId}`)).toHaveCount(0)
  } finally {
    await sessao2.close()
  }

  // --- Sessão 3: fecha/reabre — correção manual permanece, nunca revertida pela regra ---
  const sessao3 = await lancar()
  try {
    const window = await sessao3.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()

    const linha = window.getByTestId(`movimentacao-${entidadeId}`)
    await expect(linha).toBeVisible({ timeout: 10_000 })
    await expect(linha.getByTestId(`movimentacao-${entidadeId}-categoria`)).toHaveText(`${CATEGORIA_MANUAL} / ${SUBCATEGORIA_MANUAL}`)
    await expect(linha.getByTestId(`classificacao-origem-regra-${entidadeId}`)).toHaveCount(0)
  } finally {
    await sessao3.close()
  }

  const dbFinal = openDatabase(dbPath)
  const transacoesFinal = await listarTransacoesConfirmadas(dbFinal.db)
  expect(transacoesFinal).toHaveLength(7)
  const entidadeFinal = transacoesFinal.find((t) => t.id === entidadeId)!
  expect(entidadeFinal).toMatchObject({ categoria: CATEGORIA_MANUAL, subcategoria: SUBCATEGORIA_MANUAL, origem: 'manual' })
  await closeDatabase(dbFinal)

  const hashDepois = createHash('sha256').update(readFileSync(arquivoTemporario)).digest('hex')
  expect(hashDepois).toBe(hashAntes)
})
