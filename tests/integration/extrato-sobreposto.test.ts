import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { decidirExtratoSobreposto } from '../../app/application/extratos-sobrepostos.js'
import { listarDocumentosOrganizados } from '../../app/application/documentos-historico.js'
import { listarSobreposicoesAbertas } from '../../app/persistence/repositorio-sobreposicao-extrato.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'

/** Extrato baixado de novo, com um dia diferente na sobreposição, não pode ser somado por inteiro. Tudo sintético, banco descartável. */
const CHAVE = new Uint8Array(32).fill(7)
let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-sobreposto-'))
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

const processar = () => criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
const transacoes = (): number => (opened.sqlite.prepare(`SELECT COUNT(*) c FROM entidade_definitiva WHERE tipo = 'transacao'`).get() as { c: number }).c
const somaCentavos = (): number => (opened.sqlite.prepare(`SELECT COALESCE(SUM(valor_principal_centavos), 0) s FROM entidade_definitiva WHERE tipo = 'transacao'`).get() as { s: number }).s

const variar = (b: Uint8Array): Uint8Array => new Uint8Array(Buffer.concat([Buffer.from(b), Buffer.from([0])]))
const abertas = () => listarSobreposicoesAbertas(opened.db)
const L = (data: string, descricao: string, id: string, valor: string) => [data, 'Compra com Cartão', descricao, id, valor, 'Saída']
const A = L('02/03/2026', 'PADARIA SINTETICA', '90001', '-30,00')
const B = L('04/03/2026', 'MERCADO SINTETICO', '90002', '-40,00')
const TARDE = L('04/03/2026', 'LOJA TARDE', '90003', '-10,00')
const NOVO = L('10/03/2026', 'LOJA NOVA', '90004', '-5,00')

