import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { desfazerVersaoDocumento, escolherVersaoDocumento, obterVersoesDocumento } from '../../app/application/versoes-documento.js'
import { obterSituacaoDocumental } from '../../app/application/situacao-documental.js'
import { listarPosicoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { declararCompetencia } from '../../app/persistence/repositorio-competencia.js'
import { vincularTitularidade } from '../../app/persistence/repositorio-titularidade.js'
import { construirXpPosicaoSintetico } from '../unit/ingestion/xp-posicao/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { faturaItauPdf } from './helpers-escopo-fatura.js'

/** Versões repetidas nunca somam e a escolha é reversível. Tudo sintético, banco descartável. */
const F = 'Fulano Sintetico Teste'
const MARCO = { ano: 2026, mes: 3 }
const ABRIL = { ano: 2026, mes: 4 }
const REGIME = { filtroVigenciaItau: true, atribuirCompetenciaItau: true }
let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-versoes-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      // Windows pode manter o handle por instantes; pasta descartável.
    }
  }
})

const proc = () => criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })
const fundo = (valor: string) => [{ nomeAtivo: 'Fundo Teste FIC FI RL', valorPosicao: valor, percentualAlocacao: '100%', rentabilidadeLiquida: '0%', rentabilidadeBruta: '0%', valorAplicado: 'R$ 5.900,13', valorLiquido: valor }]
const xp = (conta: string, valor: string) => construirXpPosicaoSintetico({ conta, titular: F, dataPosicaoBr: '28/02/2026', linhasFundo: fundo(valor) })
const versoes = async () => { const r = await obterVersoesDocumento(opened.db); if (r.estado !== 'ok') throw new Error('leitura'); return r }
const idDe = (nome: string) => (opened.sqlite.prepare('SELECT id FROM documento_fisico WHERE nome_arquivo_original = ?').get(nome) as { id: string }).id
const somaXp = async () => (await listarPosicoesConfirmadas(opened.db)).filter((p) => p.origemTipo === 'posicao-xp').reduce((s, p) => s + Math.round(Number(p.saldoBruto) * 100), 0)
const saidas = async (p: { ano: number; mes: number }) => (await obterFinanceiroMensal(opened.db, p, REGIME)).fluxo.saidasValor

