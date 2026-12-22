import { test, expect, _electron as electron, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { ambienteClassificacao, classificarDespesasPelaUI } from './helpers-classificacao.js'

/**
 * Calendário de gastos no modo COMPLETO (Despesas), com um MÊS CHEIO de lançamentos e valores de tamanhos diferentes (de 2 a 5 dígitos, inclusive "mil"):
 * cabeçalhos dos dias da semana, número do dia e valor diário no piso de legibilidade (13,5 px), sem corte, sem sobreposição entre número e valor, sem rolagem
 * horizontal. Electron REAL, banco/perfil descartáveis, % sintéticos. Requer `npm run build`.
 */
const PISO_PX = 13.5
let dir: string
test.beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-calendario-')) })
test.afterEach(() => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* handle do SQLite no Windows */ } })

const VALORES = ['9,90', '58,00', '120,50', '987,65', '1.234,56', '2.500,00', '12.345,67', '99,99', '310,00', '45,10', '7.000,00', '640,40']

test('Calendário completo, mês cheio: textos no piso de legibilidade, sem corte nem sobreposição em 1366, 1536, 1920 e 2560 px', async () => {
  test.setTimeout(240_000)
  const conta = path.join(dir, 'conta.xlsx')
  const dias = [1, 3, 4, 7, 9, 11, 14, 17, 21, 24, 28, 30]
  writeFileSync(conta, await construirBancoASintetico(dias.map((d, i) => [`${String(d).padStart(2, '0')}/03/2026`, 'Compra sintetica diaria', 'Loja Exemplo', String(i + 1), `-${VALORES[i]}`, 'Saída'])))
  const app = await electron.launch({ args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'perfil')}`], env: ambienteClassificacao(dir, path.join(dir, 'cal.db')) })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1920, height: 1080 })
    await page.getByTestId('nav-adicionar-documentos').click()
    await page.getByTestId('input-arquivo').setInputFiles(conta)
    await expect(page.getByTestId('documento-item').first().getByTestId('documento-estado')).not.toContainText(/Aguardando|Organizando/, { timeout: 60_000 })
    await classificarDespesasPelaUI(page, [['Compra sintetica diaria', 'Compras', 'Diversas']])

    const medir = (p: Page) => p.getByTestId('calendario-gastos').evaluate((cal, piso) => {
      const px = (e: Element) => parseFloat(getComputedStyle(e).fontSize)
      const semanas = [...cal.querySelectorAll('.cal__sem')]
      const dias = [...cal.querySelectorAll<HTMLElement>('.cal__dia')]
      const valores = [...cal.querySelectorAll<HTMLElement>('.cal__v')].filter((v) => v.textContent !== '—')
      const abaixo = [...semanas, ...valores, ...cal.querySelectorAll('.cal__n')].filter((e) => px(e) < piso).map((e) => `${e.className}:${px(e)}`)
      const cortes = dias.filter((d) => d.scrollWidth > d.clientWidth + 1 || d.scrollHeight > d.clientHeight + 1).map((d) => d.dataset['testid'])
      const sobrepostos: string[] = []
      for (const d of dias) {
        const n = d.querySelector('.cal__n')?.getBoundingClientRect(); const v = d.querySelector('.cal__v')?.getBoundingClientRect(); const r = d.getBoundingClientRect()
        if (n && v && (n.bottom > v.top + 0.5 || v.right > r.right + 0.5 || v.left < r.left - 0.5 || v.bottom > r.bottom + 0.5)) sobrepostos.push(d.dataset['testid']!)
      }
      return { completo: !!cal.querySelector('.cal--completo') || cal.classList.contains('cal--completo'), semanas: semanas.length, valores: valores.length, minSemana: Math.min(...semanas.map(px)), minValor: Math.min(...valores.map(px)), abaixo, cortes, sobrepostos, larguraDia: Math.round(dias[0]!.getBoundingClientRect().width), textos: valores.map((v) => v.textContent) }
    }, PISO_PX)

    for (const [w, h] of [[1366, 768], [1536, 864], [1920, 1080], [2560, 1080]] as const) {
      await page.setViewportSize({ width: w, height: h })
      await page.getByTestId('nav-movimentacoes').click()
      await page.getByTestId('aba-financeiro').click()
      await expect(page.getByTestId('calendario-gastos')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('calendario-dia-30')).toHaveAttribute('data-estado', 'com-lancamento', { timeout: 20_000 })
      await page.getByTestId('calendario-gastos').scrollIntoViewIfNeeded()
      await page.waitForTimeout(800)
      const m = await medir(page)
      expect(m.valores, `${w}x${h}: valores diários exibidos`).toBeGreaterThanOrEqual(dias.length)
      expect(m.semanas).toBe(7)
      expect(m.minSemana, `${w}x${h}: dias da semana`).toBeGreaterThanOrEqual(PISO_PX)
      expect(m.minValor, `${w}x${h}: valor diário`).toBeGreaterThanOrEqual(PISO_PX)
      expect(m.abaixo, `${w}x${h}: textos abaixo do piso`).toEqual([])
      expect(m.cortes, `${w}x${h}: células com corte (largura da célula ${m.larguraDia}px; valores ${m.textos.join(' | ')})`).toEqual([])
      expect(m.sobrepostos, `${w}x${h}: número e valor sobrepostos ou fora da célula`).toEqual([])
      const rol = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, iw: innerWidth }))
      expect(rol.doc, `${w}x${h}: sem rolagem horizontal`).toBeLessThanOrEqual(rol.iw)
      if (process.env['AUREON_CAPTURAS_QF']) await page.getByTestId('calendario-gastos').screenshot({ path: path.join(process.env['AUREON_CAPTURAS_QF'], `30-calendario-mes-cheio-${w}x${h}.png`) })
    }
  } finally {
    await app.close()
  }
})
