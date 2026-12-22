import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'
import { ambienteClassificacao } from './helpers-classificacao'
import { irParaFinanceiro } from './helpers-navegacao'
import { abrirPendencia, fecharDetalhePendencia } from './helpers-pendencias.js'

/**
 * E2E Electron real (banco disposable, extrato SINTÉTICO formato Banco A, nomes inventados): PIX/TED sem finalidade identificada.
 * Prova: o PIX abaixo de R$ 5.000 não vira pendência obrigatória (só o de valor material), aparece marcado "Sem finalidade" em Movimentações e na seção permanente de Pendências, com histórico da pessoa,
 * reclassificação em lote com exceção, indicadores separados no Financeiro (já dentro dos totais) e persistência após reiniciar.
 */
let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-sem-finalidade-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const linhas = [
  ['02/03/2026', 'PIX ENVIADO', 'PESSOA UM SINTETICA', '12341', '-150,00', 'Saída'],
  ['03/03/2026', 'PIX ENVIADO', 'PESSOA UM SINTETICA', '12342', '-80,00', 'Saída'],
  ['04/03/2026', 'PIX RECEBIDO', 'PESSOA DOIS SINTETICA', '12343', '300,00', 'Entrada'],
  ['05/03/2026', 'PIX ENVIADO', 'PESSOA TRES SINTETICA', '12344', '-6000,00', 'Saída']
]

