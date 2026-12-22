import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { listarDivergenciasAtivos, resolverDivergenciaAtivos } from '../../app/application/identificacao-automatica-ativos.js'
import { declararCompetencia, obterCompetenciaDeclarada } from '../../app/persistence/repositorio-competencia.js'
import { listarFontesVinculaveis, removerTitularidade, vincularTitularidade } from '../../app/persistence/repositorio-titularidade.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { construirXpPosicaoSintetico } from '../unit/ingestion/xp-posicao/fixtures.js'

/** A decisão da pessoa vale só no campo decidido. Tudo sintético, banco descartável. */
const CHAVE = new Uint8Array(32).fill(7)
const F = 'Fulano Sintetico Teste'
const B = 'Beltrana Sintetica Teste'
const NOME = 'Ativos Fulano 28-02.xls'
let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-ativos-campo-'))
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
const idAtivos = () => (opened.sqlite.prepare('SELECT id FROM documento_fisico WHERE nome_arquivo_original = ?').get(NOME) as { id: string }).id
const fonte = async () => (await listarFontesVinculaveis(opened.db)).find((f) => f.referenciaDocumentoId === idAtivos() && f.escopo === 'documento')!
const xp = async (titular = F, data = '28/02/2026') => construirXpPosicaoSintetico({ conta: '11111111', titular, dataPosicaoBr: data })

describe('Ativos — decisão por campo', () => {
  it('Mês informado igual ao do XP não impede vincular o titular', async () => {
    const proc = processar()
    await proc(construirAtivosSintetico(), NOME)
    expect((await declararCompetencia(opened.db, idAtivos(), 0, { ano: 2026, mes: 2 })).sucesso).toBe(true)
    await proc(await xp(), 'xp.xlsx')
    expect((await fonte()).titular).toBe(F)
    expect(await obterCompetenciaDeclarada(opened.db, idAtivos())).toMatchObject({ ano: 2026, mes: 2, versao: 1 })
  })

  it('Titular escolhido não impede identificar o mês, e o titular é preservado', async () => {
    const proc = processar()
    await proc(construirAtivosSintetico(), NOME)
    expect((await vincularTitularidade(opened.db, { itens: [{ documentoFisicoId: idAtivos(), versaoEsperada: 0 }], titular: F, confirmado: true })).sucesso).toBe(true)
    await proc(await xp(), 'xp.xlsx')
    expect(await obterCompetenciaDeclarada(opened.db, idAtivos())).toMatchObject({ ano: 2026, mes: 2 })
    expect((await fonte()).titular).toBe(F)
  })

  it('mês informado diferente do XP: nada é corrigido nem vinculado', async () => {
    const proc = processar()
    await proc(construirAtivosSintetico(), NOME)
    await declararCompetencia(opened.db, idAtivos(), 0, { ano: 2026, mes: 3 })
    await proc(await xp(), 'xp.xlsx')
    expect((await fonte()).titular).toBeNull()
    expect(await obterCompetenciaDeclarada(opened.db, idAtivos())).toMatchObject({ ano: 2026, mes: 3, versao: 1 })
  })

  it('divergência de mês aparece com os dois valores; usar a evidência corrige o mês e vincula o titular', async () => {
    const proc = processar()
    await proc(construirAtivosSintetico(), NOME)
    await declararCompetencia(opened.db, idAtivos(), 0, { ano: 2026, mes: 3 })
    await proc(await xp(), 'xp.xlsx')
    expect(await listarDivergenciasAtivos(opened.db)).toEqual([expect.objectContaining({ mesInformado: { ano: 2026, mes: 3 }, mesEvidencia: { ano: 2026, mes: 2 }, titularEvidencia: F, podeUsarEvidencia: true })])
    expect(await resolverDivergenciaAtivos(opened.db, idAtivos(), 'usar-evidencia')).toEqual({ aplicado: true })
    expect(await obterCompetenciaDeclarada(opened.db, idAtivos())).toMatchObject({ ano: 2026, mes: 2, versao: 2 })
    expect((await fonte()).titular).toBe(F)
    expect(await listarDivergenciasAtivos(opened.db)).toEqual([])
  })

  it('manter vale para os valores vistos; mudar o mês informado reabre a divergência', async () => {
    const proc = processar()
    await proc(construirAtivosSintetico(), NOME)
    await declararCompetencia(opened.db, idAtivos(), 0, { ano: 2026, mes: 3 })
    await proc(await xp(), 'xp.xlsx')
    await resolverDivergenciaAtivos(opened.db, idAtivos(), 'manter')
    expect(await listarDivergenciasAtivos(opened.db)).toEqual([])
    expect(await obterCompetenciaDeclarada(opened.db, idAtivos())).toMatchObject({ mes: 3, versao: 1 })
    await declararCompetencia(opened.db, idAtivos(), 1, { ano: 2026, mes: 4 })
    expect(await listarDivergenciasAtivos(opened.db)).toHaveLength(1)
  })

  it('titular divergente não pode ser resolvido com um clique', async () => {
    const proc = processar()
    await proc(construirAtivosSintetico(), NOME)
    await vincularTitularidade(opened.db, { itens: [{ documentoFisicoId: idAtivos(), versaoEsperada: 0 }], titular: B, confirmado: true })
    await proc(await xp(), 'xp.xlsx')
    expect((await listarDivergenciasAtivos(opened.db))[0]).toMatchObject({ titularInformado: B, titularEvidencia: F, podeUsarEvidencia: false })
    expect(await resolverDivergenciaAtivos(opened.db, idAtivos(), 'usar-evidencia')).toEqual({ aplicado: false })
    expect((await fonte()).titular).toBe(B)
  })

  it('fluxo normal e idempotência: sem resposta, identifica uma vez e não gera divergência', async () => {
    const proc = processar()
    await proc(construirAtivosSintetico(), NOME)
    await proc(await xp(), 'xp.xlsx')
    await proc(await xp(F, '31/03/2026'), 'xp-2.xlsx')
    expect((await fonte()).titular).toBe(F)
    expect(await obterCompetenciaDeclarada(opened.db, idAtivos())).toMatchObject({ ano: 2026, mes: 2, versao: 1 })
    expect(await listarDivergenciasAtivos(opened.db)).toEqual([])
  })

  it('titular removido pela pessoa nunca volta sozinho, nem o mês é deduzido', async () => {
    const proc = processar()
    await proc(construirAtivosSintetico(), NOME)
    await vincularTitularidade(opened.db, { itens: [{ documentoFisicoId: idAtivos(), versaoEsperada: 0 }], titular: F, confirmado: true })
    await removerTitularidade(opened.db, { itens: [{ documentoFisicoId: idAtivos(), versaoEsperada: (await fonte()).versao }], confirmado: true })
    await proc(await xp(), 'xp.xlsx')
    expect((await fonte()).titular).toBeNull()
    expect(await obterCompetenciaDeclarada(opened.db, idAtivos())).toBeNull()
  })

  it('titular escolhido diferente do XP: o mês não é deduzido dessa evidência', async () => {
    const proc = processar()
    await proc(construirAtivosSintetico(), NOME)
    await vincularTitularidade(opened.db, { itens: [{ documentoFisicoId: idAtivos(), versaoEsperada: 0 }], titular: B, confirmado: true })
    await proc(await xp(), 'xp.xlsx')
    expect((await fonte()).titular).toBe(B)
    expect(await obterCompetenciaDeclarada(opened.db, idAtivos())).toBeNull()
  })
})
