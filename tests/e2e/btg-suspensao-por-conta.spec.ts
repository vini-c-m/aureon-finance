import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { build } from 'esbuild'
import { createRequire, isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AureonApi } from '../../app/application/ipc-contract'
import { irParaMesComProventos, irParaProventos } from './helpers-patrimonio.js'
import { irParaFinanceiro } from './helpers-navegacao.js'
import { abrirPendencia } from './helpers-pendencias.js'

// Nenhum dado ou segredo de produção: baseline sintética preparada pelo fluxo seguro existente.
test('Electron real: valores independentes e aviso parcial em Receitas, ano, proventos e Home; resolução e reinício', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-p1-')), destino = path.join(dir, 'copia.db')
  const helper = path.join(dir, 'preparar.cjs'), resolver = createRequire(path.resolve('package.json'))
  await build({ entryPoints: ['tests/e2e/btg-suspensao-por-conta-main.ts'], outfile: helper, bundle: true, platform: 'node', format: 'cjs', plugins: [{ name: 'dependencias-locais', setup(build) { build.onResolve({ filter: /^[^./]/ }, args => ({ path: args.path === 'electron' || isBuiltin(args.path) ? args.path : resolver.resolve(args.path), external: true })) } }] })
  const env = { ...process.env, NODE_PATH: path.resolve('node_modules'), AUREON_TEST_MODE: 'true', AUREON_RECUPERACAO_HISTORICA: 'copia', AUREON_DISPOSABLE_DB_PATH: destino, AUREON_REFERENCIAS_LOCAIS: path.join(dir, 'referencias-ausentes.json') }
  const preparacao = await electron.launch({ args: [helper, `--user-data-dir=${path.join(dir, 'perfil')}`], env })
  try { expect(await preparacao.evaluate(async () => await (globalThis as unknown as { baselineP1: Promise<{ preparada: boolean }> }).baselineP1)).toEqual({ preparada: true }) }
  finally { await preparacao.close() }
  const ler = (w: Page) => w.evaluate(async () => {
    const api = (window as unknown as { aureon: AureonApi }).aureon
    const mensal = await api.financeiro.resumoMensal({ ano: 2026, mes: 5 })
    const ano = await api.rendasAnuais.obter(2026)
    const proventos = await api.rendasRecebidas.mensal({ ano: 2026, mes: 5 })
    return { receita: mensal.receitasIdentificadas.grupos.find(g => g.grupo === 'Dividendos')!.total,
      anual: ano.proventos.estado === 'disponivel' ? ano.proventos.total : null,
      proventos: proventos.estado === 'disponivel' ? proventos.totalRecebido : null,
      parcial: mensal.coberturaBtg?.estado ?? null }
  })
  for (const etapa of ['parcial', 'reinicio'] as const) {
    const app = await electron.launch({ args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'perfil')}`],
      env })
    try {
      const w = await app.firstWindow(); await w.waitForLoadState('domcontentloaded')
      if (etapa === 'parcial') {
        expect(await ler(w)).toEqual({ receita: '50.00', anual: '50.00', proventos: '50.00', parcial: 'parcial' })
        await irParaFinanceiro(w)
        const receitas = w.getByTestId('financeiro-receitas')
        await expect(receitas.getByTestId('btg-cobertura-parcial')).toContainText('Conta BTG 1')
        await expect(receitas.getByTestId('financeiro-receitas-total')).toContainText('50,00')
        await irParaProventos(w)
        await irParaMesComProventos(w)
        await expect(w.getByTestId('meus-proventos').getByTestId('btg-cobertura-parcial')).toContainText('não são uma consolidação completa')
        await expect(w.getByTestId('rendimentos-ano').getByTestId('btg-cobertura-parcial')).toBeVisible()
        await expect(w.getByTestId('rendimentos-ano-tipo-Dividendos-total')).toContainText('50,00')
        await w.getByTestId('nav-home').click()
        await expect(w.getByTestId('home-fluxo').getByTestId('btg-cobertura-parcial')).toBeVisible()
        await abrirPendencia(w, 'btg')
        await w.getByTestId('pendencias-btg-c1-descartar').click()
        await w.getByTestId('pendencias-btg-c1-confirmar').click()
        await expect(w.getByTestId('pendencias-btg')).toHaveCount(0)
      }
      expect(await ler(w)).toEqual({ receita: '60.00', anual: '60.00', proventos: '60.00', parcial: null })
      await irParaFinanceiro(w)
      await expect(w.getByTestId('financeiro-receitas-total')).toContainText('60,00')
      await expect(w.getByTestId('financeiro-receitas').getByTestId('btg-cobertura-parcial')).toHaveCount(0)
    } finally { await app.close() }
  }
})