describe('Extrato sobreposto', () => {
  it('último dia incompleto: entra só a diferença, nunca o documento inteiro', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([A, B]), 'a.xlsx')
    await proc(await construirBancoASintetico([A, B, TARDE, NOVO]), 'b.xlsx')
    expect(transacoes()).toBe(4)
    expect(somaCentavos()).toBe(-8500)
    expect(await abertas()).toHaveLength(0)
  })

  it('reimportar o extrato maior depois não muda nada', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([A, B]), 'a.xlsx')
    await proc(await construirBancoASintetico([A, B, TARDE, NOVO]), 'b.xlsx')
    await proc(variar(await construirBancoASintetico([A, B, TARDE, NOVO])), 'c.xlsx')
    expect(transacoes()).toBe(4)
    expect(await abertas()).toHaveLength(0)
  })

  it('a ordem inversa (extrato completo antes do parcial) dá o mesmo resultado', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([A, B, TARDE, NOVO]), 'b.xlsx')
    await proc(await construirBancoASintetico([A, B]), 'a.xlsx')
    expect(transacoes()).toBe(4)
    expect(somaCentavos()).toBe(-8500)
    expect(await abertas()).toHaveLength(0)
  })

  it('lançamentos gêmeos legítimos são preservados na sobreposição', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([A, B, B]), 'a.xlsx')
    await proc(await construirBancoASintetico([A, B, B, NOVO]), 'b.xlsx')
    expect(transacoes()).toBe(4)
    expect(somaCentavos()).toBe(-14500 + 0 + 0 + 0 + 3000 + 0 + 0)
  })

  it('dia intermediário divergente: não soma, gera pendência e os dias que conferem seguem normais', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([A, B, NOVO]), 'a.xlsx')
    await proc(await construirBancoASintetico([A, B, TARDE, NOVO]), 'b.xlsx')
    expect(transacoes()).toBe(3)
    const [p] = await abertas()
    expect(p).toMatchObject({ motivo: 'dia-divergente', linhasRetidas: 1, diasDivergentes: ['2026-03-04'] })
  })

  it('"Documentos organizados" informa as linhas aguardando só enquanto a pendência está aberta', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([A, B, NOVO]), 'a.xlsx')
    await proc(await construirBancoASintetico([A, B, TARDE, NOVO]), 'b.xlsx')
    const aguardando = async () => (await listarDocumentosOrganizados(opened.db)).map((d) => [d.nomeArquivoOriginal, d.movimentacoesAguardandoDecisao ?? 0]).sort()
    expect(await aguardando()).toEqual([['a.xlsx', 0], ['b.xlsx', 1]])
    const [p] = await abertas()
    await decidirExtratoSobreposto(opened.db, p!.id, 'manter')
    expect(await aguardando()).toEqual([['a.xlsx', 0], ['b.xlsx', 0]])
    expect(transacoes()).toBe(3)
  })

  it('incluir leva só as linhas retidas para os totais; decidir de novo não duplica', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([A, B, NOVO]), 'a.xlsx')
    await proc(await construirBancoASintetico([A, B, TARDE, NOVO]), 'b.xlsx')
    const [p] = await abertas()
    expect(await decidirExtratoSobreposto(opened.db, p!.id, 'incluir')).toEqual({ aplicado: true })
    expect(transacoes()).toBe(4)
    expect(await decidirExtratoSobreposto(opened.db, p!.id, 'incluir')).toEqual({ aplicado: false })
    expect(transacoes()).toBe(4)
    expect(await abertas()).toHaveLength(0)
  })

  it('manter não altera os totais e a linha continua como evidência', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([A, B, NOVO]), 'a.xlsx')
    await proc(await construirBancoASintetico([A, B, TARDE, NOVO]), 'b.xlsx')
    const [p] = await abertas()
    await decidirExtratoSobreposto(opened.db, p!.id, 'manter')
    expect(transacoes()).toBe(3)
    expect(await abertas()).toHaveLength(0)
    expect((opened.sqlite.prepare(`SELECT COUNT(*) c FROM registro_extraido WHERE provenancia_json LIKE '%retencaoExtrato%'`).get() as { c: number }).c).toBe(1)
  })

  it('baixar de novo o mesmo extrato divergente não abre outra pendência nem desfaz o "manter"', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([A, B, NOVO]), 'a.xlsx')
    const divergente = await construirBancoASintetico([A, B, TARDE, NOVO])
    await proc(divergente, 'b.xlsx')
    await proc(variar(divergente), 'c.xlsx')
    expect(await abertas()).toHaveLength(1)
    const [p] = await abertas()
    await decidirExtratoSobreposto(opened.db, p!.id, 'manter')
    await proc(new Uint8Array([...variar(divergente), 1]), 'd.xlsx')
    expect(await abertas()).toHaveLength(0)
    expect(transacoes()).toBe(3)
  })

  it('duas pendências com a mesma linha: incluir as duas não duplica', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([A, B, NOVO]), 'a.xlsx')
    const OUTRA = L('04/03/2026', 'LOJA OUTRA', '90005', '-7,00')
    await proc(await construirBancoASintetico([A, B, TARDE, NOVO]), 'b.xlsx')
    await proc(await construirBancoASintetico([A, B, TARDE, OUTRA, NOVO]), 'c.xlsx')
    const pendencias = await abertas()
    expect(pendencias).toHaveLength(2)
    for (const p of pendencias) await decidirExtratoSobreposto(opened.db, p.id, 'incluir')
    expect(transacoes()).toBe(5)
    expect(somaCentavos()).toBe(-9200)
  })

  it('outra conta no mesmo período: nada entra até a pessoa confirmar', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([A, B]), 'conta-1.xlsx')
    await proc(await construirBancoASintetico([L('03/03/2026', 'OUTRA LOJA', '80001', '-11,00'), L('03/03/2026', 'OUTRA LOJA 2', '80002', '-12,00')]), 'conta-2.xlsx')
    expect(transacoes()).toBe(2)
    const [p] = await abertas()
    expect(p).toMatchObject({ motivo: 'sem-dia-compativel', linhasRetidas: 2 })
    await decidirExtratoSobreposto(opened.db, p!.id, 'incluir')
    expect(transacoes()).toBe(4)
  })

  it('migração: nada existente é alterado e a versão é registrada', () => {
    expect(opened.migrationVersion).toBeGreaterThanOrEqual(67)
    expect((opened.sqlite.prepare(`SELECT COUNT(*) c FROM extrato_sobreposicao`).get() as { c: number }).c).toBe(0)
  })
})
