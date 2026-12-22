import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterResumoHome } from '../../app/application/home.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { obterPendenciasFaturaC6 } from '../../app/application/fatura-c6-pendencias.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { declararCompetenciaFaturaC6, listarPendenciasFaturaC6, mapaCompetenciaFaturaC6, revogarCompetenciaFaturaC6 } from '../../app/persistence/repositorio-decisao-fatura-c6.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { LINHA_PARCELADA, LINHA_UNICA, type LinhaFaturaSintetica } from '../unit/ingestion/c6-fatura/fixtures.js'
import { CHAVE, faturaC6Cifrada, instalarCredenciaisSinteticas } from './helpers-escopo-fatura.js'

/**
 * Reexportação da mesma fatura C6 (idêntica, ou uma contida na outra, sem vencimentos diferentes) se resolve sozinha, contada uma vez.
 * Decisão humana e correções manuais nunca são trocadas. Banco descartável, documentos sintéticos.
 */
let tempDir: string
let opened: OpenedDatabase
let senha: string
let anterior: string | undefined
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-c6-reexp-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  anterior = process.env['LOCALAPPDATA']
  senha = instalarCredenciaisSinteticas(tempDir).senhaC6
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  if (anterior === undefined) delete process.env['LOCALAPPDATA']
  else process.env['LOCALAPPDATA'] = anterior
})

// compra antes do vencimento da aba (o ano do vencimento é derivado das datas das compras)
const PARCELA = { ...LINHA_PARCELADA, dataCompra: '09/03/2026' }
const fatura = async (linhas: LinhaFaturaSintetica[], nomeAba = '10 de Março', variante = 0) => {
  const base = await faturaC6Cifrada(senha, linhas, { nomeAba })
  return variante === 0 ? base : new Uint8Array([...base, ...Array<number>(variante).fill(0)])
}
const importar = async (b: Uint8Array) => {
  await criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })(b)
  return identificarDocumentoFisico(b).id
}
const home = async () => {
  const h = await obterResumoHome(opened.db)
  return { quantidade: h.saidasObservadas, valor: h.saidasValor }
}
const marco = async () => (await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 }, {})).fluxo.saidasValor
const versoes = async () => {
  const r = await obterPendenciasFaturaC6(opened.db)
  if (r.estado !== 'ok') throw new Error('leitura')
  return new Map(r.pendentes.map((p) => [p.documentoFisicoId, p.versao]))
}
const corrigir = async (documento: string) => {
  const id = (opened.sqlite.prepare('SELECT ed.id AS id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id JOIN registro_extraido re ON re.id = ip.registro_extraido_id JOIN documento_processamento dp ON dp.id = re.processamento_id WHERE dp.documento_fisico_id = ? ORDER BY ed.id LIMIT 1').get(documento) as { id: number }).id
  const t = (await listarTransacoesConfirmadas(opened.db)).find((x) => x.id === id)!
  await corrigirClassificacao(opened.db, t.id, t.versao, { categoria: { acao: 'definir', valor: 'Lazer' }, subcategoria: { acao: 'definir', valor: 'Lazer' } })
}

