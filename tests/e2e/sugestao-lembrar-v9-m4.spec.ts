import { test, expect, _electron as electron, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { closeDatabase } from '../../app/persistence/database.js'
import { exportarDecisoesDoAplicativo } from '../../app/application/exportar-decisoes-base.js'
import { aplicarDecisoesExportadas } from '../../app/application/gerar-base-conhecimento.js'
import { criarCategoriaIpc, listarCategoriasIpc } from '../../app/application/categorias-editaveis.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'
import { AmbienteFuturo } from '../helpers/ambiente-futuro.js'
import { ambienteClassificacao } from './helpers-classificacao'
import { abrirPendencia } from './helpers-pendencias.js'

/**
 * E2E Electron real (bancos e perfis DESCARTÁVEIS, documentos SINTÉTICOS) — homologação e da persistência F1–F3
 *  1. o titular A recebe uma SUGESTÃO na revisão em lote, confirma e marca "Lembrar esta escolha"; classifica outra loja numa categoria que ele mesmo criou, também lembrando
 *  2. no mês seguinte (depois de reiniciar) as duas lojas já chegam classificadas;
 *  3. ATUALIZAÇÃO para v9: o pacote seguinte é gerado das decisões exportadas do próprio banco e instalado — nada volta atrás e o mês seguinte continua classificado
 *  4. REINSTALAÇÃO via M4: banco e perfil NOVOS com o v9; a categoria criada existe, as duas regras lembradas e a decisão aprovada do pacote valem no primeiro documento.
 * A instalação do pacote usa as MESMAS funções de serviço do aplicativo (`instalarVersaoBase` + efeitos + reavaliação, como `instalarBaseDisponivel`) entre sessões do Electron:
 * o build de desenvolvimento não traz chave pública confiável nos recursos, então o botão de instalar do app recusaria um pacote de teste por desenho.
 * Requer `npm run build`.
 */
let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-lembrar-v9-m4-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
const lancar = (dbPath: string, perfil: string) => electron.launch({ args: [mainEntry, `--user-data-dir=${path.join(tempDir, perfil)}`], env: ambienteClassificacao(path.join(tempDir, perfil), dbPath) })

const PLANO = [
  { categoria: 'Casa', subcategoria: 'Limpeza' },
  { categoria: 'Alimentação', subcategoria: 'Feira' }
]
const BASE = {
  planoDeContas: PLANO,
  tabRegras: [],
  // histórico FRACO (uma compra): o pacote preserva, mas não decide sozinho — vira sugestão na revisão em lote
  historico: [{ palavraChave: 'LOJA LEMBRAR TESTE', categoria: 'Casa', subcategoria: 'Limpeza', sentido: 'saida' as const, ancora: 'compra-unica' }],
  decisoesAprovadas: [{ chaves: ['mercado aprovado teste'], sentido: 'saida' as const, categoria: 'Alimentação', subcategoria: 'Feira' }],
  regrasComplementares: [],
  extensoesTaxonomia: [],
  mapeamentoCategoriaEmissor: []
}

async function extrato(mes: string, linhas: Array<[string, string]>): Promise<string> {
  const arquivo = path.join(tempDir, `extrato-${mes}.xlsx`)
  writeFileSync(arquivo, await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ...linhas.map(([texto, valor], i) => [`0${i + 2}/${mes}/2026`, texto, 'Estabelecimento Teste', `${mes}${i}55`, valor, 'Saída'])]))
  return arquivo
}

async function importar(window: Page, arquivo: string) {
  await window.getByTestId('nav-adicionar-documentos').click()
  const chooser = window.waitForEvent('filechooser')
  await window.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivo)
  await expect(window.getByTestId('documento-item').last().getByTestId('documento-estado')).toContainText('Extrato de conta corrente', { timeout: 20_000 })
}

function destino(dbPath: string, centavos: number): string {
  const db = new Database(dbPath, { readonly: true })
  try {
    const l = db.prepare('SELECT cf.categoria c, cf.subcategoria s, cf.tipo_economico t FROM entidade_definitiva ed LEFT JOIN classificacao_financeira cf ON cf.entidade_definitiva_id = ed.id WHERE ed.valor_principal_centavos = ?').get(-centavos) as { c: string | null; s: string | null; t: string | null } | undefined
    return l?.c ? `${l.c} / ${l.s}` : l?.t ? `(${l.t})` : 'PENDENTE'
  } finally {
    db.close()
  }
}

