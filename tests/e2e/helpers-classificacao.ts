import { expect, type Page } from '@playwright/test'
import path from 'node:path'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures'

export function extratoClassificacaoSintetico() {
  return construirBancoASintetico([LINHA_SALDO_ANTERIOR,
    ...Array.from({ length: 7 }, (_, i) => [`0${i + 1}/03/2026`, `Compra sintética única ${i + 1}`, 'Loja fictícia', `${i + 10000}`, `-${(i + 1) * 10},00`, 'Saída'])])
}

/** Banco, perfil, credenciais e referências isolados para estes E2E sintéticos. */
export function ambienteClassificacao(pasta: string, dbPath: string) {
  const env = { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath,
    APPDATA: path.join(pasta, 'roaming'), LOCALAPPDATA: path.join(pasta, 'local'),
    AUREON_REFERENCIAS_LOCAIS: path.join(pasta, 'referencias-inexistentes.json') }
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

/**
 * Preparação sintética de categorias COMPROVADAS: em ambiente hermético (sem referências do projeto) nenhuma despesa nasce categorizada, e as telas que dependem de
 * categoria (pizza, nomes completos) só existem depois de uma decisão. Aqui a decisão é tomada como a pessoa faria: pelo editor de classificação da lista de Movimentações,
 * no mês que estiver selecionado. Cada regra é [trecho da descrição, categoria, subcategoria]; linhas já categorizadas são regravadas com o mesmo valor (sem efeito).
 * Termina na Visão geral, para o roteiro seguir do começo.
 */
export async function classificarDespesasPelaUI(page: Page, regras: ReadonlyArray<readonly [texto: string, categoria: string, subcategoria: string]>): Promise<void> {
  await page.getByTestId('nav-movimentacoes').click()
  await page.getByTestId('aba-movimentacoes').click()
  const lista = page.getByTestId('movimentacoes-lista').locator(':scope > li')
  await expect(lista.first()).toBeVisible({ timeout: 15_000 })
  for (const [texto, categoria, subcategoria] of regras) {
    const linhas = lista.filter({ hasText: texto })
    for (let i = 0; i < (await linhas.count()); i++) {
      const linha = linhas.nth(i)
      await linha.getByTestId(/classificacao-editar-\d+/).click()
      const form = linha.getByTestId(/classificacao-form-\d+/)
      await form.getByTestId(/classificacao-campo-\d+-categoria-valor/).fill(categoria)
      await form.getByTestId(/classificacao-campo-\d+-subcategoria-valor/).fill(subcategoria)
      await form.getByTestId(/classificacao-salvar-\d+/).click()
      await expect(linha.getByTestId(/movimentacao-\d+-categoria/)).toHaveText(`${categoria} / ${subcategoria}`, { timeout: 10_000 })
    }
  }
  await page.getByTestId('nav-home').click()
}