describe('Reexportação da fatura C6', () => {
  it('idêntica: uma versão soma, no mês do vencimento, sem pendência, em qualquer ordem', async () => {
    const a = await importar(await fatura([LINHA_UNICA]))
    const b = await importar(await fatura([LINHA_UNICA], '10 de Março', 1))
    expect(a).not.toBe(b)
    expect(await listarPendenciasFaturaC6(opened.db)).toEqual([])
    expect(await home()).toEqual({ quantidade: 1, valor: '50.00' })
    expect([...(await mapaCompetenciaFaturaC6(opened.db))]).toEqual([[[a, b].sort()[0], { ano: 2026, mes: 3 }]])
  })

  it('parcial contida na fechada: vale a maior, sem somar a menor; a ordem de importação não importa', async () => {
    const maior = await importar(await fatura([LINHA_UNICA, PARCELA]))
    await importar(await fatura([LINHA_UNICA]))
    expect(await listarPendenciasFaturaC6(opened.db)).toEqual([])
    expect(await home()).toEqual({ quantidade: 2, valor: '80.00' })
    expect([...(await mapaCompetenciaFaturaC6(opened.db)).keys()]).toEqual([maior])
  })

  it('mesmas compras com vencimentos diferentes: continua com a pessoa e nada soma em dobro', async () => {
    await importar(await fatura([LINHA_UNICA], '10 de Março'))
    await importar(await fatura([LINHA_UNICA], '10 de Abril', 1))
    expect(await listarPendenciasFaturaC6(opened.db)).toHaveLength(2)
    expect(await home()).toEqual({ quantidade: 0, valor: '0.00' })
  })

  it.each([['menor primeiro', true], ['maior primeiro', false]])('correção manual na versão menor (%s): nada é trocado sozinho, as duas seguem pendentes e SÓ a versão corrigida soma', async (_ordem, menorPrimeiro) => {
    if (!menorPrimeiro) await importar(await fatura([LINHA_UNICA, PARCELA]))
    const menor = await importar(await fatura([LINHA_UNICA]))
    await corrigir(menor)
    if (menorPrimeiro) await importar(await fatura([LINHA_UNICA, PARCELA]))
    expect(await listarPendenciasFaturaC6(opened.db)).toHaveLength(2)
    expect(await home()).toEqual({ quantidade: 1, valor: '50.00' })
    expect(await marco()).toBe('50.00')
    expect([...(await mapaCompetenciaFaturaC6(opened.db)).keys()]).toEqual([menor])
    expect(await versoes()).toEqual(new Map([[menor, 'conta'], [expect.any(String), 'espera']]))
    expect(opened.sqlite.prepare("SELECT COUNT(*) FROM classificacao_financeira WHERE origem = 'manual'").pluck().get()).toBe(1)
  })

  it('declarar a versão maior depois: ela passa a contar sozinha; revogar volta à corrigida; nada é apagado', async () => {
    const menor = await importar(await fatura([LINHA_UNICA]))
    await corrigir(menor)
    const maior = await importar(await fatura([LINHA_UNICA, PARCELA]))
    const { decisaoId } = await declararCompetenciaFaturaC6(opened.db, { documentos: [menor, maior], documentoEscolhidoId: maior, ano: 2026, mes: 3 })
    expect(await home()).toEqual({ quantidade: 2, valor: '80.00' })
    expect(await marco()).toBe('80.00')
    await revogarCompetenciaFaturaC6(opened.db, { decisaoId })
    expect(await marco()).toBe('50.00')
    expect(await home()).toEqual({ quantidade: 1, valor: '50.00' })
    expect(opened.sqlite.prepare("SELECT COUNT(*) FROM classificacao_financeira WHERE origem = 'manual'").pluck().get()).toBe(1)
  })

  it('as duas versões corrigidas: continua uma só somando (a mais completa) e as duas correções permanecem', async () => {
    const menor = await importar(await fatura([LINHA_UNICA]))
    await corrigir(menor)
    const maior = await importar(await fatura([LINHA_UNICA, PARCELA]))
    await corrigir(maior)
    expect(await marco()).toBe('80.00')
    expect(await home()).toEqual({ quantidade: 2, valor: '80.00' })
    expect(opened.sqlite.prepare("SELECT COUNT(*) FROM classificacao_financeira WHERE origem = 'manual'").pluck().get()).toBe(2)
  })

  it('entre idênticas, a corrigida pela pessoa é a vigente', async () => {
    const a = await importar(await fatura([LINHA_UNICA]))
    const b = await fatura([LINHA_UNICA], '10 de Março', 1)
    await importar(b)
    const maiorId = [a, identificarDocumentoFisico(b).id].sort()[1]!
    await corrigir(maiorId)
    expect([...(await mapaCompetenciaFaturaC6(opened.db)).keys()]).toEqual([maiorId])
  })

  it('decisão humana prevalece: reexportação idêntica posterior não troca a escolha nem cria pendência', async () => {
    const a = await importar(await fatura([LINHA_UNICA]))
    await declararCompetenciaFaturaC6(opened.db, { documentos: [a], documentoEscolhidoId: a, ano: 2026, mes: 4 })
    await importar(await fatura([LINHA_UNICA], '10 de Março', 1))
    expect(await listarPendenciasFaturaC6(opened.db)).toEqual([])
    expect([...(await mapaCompetenciaFaturaC6(opened.db))]).toEqual([[a, { ano: 2026, mes: 4 }]])
    expect(await home()).toEqual({ quantidade: 1, valor: '50.00' })
  })

  it('decisão humana na versão menor: a versão maior nova continua pendente (a escolha da pessoa não é substituída)', async () => {
    const a = await importar(await fatura([LINHA_UNICA]))
    await declararCompetenciaFaturaC6(opened.db, { documentos: [a], documentoEscolhidoId: a, ano: 2026, mes: 3 })
    const maior = await importar(await fatura([LINHA_UNICA, PARCELA]))
    expect(await listarPendenciasFaturaC6(opened.db)).toEqual([maior])
    expect(await home()).toEqual({ quantidade: 1, valor: '50.00' }) // a versão maior espera: nunca soma junto com a escolhida
    expect(await marco()).toBe('50.00')
    expect(await versoes()).toEqual(new Map([[maior, 'espera']]))
  })
})