/** De onde veio a classificação: regra aprendida local (id) ou do pacote (`base-aprendida:`), decisão aprovada etc. */
function proveniencia(dbPath: string, centavos: number): { aprendidaLocal: boolean; chave: string | null; origem: string | null } {
  const db = new Database(dbPath, { readonly: true })
  try {
    const l = db.prepare('SELECT cf.regra_aprendida_transacao_id a, cf.regra_padrao_chave k, cf.origem o FROM entidade_definitiva ed JOIN classificacao_financeira cf ON cf.entidade_definitiva_id = ed.id WHERE ed.valor_principal_centavos = ?').get(-centavos) as { a: number | null; k: string | null; o: string | null }
    return { aprendidaLocal: l.a !== null, chave: l.k, origem: l.o }
  } finally {
    db.close()
  }
}

/** Revisão em lote: abre o grupo da loja, confere/ajusta a escolha, marca "Lembrar" e confirma. */
async function decidirGrupo(w: Page, loja: string, escolha: { esperarSugestao?: string; categoria?: string; subcategoria?: string }) {
  await abrirPendencia(w, 'loteCategorizacao')
  await expect(w.getByTestId('revisao-lote')).toBeVisible({ timeout: 30_000 })
  const grupo = w.locator('li[data-testid^="lote-grupo-g"]', { hasText: loja }).first()
  await expect(grupo).toBeVisible({ timeout: 15_000 })
  const ref = (await grupo.getAttribute('data-testid'))!.replace('lote-grupo-', '')
  if (escolha.esperarSugestao) await expect(w.getByTestId(`lote-grupo-${ref}-sugestao`)).toContainText(escolha.esperarSugestao)
  await w.getByTestId(`lote-grupo-${ref}-decidir`).click()
  if (escolha.categoria) {
    await w.getByTestId(`lote-grupo-${ref}-categoria`).selectOption(escolha.categoria)
    await w.getByTestId(`lote-grupo-${ref}-subcategoria`).selectOption(escolha.subcategoria!)
  } else {
    // a sugestão já vem pré-selecionada: a pessoa só confirma
    await expect(w.getByTestId(`lote-grupo-${ref}-categoria`)).toHaveValue('Casa')
    await expect(w.getByTestId(`lote-grupo-${ref}-subcategoria`)).toHaveValue('Limpeza')
  }
  const lembrar = w.getByTestId(`lote-grupo-${ref}-lembrar-caixa`)
  await expect(lembrar).not.toBeChecked() // opt-in: nunca vem marcado
  await lembrar.check()
  await w.getByTestId(`lote-grupo-${ref}-previa`).click()
  await w.getByTestId(`lote-grupo-${ref}-confirmar`).click()
  await expect(w.getByTestId('revisao-lote-aviso')).toContainText('Decisão aplicada', { timeout: 30_000 })
}

