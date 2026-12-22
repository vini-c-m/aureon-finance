import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import {
  declararCompetenciaFaturaC6,
  revogarCompetenciaFaturaC6,
  listarDecisoesFaturaC6,
  consultarDecisaoAtivaPorDocumentoC6,
  mapaCompetenciaFaturaC6,
  listarPendenciasFaturaC6,
  listarHistoricoDecisaoFaturaC6,
  DecisaoFaturaC6RecusadaError
} from '../../app/persistence/repositorio-decisao-fatura-c6.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { construirFaturaC6Sintetica, LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'
import { construirC6Sintetico, type LinhaC6Sintetica } from '../unit/ingestion/c6/fixtures.js'

/**
 * Resolução HUMANA da fatura C6 (fatia dedicada): mês/ano por documento + equivalência entre reemissões.
 * Nunca deriva de final de cartão, nome de aba, valor ou k/n. Banco descartável, faturas C6 sintéticas
 * (não cifradas — o parser aceita fatura C6 em claro para fins de teste, mesma técnica de
 * `tests/unit/ingestion/c6-fatura`).
 */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-decisao-c6-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(e as Error).message}`)
    }
  }
})

const proc = () => criarProcessadorComPersistencia(opened.db)

function instalarCredencial(arquivo: string, senha: string): string {
  process.env['LOCALAPPDATA'] = path.join(tempDir, 'AppData')
  const dirSecrets = path.join(tempDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dirSecrets, { recursive: true })
  const protegido = Dpapi.protectData(Buffer.from(senha, 'utf16le'), null, 'CurrentUser')
  writeFileSync(path.join(dirSecrets, arquivo), Buffer.from(protegido).toString('hex'), 'utf-8')
  return senha
}

/** Importa uma fatura C6 sintética (SEMPRE cifrada — a fatura C6 real chega protegida); devolve o documento_fisico_id. */
async function importarFaturaC6(opcoes: Parameters<typeof construirFaturaC6Sintetica>[0]): Promise<string> {
  const senha = instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-decisao-fatura-c6-000')
  const bytes = new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica(opcoes)), { password: senha }))
  await proc()(bytes)
  return identificarDocumentoFisico(bytes).id
}

/** C6 Extrato SEMPRE chega protegido — cifra com a credencial PRÓPRIA de extrato (distinta da de fatura). */
async function importarC6Extrato(linhas: LinhaC6Sintetica[]): Promise<string> {
  const senha = instalarCredencial('c6-extrato-conta.dpapi', 'senha-teste-decisao-fatura-c6-extrato-000')
  const bytes = new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirC6Sintetico({ linhas })), { password: senha }))
  await proc()(bytes)
  return identificarDocumentoFisico(bytes).id
}

describe('declararCompetenciaFaturaC6 — validação e idempotência', () => {
  it('declara com sucesso para um documento C6 fatura existente; a mesma solicitação (mesmos documentos+mês/ano) é reaproveitada', async () => {
    const doc = await importarFaturaC6({})
    const r1 = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3 })
    expect(r1).toMatchObject({ reaproveitado: false, invalidadas: [] })

    const r2 = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3 })
    expect(r2).toMatchObject({ decisaoId: r1.decisaoId, reaproveitado: true })
    const historico = await listarHistoricoDecisaoFaturaC6(opened.db, r1.decisaoId)
    expect(historico).toHaveLength(1) // a repetição não gravou nada novo
  })

  it('recusa documento inexistente', async () => {
    const inexistente = '0'.repeat(64)
    await expect(declararCompetenciaFaturaC6(opened.db, { documentos: [inexistente], documentoEscolhidoId: inexistente, ano: 2026, mes: 3 })).rejects.toThrow(DecisaoFaturaC6RecusadaError)
    await expect(declararCompetenciaFaturaC6(opened.db, { documentos: [inexistente], documentoEscolhidoId: inexistente, ano: 2026, mes: 3 })).rejects.toMatchObject({ codigo: 'documento-nao-encontrado' })
  })

  it('recusa quando o escolhido não está no conjunto declarado', async () => {
    const doc = await importarFaturaC6({})
    await expect(declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: '1'.repeat(64), ano: 2026, mes: 3 })).rejects.toMatchObject({
      codigo: 'documento-escolhido-fora-do-conjunto'
    })
  })

  it('recusa documento que existe mas não é fatura C6 (ex.: C6 extrato)', async () => {
    const doc = await importarC6Extrato([{ dataLancamento: '01/03/2026', dataContabil: '01/03/2026', titulo: 'PIX', descricao: '', entrada: 0, saida: 100, saldoDoDia: 900 }])
    await expect(declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3 })).rejects.toMatchObject({ codigo: 'documento-nao-e-fatura-c6' })
  })

  it('recusa mês/ano inválido, sem tocar o banco', async () => {
    const doc = await importarFaturaC6({})
    await expect(declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 13 })).rejects.toMatchObject({ codigo: 'ano-mes-invalido' })
    await expect(declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 1999, mes: 3 })).rejects.toMatchObject({ codigo: 'ano-mes-invalido' })
    expect(await listarDecisoesFaturaC6(opened.db)).toEqual([])
  })

  it('recusa conjunto vazio', async () => {
    await expect(declararCompetenciaFaturaC6(opened.db, { documentos: [], documentoEscolhidoId: '', ano: 2026, mes: 3 })).rejects.toMatchObject({ codigo: 'documentos-vazio' })
  })
})

describe('invalidação por documento novo (nunca por final de cartão, aba, valor ou k/n)', () => {
  it('uma decisão nova cobrindo um documento já ativo INVALIDA a antiga; a nova fica ativa', async () => {
    const doc1 = await importarFaturaC6({ nomeAba: '05 de Março' })
    const doc2 = await importarFaturaC6({ nomeAba: '05 de Março', linhas: [{ ...LINHA_UNICA, descricao: 'REEMISSAO' }] }) // mesma aba, MESMO final de cartão (padrão), conteúdo diferente

    const primeira = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1], documentoEscolhidoId: doc1, ano: 2026, mes: 3 })
    expect((await consultarDecisaoAtivaPorDocumentoC6(opened.db, doc1))?.decisaoId).toBe(primeira.decisaoId)

    // Documento novo (reemissão) revela que a decisão original estava incompleta — nunca agrupado automaticamente por aba/final de cartão.
    // O humano escolhe doc2 como o válido: doc1 fica reconhecido (mesma fatura), mas NUNCA soma junto (evita dupla contagem).
    const segunda = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1, doc2], documentoEscolhidoId: doc2, ano: 2026, mes: 3 })
    expect(segunda.invalidadas).toEqual([primeira.decisaoId])

    const decisoes = await listarDecisoesFaturaC6(opened.db)
    expect(decisoes.find((d) => d.id === primeira.decisaoId)?.estado).toBe('invalidada')
    const decisaoAtiva = decisoes.find((d) => d.id === segunda.decisaoId)
    expect(decisaoAtiva?.estado).toBe('ativa')
    expect(decisaoAtiva?.documentoEscolhidoId).toBe(doc2)

    const mapa = await mapaCompetenciaFaturaC6(opened.db)
    expect(mapa.get(doc1)).toBeUndefined() // reemissão reconhecida, mas NÃO escolhida: nunca conta
    expect(mapa.get(doc2)).toEqual({ ano: 2026, mes: 3 }) // só o escolhido conta
    expect(await consultarDecisaoAtivaPorDocumentoC6(opened.db, doc1)).toMatchObject({ decisaoId: segunda.decisaoId, escolhido: false })
    expect(await consultarDecisaoAtivaPorDocumentoC6(opened.db, doc2)).toMatchObject({ decisaoId: segunda.decisaoId, escolhido: true })
  })

  it('duas faturas com MESMO final de cartão e MESMA aba, mas NUNCA declaradas juntas, permanecem em decisões INDEPENDENTES (nenhum agrupamento automático)', async () => {
    const doc1 = await importarFaturaC6({ nomeAba: '05 de Março' })
    const doc2 = await importarFaturaC6({ nomeAba: '05 de Março', linhas: [{ ...LINHA_UNICA, valorReais: 999.99 }] })
    const d1 = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1], documentoEscolhidoId: doc1, ano: 2026, mes: 1 })
    const d2 = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc2], documentoEscolhidoId: doc2, ano: 2026, mes: 6 }) // mês bem diferente da "pista" da aba
    expect(d2.invalidadas).toEqual([]) // documentos distintos, nenhuma invalidação cruzada

    const mapa = await mapaCompetenciaFaturaC6(opened.db)
    expect(mapa.get(doc1)).toEqual({ ano: 2026, mes: 1 })
    expect(mapa.get(doc2)).toEqual({ ano: 2026, mes: 6 }) // cada documento com sua própria competência, nunca deduzida da aba
  })
})

describe('revogação — ação humana explícita, distinta de invalidação', () => {
  it('revoga uma decisão ativa; repetir a revogação é idempotente; documento volta a aparecer nas pendências', async () => {
    const doc = await importarFaturaC6({})
    const decisao = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3 })
    expect(await listarPendenciasFaturaC6(opened.db)).not.toContain(doc)

    const r1 = await revogarCompetenciaFaturaC6(opened.db, { decisaoId: decisao.decisaoId })
    expect(r1).toMatchObject({ reaproveitado: false })
    expect((await listarDecisoesFaturaC6(opened.db)).find((d) => d.id === decisao.decisaoId)?.estado).toBe('revogada')
    expect(await consultarDecisaoAtivaPorDocumentoC6(opened.db, doc)).toBeNull()
    expect(await listarPendenciasFaturaC6(opened.db)).toContain(doc) // sem decisão ativa: pendente de novo

    const r2 = await revogarCompetenciaFaturaC6(opened.db, { decisaoId: decisao.decisaoId })
    expect(r2).toMatchObject({ reaproveitado: true }) // repetição idempotente
  })

  it('recusa revogar decisão inexistente ou já invalidada', async () => {
    await expect(revogarCompetenciaFaturaC6(opened.db, { decisaoId: 999999 })).rejects.toMatchObject({ codigo: 'decisao-inexistente' })

    const doc1 = await importarFaturaC6({})
    const doc2 = await importarFaturaC6({ linhas: [{ ...LINHA_UNICA, valorReais: 55.55 }] })
    const primeira = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1], documentoEscolhidoId: doc1, ano: 2026, mes: 3 })
    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1, doc2], documentoEscolhidoId: doc2, ano: 2026, mes: 3 }) // invalida a primeira
    await expect(revogarCompetenciaFaturaC6(opened.db, { decisaoId: primeira.decisaoId })).rejects.toMatchObject({ codigo: 'decisao-nao-ativa' })
  })
})

describe('Pendências — documentos C6 fatura sem decisão ativa', () => {
  it('documento recém-importado aparece pendente; some ao ser coberto por uma decisão; nenhum outro formato entra na lista', async () => {
    const docFatura = await importarFaturaC6({})
    await importarC6Extrato([{ dataLancamento: '01/03/2026', dataContabil: '01/03/2026', titulo: 'PIX', descricao: '', entrada: 0, saida: 50, saldoDoDia: 950 }])

    const pendencias = await listarPendenciasFaturaC6(opened.db)
    expect(pendencias).toEqual([docFatura]) // só a fatura C6, nunca o extrato

    await declararCompetenciaFaturaC6(opened.db, { documentos: [docFatura], documentoEscolhidoId: docFatura, ano: 2026, mes: 3 })
    expect(await listarPendenciasFaturaC6(opened.db)).toEqual([])
  })
})

describe('histórico append-only', () => {
  it('registra declaração, invalidação e revogação em ordem, sem apagar nada', async () => {
    const doc1 = await importarFaturaC6({})
    const doc2 = await importarFaturaC6({ linhas: [{ ...LINHA_UNICA, valorReais: 12.34 }] })
    const primeira = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1], documentoEscolhidoId: doc1, ano: 2026, mes: 3 })
    const segunda = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1, doc2], documentoEscolhidoId: doc2, ano: 2026, mes: 3 })
    await revogarCompetenciaFaturaC6(opened.db, { decisaoId: segunda.decisaoId })

    const h1 = await listarHistoricoDecisaoFaturaC6(opened.db, primeira.decisaoId)
    expect(h1.map((h) => h.estadoNovo)).toEqual(['ativa', 'invalidada'])
    const h2 = await listarHistoricoDecisaoFaturaC6(opened.db, segunda.decisaoId)
    expect(h2.map((h) => h.estadoNovo)).toEqual(['ativa', 'revogada'])
  })
})
