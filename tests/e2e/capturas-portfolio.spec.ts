import { expect, test, _electron as electron, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { resolverCarteirasSemTitular } from './helpers-patrimonio.js'

/**
 * Gera as capturas de tela do README com dados 100% FICTÍCIOS (extrato e carteira sintéticos gerados em código), banco e perfil
 * descartáveis em pasta temporária. Só roda quando AUREON_CAPTURAS_DIR aponta para a pasta de saída; sem isso fica em skip explícito
 * (não faz parte da regressão). Nenhum documento real, credencial ou perfil de outra instalação é aberto.
 */
const SAIDA = process.env.AUREON_CAPTURAS_DIR

// Três meses de um orçamento doméstico fictício: [descrição, categoria, subcategoria, valor mensal]
const DESPESAS: Array<[string, string, string, string]> = [
  ['ALUGUEL APTO', 'Moradia', 'Aluguel', '-2.300,00'],
  ['CONDOMINIO EDIFICIO SOL', 'Moradia', 'Condomínio', '-640,00'],
  ['MERCADO ESTRELA', 'Alimentação', 'Mercado', '-1.185,40'],
  ['PADARIA PAO DOURADO', 'Alimentação', 'Padaria', '-142,30'],
  ['RESTAURANTE SABOR CASEIRO', 'Alimentação', 'Restaurante', '-318,90'],
  ['POSTO HORIZONTE', 'Transporte', 'Combustível', '-410,00'],
  ['FARMACIA VIDA', 'Saúde', 'Farmácia', '-186,75'],
  ['ACADEMIA FORMA', 'Saúde', 'Academia', '-129,90'],
  ['CINEMA CENTRAL', 'Lazer', 'Cinema', '-96,00'],
  ['ASSINATURA STREAMING EXEMPLO', 'Lazer', 'Assinaturas', '-44,90']
]
const MESES: Array<[string, string, string, number]> = [
  ['03', 'Março de 2026', '8.500,00', 0],
  ['04', 'Abril de 2026', '8.500,00', 1],
  ['05', 'Maio de 2026', '9.200,00', 2]
]

function linhasDoExtrato(): string[][] {
  const linhas: string[][] = []
  let seq = 10000
  for (const [mm, , salario, variacao] of MESES) {
    linhas.push([`05/${mm}/2026`, 'SALARIO EMPRESA EXEMPLO', 'Empresa Exemplo Ltda', String(++seq), salario, 'Entrada'])
    DESPESAS.forEach(([descricao, , , valor], i) => {
      const ajuste = ['ALUGUEL APTO', 'CONDOMINIO EDIFICIO SOL', 'ACADEMIA FORMA', 'ASSINATURA STREAMING EXEMPLO'].includes(descricao) ? 0 : variacao * 13 + (i % 3) * 7
      const numero = Number(valor.replace(/\./g, '').replace(',', '.')) - ajuste
      const texto = numero.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      linhas.push([`${String(6 + i).padStart(2, '0')}/${mm}/2026`, descricao, 'Estabelecimento fictício', String(++seq), texto, 'Saída'])
    })
  }
  return linhas
}

async function importar(page: Page, arquivo: string) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivo)
  const item = page.getByTestId('documento-item').filter({ hasText: path.basename(arquivo) })
  await expect(item.getByTestId('documento-estado')).toContainText('organizado', { timeout: 60_000 })
}