test('Electron real: sugestão confirmada com "Lembrar" vale no mês futuro, sobrevive à atualização v9 e à reinstalação via M4', async () => {
  test.setTimeout(360_000)
  const origem = await new AmbienteFuturo('e2e-lembrar-origem').abrir()
  const destinoAmb = await new AmbienteFuturo('e2e-lembrar-m4').abrir()
  const dbOrigem = path.join(origem.dir, 'aureon.db')
  const dbM4 = path.join(destinoAmb.dir, 'aureon.db')
  try {
    // instalação: pacote v1 sintético + categoria criada pelo usuário
    await origem.instalarBase(PLANO, BASE, 1)
    expect(await criarCategoriaIpc(origem.opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Ração' } as any)).toEqual({ ok: true })
    await closeDatabase(origem.opened)

    // Sessão 1 — março: sugestão confirmada + categoria própria, ambas com "Lembrar"
    const s1 = await lancar(dbOrigem, 'perfil-origem')
    try {
      const w = await s1.firstWindow()
      await w.waitForLoadState('domcontentloaded')
      await importar(w, await extrato('03', [['LOJA LEMBRAR TESTE', '-45,00'], ['PETSHOP LEMBRAR TESTE', '-61,00'], ['MERCADO APROVADO TESTE', '-30,00']]))
      await decidirGrupo(w, 'LOJA LEMBRAR TESTE', { esperarSugestao: 'Casa · Limpeza' })
      await decidirGrupo(w, 'PETSHOP LEMBRAR TESTE', { categoria: 'Pets', subcategoria: 'Ração' })
    } finally {
      await s1.close()
    }
    expect(destino(dbOrigem, 4500)).toBe('Casa / Limpeza')
    expect(destino(dbOrigem, 6100)).toBe('Pets / Ração')
    expect(destino(dbOrigem, 3000)).toBe('Alimentação / Feira') // decisão aprovada do pacote

    // Sessão 2 — reinício + abril: as duas lojas já chegam classificadas
    const s2 = await lancar(dbOrigem, 'perfil-origem')
    try {
      const w = await s2.firstWindow()
      await w.waitForLoadState('domcontentloaded')
      await importar(w, await extrato('04', [['LOJA LEMBRAR TESTE', '-47,10'], ['PETSHOP LEMBRAR TESTE', '-63,20']]))
    } finally {
      await s2.close()
    }
    expect(destino(dbOrigem, 4710)).toBe('Casa / Limpeza')
    expect(destino(dbOrigem, 6320)).toBe('Pets / Ração')
    // foi a regra LEMBRADA (aprendida da decisão do usuário) que classificou — não sugestão nem histórico
    expect(proveniencia(dbOrigem, 4710).aprendidaLocal).toBe(true)
    expect(proveniencia(dbOrigem, 6320).aprendidaLocal).toBe(true)

    // Atualização para v9: decisões exportadas do PRÓPRIO banco somadas às fontes; instalação como o app instala
    await origem.abrir()
    const exp = await exportarDecisoesDoAplicativo(origem.opened.db)
    expect(exp.contagem).toMatchObject({ aprendidas: 2, categoriasUsuario: 1 })
    const fontesV9 = aplicarDecisoesExportadas(BASE, exp.decisoes)
    expect(await origem.instalarBase(PLANO, fontesV9, 9)).toMatchObject({ resultado: 'instalada' })
    await closeDatabase(origem.opened)
    for (const [c, d] of [[4500, 'Casa / Limpeza'], [6100, 'Pets / Ração'], [4710, 'Casa / Limpeza'], [6320, 'Pets / Ração'], [3000, 'Alimentação / Feira']] as const) expect(destino(dbOrigem, c)).toBe(d)

    // Sessão 3 — depois da v9: maio continua classificado
    const s3 = await lancar(dbOrigem, 'perfil-origem')
    try {
      const w = await s3.firstWindow()
      await w.waitForLoadState('domcontentloaded')
      await importar(w, await extrato('05', [['LOJA LEMBRAR TESTE', '-49,90'], ['PETSHOP LEMBRAR TESTE', '-65,40'], ['MERCADO APROVADO TESTE', '-33,30']]))
    } finally {
      await s3.close()
    }
    expect(destino(dbOrigem, 4990)).toBe('Casa / Limpeza')
    expect(destino(dbOrigem, 6540)).toBe('Pets / Ração')
    expect(destino(dbOrigem, 3330)).toBe('Alimentação / Feira')

    // Reinstalação via M4: banco e perfil NOVOS, só com o v9
    expect(await destinoAmb.instalarBase(PLANO, fontesV9, 9)).toMatchObject({ resultado: 'instalada' })
    expect((await listarCategoriasIpc(destinoAmb.opened.db, 'despesas') as any[]).find((x) => x.categoria === 'Pets' && x.subcategoria === 'Ração')).toMatchObject({ origem: 'usuario' })
    await closeDatabase(destinoAmb.opened)
    const s4 = await lancar(dbM4, 'perfil-m4')
    try {
      const w = await s4.firstWindow()
      await w.waitForLoadState('domcontentloaded')
      await importar(w, await extrato('06', [['LOJA LEMBRAR TESTE', '-51,20'], ['PETSHOP LEMBRAR TESTE', '-67,80'], ['MERCADO APROVADO TESTE', '-35,50']]))
      // a classificação aparece na tela de movimentações da instalação nova
      await w.getByTestId('nav-movimentacoes').click(); await w.getByTestId('aba-movimentacoes').click()
      const lista = w.getByTestId('movimentacoes-lista')
      await expect(lista).toContainText('Casa / Limpeza', { timeout: 15_000 })
      await expect(lista).toContainText('Pets / Ração')
      await expect(lista).toContainText('Alimentação / Feira')
    } finally {
      await s4.close()
    }
    expect(destino(dbM4, 5120)).toBe('Casa / Limpeza')
    expect(destino(dbM4, 6780)).toBe('Pets / Ração')
    expect(destino(dbM4, 3550)).toBe('Alimentação / Feira')
    // na instalação nova, as regras lembradas chegaram pelo PACOTE, não por decisão local
    expect(proveniencia(dbM4, 5120)).toMatchObject({ aprendidaLocal: false, chave: expect.stringMatching(/^base-aprendida:/) })
    expect(proveniencia(dbM4, 6780)).toMatchObject({ aprendidaLocal: false, chave: expect.stringMatching(/^base-aprendida:/) })
  } finally {
    await origem.fechar()
    await destinoAmb.fechar()
  }
})
