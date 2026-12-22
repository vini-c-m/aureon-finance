import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures'
import type { CorrigirClassificacaoInput } from '../../app/application/ipc-contract'

test('Electron real: preservar, texto livre, remoção, cancelamento, falha/conflito e aprendizado após reinício', async () => {
  test.setTimeout(120_000)
  const pasta = mkdtempSync(path.join(tmpdir(), 'aureon-f2-e2e-'))
  const env = { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(pasta, 'teste.db'), APPDATA: path.join(pasta, 'roaming'), LOCALAPPDATA: path.join(pasta, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(pasta, 'referencias-inexistentes.json') }
  delete env.ELECTRON_RUN_AS_NODE
  const abrirApp = () => electron.launch({ args: [`--user-data-dir=${path.join(pasta, 'perfil')}`, path.resolve('dist-electron/main/index.js')], env })
  let app = await abrirApp()
  try {
    let page = await app.firstWindow()
    const banco = await construirBancoASintetico([
      ['02/03/2026', 'Compra F2 Teste', 'Loja Sintética', '11111', '-50,00', 'Saída'],
      ['03/03/2026', 'NETFLIX Assinatura', ' ', '22222', '-60,00', 'Saída']
    ])
    expect((await page.evaluate(async (bytes) => window.aureon.documentos.processarArquivo({ nomeArquivo: 'f2-sintetico.xlsx', bytes: new Uint8Array(bytes) }), [...banco])).reconhecido).toBe(true)
    const movimentos = await page.evaluate(() => window.aureon.movimentacoes.listar())
    const id = movimentos.find((m) => m.descricao === 'Compra F2 Teste')!.id
    const idRegra = movimentos.find((m) => m.descricao === 'NETFLIX Assinatura')!.id
    const valores = movimentos.map((m) => ({ id: m.id, valor: m.valor }))
    const snapshot = () => page.evaluate(async (id) => ({ classificacao: await window.aureon.classificacao.obter(id), historico: await window.aureon.classificacao.historico(id), regras: await window.aureon.regrasAprendidas.listar() }), id)
    // Instrumentação restrita ao processo e banco descartáveis; handler financeiro real preservado.
    await app.evaluate(({ ipcMain }) => {
      const canal = 'classificacao:corrigir'
      const original = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]> })._invokeHandlers.get(canal)!
      const estado = { payloads: [] as unknown[], falhar: false }
      ;(globalThis as typeof globalThis & { f2: typeof estado }).f2 = estado
      ipcMain.removeHandler(canal)
      ipcMain.handle(canal, (evento, input) => {
        estado.payloads.push(input)
        if (estado.falhar) { estado.falhar = false; throw new Error('Falha sintética F2') }
        return original(evento, input)
      })
    })
    const payloads = () => app.evaluate(() => (globalThis as typeof globalThis & { f2: { payloads: CorrigirClassificacaoInput[] } }).f2.payloads)
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    const campo = (nome: string) => page.getByTestId(`classificacao-campo-${id}-${nome}-valor`)
    const abrir = () => page.getByTestId(`classificacao-editar-${id}`).click()
    const salvar = () => page.getByTestId(`classificacao-salvar-${id}`).click()
    const fechar = () => expect(page.getByTestId(`classificacao-form-${id}`)).toHaveCount(0)
    const antes = await snapshot()
    await abrir()
    await expect(campo('categoria')).toHaveValue('')
    await expect(page.getByTestId(`classificacao-campo-${id}-categoria-acao`)).toHaveCount(0)
    await salvar()
    await fechar()
    expect(await payloads()).toHaveLength(0)
    expect(await snapshot()).toEqual(antes)

    await abrir()
    await campo('categoria').fill('Rascunho cancelado')
    await page.getByTestId(`classificacao-so-desta-vez-${id}`).check()
    await page.getByTestId(`classificacao-cancelar-${id}`).click()
    await abrir()
    await expect(campo('categoria')).toHaveValue('')
    await expect(page.getByTestId(`classificacao-so-desta-vez-${id}`)).not.toBeChecked()
    expect(await snapshot()).toEqual(antes)
    await campo('categoria').fill('Categoria fora da taxonomia F2')
    await campo('subcategoria').fill('Subcategoria livre F2')
    await page.getByTestId(`classificacao-so-desta-vez-${id}`).check()
    await page.screenshot({ path: path.join(pasta, 'f2-editor.png') })
    await salvar()
    await fechar()
    expect((await payloads()).at(-1)).toEqual({ entidadeDefinitivaId: id, versaoEsperada: antes.classificacao.versao, soDestaVez: true,
      categoria: { acao: 'definir', valor: 'Categoria fora da taxonomia F2' }, subcategoria: { acao: 'definir', valor: 'Subcategoria livre F2' } })
    const livre = await snapshot()
    expect(livre.classificacao).toMatchObject({ categoria: 'Categoria fora da taxonomia F2', subcategoria: 'Subcategoria livre F2', tipoEconomico: antes.classificacao.tipoEconomico })
    expect(livre.regras).toEqual(antes.regras)
    await expect(page.getByTestId(`movimentacao-${id}-categoria`)).toHaveText('Categoria fora da taxonomia F2 / Subcategoria livre F2')

    await abrir()
    await campo('categoria').fill('')
    await salvar()
    await expect(page.getByTestId(`classificacao-erro-${id}`)).toContainText('Remover classificação')
    expect(await snapshot()).toEqual(livre)
    expect(await payloads()).toHaveLength(1)
    await campo('categoria').fill('Categoria fora da taxonomia F2')
    // A remoção é acessível por teclado, sem hover ou seletor técnico.
    const remover = page.getByRole('button', { name: 'Remover classificação: Subcategoria', exact: true })
    await remover.focus()
    await page.keyboard.press('Enter')
    await expect(campo('subcategoria')).toBeDisabled()
    await salvar()
    await fechar()
    expect((await payloads()).at(-1)).toEqual({ entidadeDefinitivaId: id, versaoEsperada: livre.classificacao.versao, subcategoria: { acao: 'limpar' } })
    const removida = await snapshot()
    expect(removida.classificacao).toMatchObject({ categoria: livre.classificacao.categoria, subcategoria: null })
    expect(removida.historico).toHaveLength(livre.historico.length + 1)
    await abrir()
    await page.getByRole('button', { name: 'Remover classificação: Categoria', exact: true }).click()
    await page.getByRole('button', { name: 'Desfazer remoção: Categoria', exact: true }).click()
    await salvar()
    await fechar()
    expect(await payloads()).toHaveLength(2)
    expect(await snapshot()).toEqual(removida)

    await abrir()
    await campo('subcategoria').fill('Rascunho para retry')
    await page.getByRole('button', { name: 'Remover classificação: Categoria', exact: true }).click()
    await page.getByTestId(`classificacao-so-desta-vez-${id}`).check()
    await app.evaluate(() => { (globalThis as typeof globalThis & { f2: { falhar: boolean } }).f2.falhar = true })
    await salvar()
    await expect(page.getByTestId(`classificacao-erro-${id}`)).toContainText('Não foi possível salvar')
    await expect(page.getByTestId(`classificacao-aprendizado-aviso-${id}`)).toHaveCount(0)
    expect(await snapshot()).toEqual(removida)
    await expect(campo('subcategoria')).toHaveValue('Rascunho para retry')
    await expect(campo('categoria')).toBeDisabled()
    await expect(page.getByTestId(`classificacao-so-desta-vez-${id}`)).toBeChecked()
    // Conflito REAL: escrita concorrente avança a versão enquanto o rascunho está aberto.
    const concorrente = await page.evaluate(async ({ id, versao }) => window.aureon.classificacao.corrigir({ entidadeDefinitivaId: id, versaoEsperada: versao, soDestaVez: true, categoria: { acao: 'definir', valor: 'Categoria concorrente F2' } }), { id, versao: removida.classificacao.versao })
    expect(concorrente.sucesso).toBe(true)
    const aposConcorrente = await snapshot()
    await salvar()
    await expect(page.getByTestId(`classificacao-erro-${id}`)).toContainText('alterada em outro lugar')
    await expect(page.getByTestId(`classificacao-aprendizado-aviso-${id}`)).toHaveCount(0)
    expect(await snapshot()).toEqual(aposConcorrente)
    await expect(campo('subcategoria')).toHaveValue('Rascunho para retry')
    const enviados = await payloads()
    expect(enviados.at(-1)).toEqual(enviados[2]) // falha e conflito mantêm intenção e versão
    await page.getByRole('button', { name: 'Recarregar e descartar edição' }).click()
    // A recarga mantém o editor montado e descarta o rascunho apenas pela ação explícita acima.
    await expect(campo('categoria')).toHaveValue('Categoria concorrente F2')
    await expect(campo('subcategoria')).toHaveValue('')
    await expect(page.getByTestId(`classificacao-so-desta-vez-${id}`)).not.toBeChecked()
    await salvar()
    await fechar()
    expect(await snapshot()).toEqual(aposConcorrente)

    // "Só desta vez" também para um alvo ELEGÍVEL: a próxima ocorrência não herda classificação.
    await page.getByTestId(`classificacao-editar-${idRegra}`).click()
    await page.getByTestId(`classificacao-campo-${idRegra}-categoria-valor`).fill('Lazer')
    await page.getByTestId(`classificacao-campo-${idRegra}-subcategoria-valor`).fill('Assinaturas')
    await page.getByTestId(`classificacao-so-desta-vez-${idRegra}`).check()
    await page.getByTestId(`classificacao-salvar-${idRegra}`).click()
    await expect(page.getByTestId(`movimentacao-${idRegra}-categoria`)).toHaveText('Lazer / Assinaturas')
    expect(await page.evaluate(() => window.aureon.regrasAprendidas.listar())).toHaveLength(0)
    await expect(page.getByTestId(`classificacao-aprendizado-aviso-${idRegra}`)).toContainText('somente para esta movimentação')
    // Rejeição REAL da dependência, seguida de remoção válida explicitamente escolhida.
    const classificada = await page.evaluate(async (id) => ({ valor: await window.aureon.classificacao.obter(id), historico: await window.aureon.classificacao.historico(id) }), idRegra)
    await page.getByTestId(`classificacao-editar-${idRegra}`).click()
    await page.getByTestId(`classificacao-campo-${idRegra}-categoria-remover`).click()
    await page.getByTestId(`classificacao-salvar-${idRegra}`).click()
    await expect(page.getByTestId(`classificacao-erro-${idRegra}`)).toContainText('remova também a classificação da subcategoria')
    expect((await payloads()).at(-1)).toEqual({ entidadeDefinitivaId: idRegra, versaoEsperada: classificada.valor.versao, categoria: { acao: 'limpar' } })
    expect(await page.evaluate(async (id) => ({ valor: await window.aureon.classificacao.obter(id), historico: await window.aureon.classificacao.historico(id) }), idRegra)).toEqual(classificada)
    await expect(page.getByTestId(`classificacao-aprendizado-aviso-${idRegra}`)).toHaveCount(0)
    await expect(page.getByTestId(`classificacao-campo-${idRegra}-subcategoria-valor`)).toHaveValue('Assinaturas')
    await page.getByTestId(`classificacao-campo-${idRegra}-subcategoria-remover`).click()
    await page.getByTestId(`classificacao-salvar-${idRegra}`).click()
    await expect(page.getByTestId(`classificacao-form-${idRegra}`)).toHaveCount(0)
    expect((await payloads()).at(-1)).toEqual({ entidadeDefinitivaId: idRegra, versaoEsperada: classificada.valor.versao, categoria: { acao: 'limpar' }, subcategoria: { acao: 'limpar' } })
    expect(await page.evaluate((id) => window.aureon.classificacao.obter(id), idRegra)).toMatchObject({ categoria: null, subcategoria: null })
    expect(await page.evaluate((id) => window.aureon.classificacao.historico(id), idRegra)).toHaveLength(classificada.historico.length + 2)
    const segunda = await construirBancoASintetico([['09/03/2026', 'NETFLIX Assinatura', ' ', '33333', '-70,00', 'Saída']])
    expect((await page.evaluate(async (bytes) => window.aureon.documentos.processarArquivo({ nomeArquivo: 'f2-segunda-sintetica.xlsx', bytes: new Uint8Array(bytes) }), [...segunda])).reconhecido).toBe(true)
    const segundaMov = (await page.evaluate(() => window.aureon.movimentacoes.listar())).find((m) => m.id !== idRegra && m.descricao === 'NETFLIX Assinatura')!
    expect(segundaMov).toMatchObject({ categoria: null, subcategoria: null, aprendidaDeDecisaoAnterior: false })
    await page.getByTestId('nav-home').click()
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    // Aprendizado padrão preservado: regra real criada na segunda ocorrência pela UI.
    const idAprender = segundaMov.id
    await page.getByTestId(`classificacao-editar-${idAprender}`).click()
    await page.getByTestId(`classificacao-campo-${idAprender}-categoria-valor`).fill('Lazer')
    await page.getByTestId(`classificacao-campo-${idAprender}-subcategoria-valor`).fill('Assinaturas')
    await expect(page.getByTestId(`classificacao-so-desta-vez-${idAprender}`)).not.toBeChecked()
    // Suspende uma leitura mensal real para verificar o aviso DURANTE a recarga, sem temporizadores.
    await app.evaluate(({ ipcMain }) => {
      const canal = 'movimentacoes:listar'
      const original = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]> })._invokeHandlers.get(canal)!
      const estado = { capturada: false, liberar: () => {} }
      ;(globalThis as typeof globalThis & { f21Recarga: typeof estado }).f21Recarga = estado
      ipcMain.removeHandler(canal)
      ipcMain.handle(canal, async (evento, ...args) => {
        if (args[0] && !estado.capturada) {
          estado.capturada = true
          await new Promise<void>((resolve) => { estado.liberar = resolve })
        }
        return original(evento, ...args)
      })
    })
    await page.getByTestId(`classificacao-salvar-${idAprender}`).click()
    const aviso = page.getByTestId(`classificacao-aprendizado-aviso-${idAprender}`)
    await expect(page.getByText('Atualizando recorte…', { exact: true })).toBeVisible()
    await expect(aviso).toBeVisible()
    await expect(aviso).toContainText('lembrará desta escolha')
    await page.screenshot({ path: path.join(pasta, 'f2-1-aviso-durante-recarga.png') })
    await app.evaluate(() => (globalThis as typeof globalThis & { f21Recarga: { liberar: () => void } }).f21Recarga.liberar())
    await expect(page.getByTestId(`movimentacao-${idAprender}-categoria`)).toHaveText('Lazer / Assinaturas')
    // Recarga mensal concluída e nova troca de recorte não apagam o feedback.
    await expect(page.getByTestId('despesas-universo')).toContainText('Março de 2026')
    { await page.getByTestId('despesas-universo').waitFor(); const m = page.getByTestId('despesas-mais-filtros') // Em janela estreita "Intervalo…" fica em "Mais filtros"
      if ((await m.count()) > 0 && (await m.getAttribute('aria-expanded')) === 'false') await m.click()
      const b = page.getByTestId('despesas-intervalo'); if ((await b.getAttribute('aria-expanded')) === 'false') await b.click() }
    await page.getByRole('button', { name: 'Todos os meses', exact: true }).click()
    await page.getByRole('button', { name: 'Março de 2026', exact: true }).click()
    await expect(page.getByTestId(`movimentacao-${idAprender}-categoria`)).toHaveText('Lazer / Assinaturas')
    await expect(aviso).toContainText('lembrará desta escolha')
    await aviso.getByRole('button', { name: 'Fechar aviso' }).focus()
    await page.keyboard.press('Enter')
    await expect(aviso).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => window.aureon.regrasAprendidas.listar())).toHaveLength(1)
    const regras = await page.evaluate(() => window.aureon.regrasAprendidas.listar())
    expect(regras).toHaveLength(1)
    expect((await payloads()).at(-1)).not.toHaveProperty('soDestaVez')
    expect(await page.evaluate(async (ids) => (await window.aureon.movimentacoes.listar()).filter((m) => ids.includes(m.id)).map((m) => ({ id: m.id, valor: m.valor })), valores.map((m) => m.id))).toEqual(valores)
    await app.close()
    app = await abrirApp()
    page = await app.firstWindow()
    expect(await snapshot()).toMatchObject({ classificacao: aposConcorrente.classificacao, historico: aposConcorrente.historico, regras })
    const nova = await construirBancoASintetico([['16/03/2026', 'NETFLIX Assinatura', ' ', '44444', '-80,00', 'Saída']])
    expect((await page.evaluate(async (bytes) => window.aureon.documentos.processarArquivo({ nomeArquivo: 'f2-nova-sintetica.xlsx', bytes: new Uint8Array(bytes) }), [...nova])).reconhecido).toBe(true)
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    const aprendida = page.getByTestId('movimentacoes-lista').locator(':scope > li').filter({ has: page.getByTestId(/classificacao-origem-aprendida-\d+/) })
    await expect(aprendida).toHaveCount(1)
    await expect(aprendida.getByTestId(/movimentacao-\d+-categoria/)).toHaveText('Lazer / Assinaturas')
    writeFileSync(path.join(pasta, 'evidencia-f2.json'), JSON.stringify({ baseline: '941c610043fcc755a9f948d47299456b7edc4c49', preservarSemIPC: true, textoLivre: true, remocaoSomenteSubcategoria: true, teclado: true, cancelamentoReabertura: true, falhaSemEscrita: true, conflitoRealSemEscrita: true, recargaExplicita: true, soDestaVezSemRegra: true, regraPersistenteAposReinicio: true, valoresPreservados: true, bancoPerfil: 'descartáveis' }, null, 2))
    console.log(`Evidência F2: ${path.join(pasta, 'evidencia-f2.json')}`)
  } finally { await app.close() }
})
