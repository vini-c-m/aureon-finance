import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { avaliarIntegridadeImportacao } from '../../app/application/integridade-importacao.js'
import { construirFaturaSantanderRevisao, type OpcoesFaturaSinteticaRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao.js'

/** Faturas Santander de anos diferentes com as mesmas linhas (dd/mm sem ano). Dados 100% sintéticos. */
let dir: string
let opened: OpenedDatabase
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-d3-'))
  opened = openDatabase(path.join(dir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
})
const importar = async (op: OpcoesFaturaSinteticaRevisao, nome = 'fatura.pdf') => {
  const r = await criarProcessadorComPromocaoAutomatica(opened.db)(construirFaturaSantanderRevisao(op), nome)
  if (!r.reconhecido || r.modelo !== 'fatura-santander') throw new Error('não reconhecida')
  return r
}
const meses = () =>
  Object.fromEntries((opened.sqlite.prepare("SELECT periodo_ano || '-' || periodo_mes AS m, COUNT(*) AS n FROM entidade_definitiva WHERE tipo = 'transacao' AND excluida_em IS NULL GROUP BY 1 ORDER BY 1").all() as { m: string; n: number }[]).map((l) => [l.m, l.n]))
const total = () => Object.values(meses()).reduce((a, b) => a + b, 0)

describe('Mesma linha, outro ano', () => {
  it('a fatura do ano seguinte entra na competência dela, nas duas ordens, e não mexe na anterior', async () => {
    for (const ordem of [['15/12/2026', '15/12/2027'], ['15/12/2027', '15/12/2026']]) {
      await closeDatabase(opened)
      opened = openDatabase(path.join(dir, `${ordem[0]!.slice(6)}.db`))
      await importar({ vencimento: ordem[0]! })
      const antes = meses()
      const r = await importar({ vencimento: ordem[1]! }, 'outra.pdf')
      expect(r.reaproveitado).toBe(false)
      expect(avaliarIntegridadeImportacao(r)).toMatchObject({ nivel: 'integral' })
      const depois = meses()
      expect(depois).toMatchObject(antes)
      expect(Object.keys(depois)).toHaveLength(Object.keys(antes).length + 1)
      expect(Object.values(depois)).toEqual([3, 3])
    }
  })
  it('mesmo arquivo, mesmo arquivo renomeado e reexportação com bytes diferentes continuam reconhecidos', async () => {
    await importar({ vencimento: '15/12/2026' })
    await importar({ vencimento: '15/12/2027' })
    const n = total()
    for (const op of [{ vencimento: '15/12/2027' }, { vencimento: '15/12/2027', bytesDiferentes: true }, { vencimento: '15/12/2026', bytesDiferentes: true }]) {
      const r = await importar(op, 'qualquer nome.pdf')
      expect(r.reaproveitado).toBe(true)
      expect(r.mesmosLancamentosOutroVencimento).toBeUndefined()
    }
    expect(total()).toBe(n)
  })
  it('vencimento ilegível em um dos lados nunca separa: segue a proteção', async () => {
    await importar({ vencimento: '15/12/2026' })
    const n = total()
    expect((await importar({ vencimento: 'ilegivel' })).reaproveitado).toBe(true)
    expect(total()).toBe(n)
  })
  it('ambíguo (outro mês, menos de um ano): nada é somado e a pessoa é avisada, também ao reapresentar', async () => {
    await importar({ vencimento: '15/12/2026' })
    const n = total()
    for (let i = 0; i < 2; i++) {
      const r = await importar({ vencimento: '15/01/2027' })
      expect(r).toMatchObject({ reaproveitado: true, mesmosLancamentosOutroVencimento: true })
      expect(avaliarIntegridadeImportacao(r)).toMatchObject({ nivel: 'exige-conferencia', mensagem: expect.stringContaining('adicione os lançamentos manualmente') })
    }
    expect(total()).toBe(n)
  })
})