test('capturas do README com dados fictícios', async () => {
  test.skip(!SAIDA, 'defina AUREON_CAPTURAS_DIR para gerar as capturas')
  test.setTimeout(600_000)
  mkdirSync(SAIDA!, { recursive: true })
  const dir = mkdtempSync(path.join(tmpdir(), 'aureon-capturas-'))
  try {
    const conta = path.join(dir, 'extrato-conta-ficticio.xlsx')
    const ativos = path.join(dir, 'carteira-ficticia.xls')
    writeFileSync(conta, await construirBancoASintetico(linhasDoExtrato()))
    writeFileSync(ativos, construirAtivosSintetico())
    const app = await electron.launch({
      args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'profile')}`],
      env: {
        ...process.env,
        AUREON_TEST_MODE: 'true',
        AUREON_DISPOSABLE_DB_PATH: path.join(dir, 'aureon.db'),
        APPDATA: path.join(dir, 'roaming'),
        LOCALAPPDATA: path.join(dir, 'local'),
        AUREON_REFERENCIAS_LOCAIS: path.join(dir, 'referencias-inexistentes.json'),
        AUREON_FILTRO_VIGENCIA_SANTANDER: '',
        AUREON_FILTRO_VIGENCIA_ITAU: '',
        AUREON_COMPETENCIA_ITAU_POR_VENCIMENTO: ''
      }
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1440, height: 1400 })
    const foto = async (nome: string) => {
      await page.waitForTimeout(2500)
      await page.screenshot({ path: path.join(SAIDA!, `${nome}.png`) })
    }

    await importar(page, conta)
    await importar(page, ativos)
    await foto('04-adicionar-documentos')
    const declarar = page.locator('[data-testid^="declarar-competencia-"]').first()
    await declarar.getByLabel('Ano do documento').selectOption('2026')
    await declarar.getByLabel('Mês do documento').selectOption('5')
    await declarar.getByRole('button', { name: 'Confirmar mês' }).click()
    await expect(declarar).not.toBeVisible()
    await resolverCarteirasSemTitular(page)

    // Classificação como a pessoa faz: cada despesa recebe categoria e subcategoria pela interface.
    await page.getByTestId('nav-movimentacoes').click()
    await page.getByTestId('aba-movimentacoes').click()
    await expect(page.getByTestId('movimentacoes-lista')).toBeVisible()
    for (const [indice, [, mesRotulo]] of MESES.slice().reverse().entries()) {
      await expect(page.getByTestId('financeiro-mes-atual')).toContainText(mesRotulo)
      for (const [descricao, categoria, subcategoria] of DESPESAS) {
        const linha = page.locator('[data-testid^="movimentacao-"]').filter({ hasText: descricao }).filter({ has: page.locator('.movimentacoes__linha-principal') }).first()
        const id = (await linha.getAttribute('data-testid'))!.replace('movimentacao-', '')
        await page.getByTestId(`classificacao-editar-${id}`).click()
        await page.getByTestId(`classificacao-campo-${id}-categoria-valor`).fill(categoria)
        const sub = page.getByTestId(`classificacao-campo-${id}-subcategoria-valor`)
        if (await sub.count()) await sub.fill(subcategoria)
        await page.getByTestId(`classificacao-salvar-${id}`).click()
        await expect(page.getByTestId(`classificacao-form-${id}`)).not.toBeVisible()
      }
      if (indice < MESES.length - 1) await page.getByTestId('financeiro-mes-anterior').click()
    }

    // Volta ao mês mais recente e fotografa as telas principais.
    for (let i = 0; i < MESES.length - 1; i++) await page.getByTestId('financeiro-mes-seguinte').click().catch(() => undefined)
    await foto('03-movimentacoes')
    await page.getByTestId('aba-financeiro').click()
    await foto('02-despesas-resumo')
    await page.getByTestId('nav-home').click()
    for (let i = 0; i < 4; i++) {
      const botao = page.getByRole('button', { name: 'Agora não' }).first()
      if (!(await botao.isVisible().catch(() => false))) break
      await botao.click()
      await page.waitForTimeout(400)
    }
    await foto('01-home')
    await page.getByRole('button', { name: 'Ocultar valores' }).click()
    await foto('06-ocultar-valores')
    await page.getByRole('button', { name: /Mostrar valores/ }).click().catch(() => undefined)
    await page.getByTestId('nav-patrimonio').click()
    await foto('05-patrimonio')
    await app.close()
  } finally {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }) } catch { /* pasta temporária descartável: o sistema limpa depois */ }
  }
})