describe('Versões do XP', () => {
  it('Mesma conta e data com valores diferentes: não soma; vale a importação mais recente, sem pendência', async () => {
    const p = proc()
    await p(await xp('11111111', 'R$ 1.000,00'), 'v1.xlsx')
    await p(await xp('11111111', 'R$ 2.000,00'), 'v2.xlsx')
    expect(await somaXp()).toBe(200000)
    const v = await versoes()
    expect(v.abertos).toHaveLength(0)
    expect(v.decididos).toMatchObject([{ tipo: 'xp', automatico: true, escolhido: idDe('v2.xlsx') }])
    expect((await obterSituacaoDocumental(opened.db, { ano: 2026, mes: 2 })).doMes.map((o) => o.motivo)).not.toContain('versoes-repetidas')
    expect((opened.sqlite.prepare('SELECT COUNT(*) c FROM versao_documento_decisao').get() as { c: number }).c).toBe(0) // nada é gravado como decisão da pessoa
  })

  it('a pessoa troca a versão e a escolha dela prevalece; desfazer volta à regra automática', async () => {
    const p = proc()
    await p(await xp('11111111', 'R$ 1.000,00'), 'v1.xlsx')
    await p(await xp('11111111', 'R$ 2.000,00'), 'v2.xlsx')
    const [g] = (await versoes()).decididos
    expect(await escolherVersaoDocumento(opened.db, g!.tipo, g!.chave, idDe('v1.xlsx'))).toEqual({ aplicado: true })
    expect(await somaXp()).toBe(100000)
    expect((await versoes()).decididos).toMatchObject([{ automatico: false, escolhido: idDe('v1.xlsx') }])
    expect(await desfazerVersaoDocumento(opened.db, g!.tipo, g!.chave)).toEqual({ aplicado: true })
    expect(await somaXp()).toBe(200000)
    expect((opened.sqlite.prepare("SELECT COUNT(*) c FROM versao_documento_decisao WHERE estado = 'revogada'").get() as { c: number }).c).toBe(1)
  })

  it('contas diferentes na mesma data continuam somando', async () => {
    const p = proc()
    await p(await xp('11111111', 'R$ 1.000,00'), 'a.xlsx')
    await p(await xp('22222222', 'R$ 2.000,00'), 'b.xlsx')
    expect(await somaXp()).toBe(300000)
    expect((await versoes()).abertos).toHaveLength(0)
  })

  it('mesmo número de conta com titulares declarados diferentes não é tratado como versão', async () => {
    const p = proc()
    await p(await construirXpPosicaoSintetico({ conta: '11111111', titular: F, dataPosicaoBr: '28/02/2026', linhasFundo: fundo('R$ 1.000,00') }), 'a.xlsx')
    await p(await construirXpPosicaoSintetico({ conta: '11111111', titular: 'Beltrana Sintetica Teste', dataPosicaoBr: '28/02/2026', linhasFundo: fundo('R$ 2.000,00') }), 'b.xlsx')
    expect(await somaXp()).toBe(300000)
    expect((await versoes()).abertos).toHaveLength(0)
  })

  it('documento novo num grupo com decisão da pessoa reabre a escolha: a decisão dela nunca é atropelada pela regra', async () => {
    const p = proc()
    await p(await xp('11111111', 'R$ 1.000,00'), 'v1.xlsx')
    await p(await xp('11111111', 'R$ 2.000,00'), 'v2.xlsx')
    const [g] = (await versoes()).decididos
    await escolherVersaoDocumento(opened.db, g!.tipo, g!.chave, idDe('v1.xlsx'))
    await p(await xp('11111111', 'R$ 3.000,00'), 'v3.xlsx')
    expect((await versoes()).abertos).toHaveLength(1)
    expect(await somaXp()).toBe(0)
  })

  it('não aceita documento fora do grupo', async () => {
    const p = proc()
    await p(await xp('11111111', 'R$ 1.000,00'), 'v1.xlsx')
    await p(await xp('11111111', 'R$ 2.000,00'), 'v2.xlsx')
    const [g] = (await versoes()).decididos
    expect(await escolherVersaoDocumento(opened.db, g!.tipo, g!.chave, 'f'.repeat(64))).toEqual({ aplicado: false })
  })
})

describe('Versões da carteira Ativos', () => {
  it('duas carteiras no mesmo mês viram escolha; a outra sai da leitura sem ser apagada', async () => {
    const p = proc()
    await p(construirAtivosSintetico(), 'Ativos A.xls')
    await p(construirAtivosSintetico({ comColunasInes: true }), 'Ativos B.xls')
    await declararCompetencia(opened.db, idDe('Ativos A.xls'), 0, { ano: 2026, mes: 2 })
    await declararCompetencia(opened.db, idDe('Ativos B.xls'), 0, { ano: 2026, mes: 2 })
    const [g] = (await versoes()).abertos
    expect(g!.tipo).toBe('ativos')
    const antes = (opened.sqlite.prepare("SELECT COUNT(*) c FROM entidade_definitiva WHERE tipo = 'posicao-observada'").get() as { c: number }).c
    await escolherVersaoDocumento(opened.db, 'ativos', g!.chave, idDe('Ativos A.xls'))
    expect(new Set((await listarPosicoesConfirmadas(opened.db)).map((x) => x.documentoFisicoId))).toEqual(new Set([idDe('Ativos A.xls')]))
    expect((opened.sqlite.prepare("SELECT COUNT(*) c FROM entidade_definitiva WHERE tipo = 'posicao-observada'").get() as { c: number }).c).toBe(antes)
  })
})