test('Electron real: PIX/TED sem finalidade — marca, seção permanente, histórico, lote com exceção, indicadores e persistência', async () => {
  test.setTimeout(180_000)
  const arquivo = path.join(tempDir, 'extrato.xlsx')
  writeFileSync(arquivo, await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ...linhas]))
  const dbPath = path.join(tempDir, 'e2e-sem-finalidade.db')
  const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
  const lancar = async (): Promise<{ app: ElectronApplication; window: Page }> => {
    const app = await electron.launch({ args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'perfil')}`], env: ambienteClassificacao(tempDir, dbPath) })
    const window = await app.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    return { app, window }
  }

  const s1 = await lancar()
  try {
    const w = s1.window
    await w.getByTestId('nav-adicionar-documentos').click()
    const chooser = w.waitForEvent('filechooser')
    await w.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(arquivo)
    await expect(w.getByTestId('documento-item').last().getByTestId('documento-estado')).toContainText('Extrato de conta corrente', { timeout: 30_000 })

    // Movimentações: os três PIX abaixo do limiar e o material aparecem marcados; o material diz que a decisão está pendente
    await w.getByTestId('nav-movimentacoes').click(); await w.getByTestId('aba-movimentacoes').click()
    await expect(w.getByTestId('movimentacoes-lista').locator(':scope > li')).toHaveCount(4, { timeout: 15_000 })
    await expect(w.getByTestId('filtro-sem-finalidade')).toContainText('Sem finalidade (4)')
    await expect(w.locator('[data-testid$="-sem-finalidade"]').filter({ hasText: 'decisão pendente' })).toHaveCount(1)
    await w.getByTestId('filtro-sem-finalidade').click()
    await expect(w.getByTestId('sem-finalidade-explicacao-lista')).toContainText('não contam como despesa de consumo')
    await w.getByTestId('busca-descricao').fill('RECEBIDO')
    await expect(w.getByTestId('movimentacoes-lista').locator(':scope > li')).toHaveCount(1)
    await w.getByTestId('busca-descricao').fill('')

    // Financeiro: indicadores separados, valores já dentro dos totais (saídas 6.230 = 150 + 80 + 6.000; entradas 300)
    await irParaFinanceiro(w)
    await expect(w.getByTestId('financeiro-mes-atual')).toHaveText('Março de 2026', { timeout: 15_000 })
    await expect(w.getByTestId('financeiro-entradas')).toContainText('R$ 300,00')
    await expect(w.getByTestId('financeiro-saidas')).toContainText('R$ 6.230,00')
    await expect(w.getByTestId('financeiro-entradas-sem-finalidade')).toContainText('R$ 300,00')
    await expect(w.getByTestId('financeiro-saidas-sem-finalidade')).toContainText('R$ 6.230,00')

    // Pendências: só o PIX de valor material é obrigatório: ele "precisa de você" (cabeçalho e seção própria no 1º nível), não fica na revisão em lote comum
    // os demais ficam na seção permanente de "sem finalidade"
    await abrirPendencia(w, 'pixTedMaterial')
    await expect(w.getByTestId('pendencias-cabecalho')).toContainText('1 decisão precisa de você', { timeout: 30_000 })
    await expect(w.getByTestId('pc-cartao-pixTedMaterial')).toContainText('1 PIX/TED de R$ 5 mil ou mais sem finalidade')
    const obrigatorias = w.getByTestId('revisao-pix-material')
    await expect(obrigatorias).toBeVisible({ timeout: 30_000 })
    await expect(obrigatorias.locator('li[data-testid^="lote-grupo-g"]')).toHaveCount(1)
    await expect(obrigatorias.locator('li[data-testid^="lote-grupo-g"]').first()).toContainText('PESSOA TRES')
    await fecharDetalhePendencia(w)
    await abrirPendencia(w, 'loteCategorizacao', { navegar: false })
    await expect(w.getByTestId('revisao-lote').locator('li[data-testid^="lote-grupo-g"]')).toHaveCount(0) // não conta duas vezes
    await expect(w.getByTestId('revisao-lote-sem-finalidade')).toContainText('fora das pendências obrigatórias')
    await fecharDetalhePendencia(w)
    await abrirPendencia(w, 'pixSemFinalidade', { navegar: false })

    const secao = w.getByTestId('revisao-sem-finalidade')
    await expect(secao).toBeVisible()
    await expect(w.getByTestId('sem-finalidade-resumo')).toContainText('3 movimentos de 2 grupos')
    await w.getByTestId('sem-finalidade-resumo').click() // abre o recolhido
    const grupoUm = secao.locator('li[data-testid^="lote-grupo-g"]', { hasText: 'PESSOA UM' })
    const ref = (await grupoUm.getAttribute('data-testid'))!.replace('lote-grupo-', '')

    // filtro por contraparte
    await w.getByTestId('sem-finalidade-busca').fill('dois')
    await expect(secao.locator('li[data-testid^="lote-grupo-g"]')).toHaveCount(1)
    await w.getByTestId('sem-finalidade-busca').fill('')
    await expect(secao.locator('li[data-testid^="lote-grupo-g"]')).toHaveCount(2)

    // histórico da pessoa
    await w.getByTestId(`lote-grupo-${ref}-historico`).click()
    await expect(w.getByTestId(`lote-grupo-${ref}-historico-lista`)).toContainText('Sem finalidade')
    await w.getByTestId(`lote-grupo-${ref}-historico`).click()

    // reclassificação em lote da pessoa, tirando um movimento da decisão
    await w.getByTestId(`lote-grupo-${ref}-decidir`).click()
    const cat = w.getByTestId(`lote-grupo-${ref}-categoria`)
    await cat.selectOption(await cat.locator('option').nth(1).getAttribute('value') as string)
    const sub = w.getByTestId(`lote-grupo-${ref}-subcategoria`)
    await sub.selectOption(await sub.locator('option').nth(1).getAttribute('value') as string)
    await w.getByTestId(`lote-grupo-${ref}-membros`).locator('summary').click()
    await w.getByTestId(`lote-grupo-${ref}-membro-m2`).uncheck() // fica de fora
    await w.getByTestId(`lote-grupo-${ref}-previa`).click()
    await expect(w.getByTestId(`lote-grupo-${ref}-confirmacao`)).toContainText('1')
    await w.getByTestId(`lote-grupo-${ref}-confirmar`).click()
    await expect(w.getByTestId('revisao-lote-aviso').first()).toContainText('Decisão aplicada a 1', { timeout: 30_000 })
    await expect(w.getByTestId('sem-finalidade-resumo')).toContainText('2 movimentos de 2 grupos', { timeout: 15_000 })
  } finally {
    await s1.app.close()
  }

  // persiste após reiniciar: o decidido saiu do estado; o excluído e os demais continuam sem finalidade
  const s2 = await lancar()
  try {
    const w = s2.window
    await w.getByTestId('nav-movimentacoes').click(); await w.getByTestId('aba-movimentacoes').click()
    await expect(w.getByTestId('movimentacoes-lista').locator(':scope > li')).toHaveCount(4, { timeout: 15_000 })
    await expect(w.getByTestId('filtro-sem-finalidade')).toContainText('Sem finalidade (3)')
  } finally {
    await s2.app.close()
  }
})
