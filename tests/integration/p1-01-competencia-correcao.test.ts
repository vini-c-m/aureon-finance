import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { declararCompetenciaDocumento, listarCompetenciasDeclaradasIpc } from '../../app/application/competencia.js'
import { obterResumoCarteiraMensal } from '../../app/application/resumo-carteira.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { impressaoTabelas } from '../../app/persistence/backup-banco.js'

/** Corrigir a competência já declarada, com versão, histórico e proteção contra snapshots Ativos repetidos. */
let tempDir: string
let opened: OpenedDatabase
const dbPath = () => path.join(tempDir, 'aureon.db')

beforeEach(() => { tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-p101-')); opened = openDatabase(dbPath()) })
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) try { rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* temporário */ }
})

const docA = () => construirAtivosSintetico()
const docB = () => construirAtivosSintetico({ comColunasInes: true })
async function importar(bytes: Uint8Array, nome: string) {
  await criarProcessadorComPersistencia(opened.db)(bytes, nome)
  await promoverItensElegiveis(opened.db)
  return identificarDocumentoFisico(bytes).id
}
const ativos = async (ano: number, mes: number) => (await obterResumoCarteiraMensal(opened.db, { ano, mes })).fontes.find((f) => f.origem === 'Ativos')!
const contarEntidades = () => (opened.sqlite.prepare("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo='posicao-observada'").get() as { n: number }).n

describe('Ver e corrigir a competência declarada', () => {
  it('lista a competência declarada com versão e histórico; corrigir move o documento de mês, sem duplicar, e preserva a decisão anterior', async () => {
    const id = await importar(docA(), 'Ativos R 31-03.xls')
    expect(await listarCompetenciasDeclaradasIpc(opened.db)).toEqual([])
    expect(await declararCompetenciaDocumento(opened.db, { documentoFisicoId: id, versaoEsperada: 0, periodo: { ano: 2026, mes: 2 } })).toEqual({ sucesso: true, versao: 1 })
    const antes = contarEntidades()
    const [item] = await listarCompetenciasDeclaradasIpc(opened.db)
    expect(item).toMatchObject({ documentoFisicoId: id, nomeArquivoOriginal: 'Ativos R 31-03.xls', periodo: { ano: 2026, mes: 2 }, versao: 1 })
    expect(item!.historico).toHaveLength(1)
    expect((await ativos(2026, 2)).quantidadePosicoes).toBeGreaterThan(0)
    const totalFev = (await ativos(2026, 2)).totalDentroDaFonte

    // Corrige para março usando a versão LIDA (como a interface faz).
    expect(await declararCompetenciaDocumento(opened.db, { documentoFisicoId: id, versaoEsperada: item!.versao, periodo: { ano: 2026, mes: 3 } })).toEqual({ sucesso: true, versao: 2 })
    expect((await ativos(2026, 2)).quantidadePosicoes).toBe(0)
    expect((await ativos(2026, 3)).totalDentroDaFonte).toBe(totalFev) // mesmo valor, outro mês: nada somado nem perdido
    expect(contarEntidades()).toBe(antes) // nenhuma duplicação
    const [corrigido] = await listarCompetenciasDeclaradasIpc(opened.db)
    expect(corrigido).toMatchObject({ periodo: { ano: 2026, mes: 3 }, versao: 2 })
    expect(corrigido!.historico.map((h) => [h.anterior, h.novo])).toEqual([[null, { ano: 2026, mes: 2 }], [{ ano: 2026, mes: 2 }, { ano: 2026, mes: 3 }]])
  })

  it('conflito de versão: uma correção feita sobre leitura desatualizada é recusada e nada muda', async () => {
    const id = await importar(docA(), 'Ativos R.xls')
    await declararCompetenciaDocumento(opened.db, { documentoFisicoId: id, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    await declararCompetenciaDocumento(opened.db, { documentoFisicoId: id, versaoEsperada: 1, periodo: { ano: 2026, mes: 4 } }) // outra ação já mudou (v2)
    const foto = impressaoTabelas(opened.sqlite)
    expect(await declararCompetenciaDocumento(opened.db, { documentoFisicoId: id, versaoEsperada: 1, periodo: { ano: 2026, mes: 5 } })).toEqual({ sucesso: false, motivo: 'conflito_versao' })
    expect(impressaoTabelas(opened.sqlite)).toEqual(foto)
  })

  it('a correção sobrevive ao reinício e o histórico continua append-only', async () => {
    const id = await importar(docA(), 'Ativos R.xls')
    await declararCompetenciaDocumento(opened.db, { documentoFisicoId: id, versaoEsperada: 0, periodo: { ano: 2026, mes: 2 } })
    await declararCompetenciaDocumento(opened.db, { documentoFisicoId: id, versaoEsperada: 1, periodo: { ano: 2026, mes: 3 } })
    await closeDatabase(opened)
    opened = openDatabase(dbPath())
    const [item] = await listarCompetenciasDeclaradasIpc(opened.db)
    expect(item).toMatchObject({ periodo: { ano: 2026, mes: 3 }, versao: 2 })
    expect(item!.historico).toHaveLength(2)
    expect((await ativos(2026, 3)).quantidadePosicoes).toBeGreaterThan(0)
  })
})

describe('Snapshots Ativos repetidos na mesma competência', () => {
  it('dois documentos Ativos distintos na MESMA competência e sem titular comprovado não são somados; corrigir um deles restaura o total correto', async () => {
    const a = await importar(docA(), 'Ativos R 31-03.xls')
    const b = await importar(docB(), 'Ativos T 31-03.xls')
    expect(a).not.toBe(b)
    await declararCompetenciaDocumento(opened.db, { documentoFisicoId: a, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    await declararCompetenciaDocumento(opened.db, { documentoFisicoId: b, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    const mar = await ativos(2026, 3)
    expect(mar).toMatchObject({ snapshotsRepetidos: true, totalDentroDaFonte: null, composicaoPorAtivo: [] })
    const resumo = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    expect(resumo.patrimonioTotal).toEqual({ disponivel: false, motivo: 'snapshots_ativos_repetidos' })

    // O usuário corrige o mês de B (decisão explícita, versionada): cada mês volta a ter um único snapshot.
    await declararCompetenciaDocumento(opened.db, { documentoFisicoId: b, versaoEsperada: 1, periodo: { ano: 2026, mes: 4 } })
    const marDepois = await ativos(2026, 3)
    expect(marDepois.snapshotsRepetidos).toBe(false)
    expect(marDepois.totalDentroDaFonte).not.toBeNull()
    expect((await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })).patrimonioTotal).toMatchObject({ disponivel: true })
    expect((await ativos(2026, 4)).snapshotsRepetidos).toBe(false)
  })
})