describe('Quando a regra não escolhe sozinha', () => {
  const duasCarteiras = async (nomes: [string, string]) => {
    const p = proc()
    await p(construirAtivosSintetico(), nomes[0])
    await p(construirAtivosSintetico({ comColunasInes: true }), nomes[1])
    for (const n of nomes) await declararCompetencia(opened.db, idDe(n), 0, { ano: 2026, mes: 2 })
  }
  const comTitular = async (nomes: [string, string]) => {
    await duasCarteiras(nomes)
    const r = await vincularTitularidade(opened.db, { itens: nomes.map((n) => ({ documentoFisicoId: idDe(n), versaoEsperada: 0 })), titular: F, confirmado: true })
    expect(r.sucesso).toBe(true)
  }
  const emUso = async () => new Set((await listarPosicoesConfirmadas(opened.db)).map((x) => x.documentoFisicoId))
  it.each([
    [['Ativos Fulano 10-02.xls', 'Ativos Fulano 27-02.xls']],
    [['Ativos Fulano 27-02.xls', 'Ativos Fulano 10-02.xls']]
  ] as Array<[[string, string]]>)('Ativos com titular: vale a data mais recente do nome, em qualquer ordem de importação (%j)', async (nomes) => {
    await comTitular(nomes)
    expect(await emUso()).toEqual(new Set([idDe('Ativos Fulano 27-02.xls')]))
    expect((await versoes()).decididos).toMatchObject([{ tipo: 'ativos', automatico: true }])
  })

  it('classificação manual na versão preterida impede a escolha automática', async () => {
    await comTitular(['Ativos Fulano 10-02.xls', 'Ativos Fulano 27-02.xls'])
    const antiga = (opened.sqlite
      .prepare("SELECT ed.id id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id JOIN registro_extraido re ON re.id = ip.registro_extraido_id JOIN documento_processamento dp ON dp.id = re.processamento_id WHERE dp.documento_fisico_id = ? ORDER BY ed.id LIMIT 1")
      .get(idDe('Ativos Fulano 10-02.xls')) as { id: number }).id
    opened.sqlite.prepare("INSERT INTO classificacao_financeira (entidade_definitiva_id, tipo_economico, atualizado_em, versao, origem) VALUES (?, NULL, ?, 1, 'manual') ON CONFLICT(entidade_definitiva_id) DO UPDATE SET origem = 'manual'").run(antiga, new Date().toISOString())
    expect((await versoes()).abertos).toHaveLength(1)
    expect((await emUso()).size).toBe(2) // como antes: nada escolhido, nada apagado
  })

  it('Ativos sem titular comprovado continuam perguntando: podem ser pessoas diferentes', async () => {
    await duasCarteiras(['Ativos Fulano 10-02.xls', 'Ativos Fulano 27-02.xls'])
    expect((await versoes()).abertos).toHaveLength(1)
  })
})

describe('Mesma fatura Itaú com outro vencimento', () => {
  it('sem escolha nenhuma versão conta; com escolha conta uma vez, no mês dela', async () => {
    const p = proc()
    await p(faturaItauPdf({ vencimento: '10/03/2026' }), 'mar.pdf')
    await p(faturaItauPdf({ vencimento: '10/04/2026' }), 'abr.pdf')
    expect([await saidas(MARCO), await saidas(ABRIL)]).toEqual(['0.00', '0.00'])
    const [g] = (await versoes()).abertos
    expect(g!.tipo).toBe('itau')
    await escolherVersaoDocumento(opened.db, 'itau', g!.chave, idDe('abr.pdf'))
    expect(await saidas(MARCO)).toBe('0.00')
    expect(Number(await saidas(ABRIL))).toBeGreaterThan(0)
  })

  it('faturas com compras diferentes não são afetadas', async () => {
    const p = proc()
    await p(faturaItauPdf({ vencimento: '10/03/2026', compras: [{ data: '05/02', estabelecimento: 'LOJA A', valor: '10,00' }] }), 'mar.pdf')
    await p(faturaItauPdf({ vencimento: '10/04/2026', compras: [{ data: '05/03', estabelecimento: 'LOJA B', valor: '20,00' }] }), 'abr.pdf')
    expect([await saidas(MARCO), await saidas(ABRIL)]).toEqual(['10.00', '20.00'])
    expect((await versoes()).abertos).toHaveLength(0)
  })
})
