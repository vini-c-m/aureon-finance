import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { construirOperacoesFinalizadasSintetico } from '../unit/ingestion/operacoes-finalizadas/fixtures.js'

/**
 *  (B8) — responsividade da importação de um arquivo grande SINTÉTICO (2.000 operações fictícias): mede o maior intervalo em que o laço de eventos do
 * processo principal ficou travado (é o que congela a janela: o IPC não é atendido) e garante o limite. Imprime só tempos, nenhum dado.
 */
let dir: string
let opened: OpenedDatabase
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'aureon-responsividade-')); opened = openDatabase(path.join(dir, 'aureon.db')) })
afterEach(async () => { await closeDatabase(opened); try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* descartável */ } })

const linhas = (n: number) => Array.from({ length: n }, (_, i) => {
  const d = String((i % 28) + 1).padStart(2, '0')
  const m = String((i % 12) + 1).padStart(2, '0')
  return `<tr><td>FICT${String(i).padStart(4, '0')}</td><td>Comprado</td><td>${d}/${m}/2022</td><td>Ações</td><td>CorretoraTeste</td><td>R$ 10,00</td><td>${(i % 50) + 1}</td><td>R$ 11,00</td><td>R$ 110,00</td><td>R$ ${(i % 9) + 1},00</td><td>1,00 %</td></tr>`
})

describe('Importação de 2.000 operações sintéticas', () => {
  it('o laço de eventos nunca fica travado mais que o limite (a janela continua respondendo) e o resultado é completo', async () => {
    const bytes = construirOperacoesFinalizadasSintetico({ linhasExtras: linhas(2000) })
    let maiorBloqueio = 0
    let ultimo = performance.now()
    const monitor = setInterval(() => { const agora = performance.now(); maiorBloqueio = Math.max(maiorBloqueio, agora - ultimo - 10); ultimo = agora }, 10)
    const inicio = performance.now()
    const r = await criarProcessadorComPromocaoAutomatica(opened.db, {})(bytes)
    const total = performance.now() - inicio
    maiorBloqueio = Math.max(maiorBloqueio, performance.now() - ultimo - 10) // o último trecho travado (o timer pode nunca ter rodado)
    clearInterval(monitor)
    if (process.env['AUREON_MEDICAO_ARQUIVO']) writeFileSync(process.env['AUREON_MEDICAO_ARQUIVO'], `total=${Math.round(total)}ms maiorBloqueio=${Math.round(maiorBloqueio)}ms
`)
    expect(r.reconhecido).toBe(true)
    expect(Number((opened.sqlite.prepare("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo = 'resultado-realizado'").get() as { n: number }).n)).toBe(2006)
    expect(maiorBloqueio).toBeLessThan(Number(process.env['AUREON_LIMITE_BLOQUEIO_MS'] ?? 200))
  }, 300_000)

  it('medição por fase (só quando AUREON_MEDICAO_ARQUIVO está definido)', async () => {
    if (!process.env['AUREON_MEDICAO_ARQUIVO']) return
    const { criarProcessadorComPersistencia } = await import('../../app/application/processar-documento.js')
    const { promoverItensElegiveis } = await import('../../app/application/promover-pendentes.js')
    const bytes = construirOperacoesFinalizadasSintetico({ linhasExtras: linhas(2000) })
    const t0 = performance.now()
    await criarProcessadorComPersistencia(opened.db, {})(bytes)
    const t1 = performance.now()
    await promoverItensElegiveis(opened.db)
    const t2 = performance.now()
    writeFileSync(`${process.env['AUREON_MEDICAO_ARQUIVO']}.fases`, `persistencia=${Math.round(t1 - t0)}ms promocao=${Math.round(t2 - t1)}ms
`)
  }, 300_000)
})
