import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { listarOperacoesSnapshotVigente, promoverSnapshotVigente } from '../../app/persistence/repositorio-resultado-realizado.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { construirOperacoesFinalizadasSintetico } from '../unit/ingestion/operacoes-finalizadas/fixtures.js'

/** Quantidade decimal de Operações Finalizadas: extração → registro/proposta → promoção → consulta, com valores monetários independentes. */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-of-quantidade-'))
  opened = openDatabase(path.join(tempDir, 'teste.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const linha = (ativo: string, qtd: string) =>
  `<tr><td>${ativo}</td><td>Comprado</td><td>05/05/2021</td><td>Ações</td><td>CorretoraTeste</td><td>R$ 20,00</td><td>${qtd}</td><td>R$ 21,00</td><td>R$ 105,00</td><td>R$ 5,00</td><td>5,00 %</td></tr>`

describe('Operações Finalizadas — quantidade decimal até a consulta', () => {
  it('preserva -0.01, -0,01, 1.175 e inteiros; valores monetários não dependem da quantidade; fatos antigos de outros ativos intactos', async () => {
    const bytes = construirOperacoesFinalizadasSintetico({ linhasExtras: [linha('DECA01', '-0.01'), linha('DECB02', '-0,01'), linha('MILC03', '1.175'), linha('INTD04', '44')] })
    const resultado = await criarProcessadorComPersistencia(opened.db)(bytes)
    expect(resultado.reconhecido).toBe(true)

    const registros = (await opened.db.selectFrom('registro_extraido').select('payload_json').execute()).map((r) => JSON.parse(r.payload_json) as Record<string, unknown>)
    const quantidadeDe = (ativo: string) => registros.find((r) => r['ativo'] === ativo)?.['quantidade']
    expect(quantidadeDe('DECA01')).toBe(-0.01)
    expect(quantidadeDe('DECB02')).toBe(-0.01)
    expect(quantidadeDe('MILC03')).toBe(1175)
    expect(quantidadeDe('INTD04')).toBe(44)
    expect(quantidadeDe('SINTX01')).toBe(5) // linha preexistente do fixture, inalterada
    // Valores monetários idênticos nas 4 linhas (a quantidade não os influencia)
    const monetarios = registros.filter((r) => ['DECA01', 'DECB02', 'MILC03', 'INTD04'].includes(String(r['ativo']))).map((r) => [r['precoLiquidacao'], r['totalLiquidacao'], r['resultado']])
    expect(new Set(monetarios.map((m) => JSON.stringify(m))).size).toBe(1)

    const promocao = await promoverSnapshotVigente(opened.db, identificarDocumentoFisico(bytes).id, 0)
    expect(promocao).toMatchObject({ sucesso: true })
    const entidades = (await opened.db.selectFrom('entidade_definitiva').select('payload_json').where('tipo', '=', 'resultado-realizado').execute()).map((e) => JSON.parse(e.payload_json) as Record<string, unknown>)
    expect(entidades.find((e) => e['ativo'] === 'DECA01')?.['quantidade']).toBe(-0.01)
    expect(entidades.find((e) => e['ativo'] === 'MILC03')?.['quantidade']).toBe(1175)

    const consulta = await listarOperacoesSnapshotVigente(opened.db)
    expect(consulta.vigente).toBe(true)
    expect(JSON.stringify(consulta)).toContain('-0.01')
  })

  it('formato de quantidade inesperado continua falhando explicitamente (nunca aproxima)', async () => {
    const bytes = construirOperacoesFinalizadasSintetico({ linhasExtras: [linha('BADE05', '1.23,45')] })
    const sucessoDe = (r: Awaited<ReturnType<ReturnType<typeof criarProcessadorComPersistencia>>>) =>
      r.reconhecido && r.modelo === 'multi-capacidade' && r.capacidades.length > 0 && r.capacidades.every((c) => c.sucesso)

    // Controle positivo: o MESMO documento com uma quantidade válida é processado com sucesso (a falha abaixo vem da quantidade).
    const controle = openDatabase(path.join(tempDir, 'controle.db'))
    try {
      const bom = construirOperacoesFinalizadasSintetico({ linhasExtras: [linha('BADE05', '1.234,5')] })
      expect(sucessoDe(await criarProcessadorComPersistencia(controle.db)(bom))).toBe(true)
    } finally {
      await closeDatabase(controle)
    }

    expect(sucessoDe(await criarProcessadorComPersistencia(opened.db)(bytes))).toBe(false)
    expect(await opened.db.selectFrom('entidade_definitiva').select('id').execute()).toHaveLength(0)
    expect(await opened.db.selectFrom('registro_extraido').select('id').execute()).toHaveLength(0)
  })
})
