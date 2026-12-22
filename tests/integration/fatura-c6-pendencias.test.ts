import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import {
  declararFaturaC6,
  obterPendenciasFaturaC6,
  revogarFaturaC6,
  validarDeclararFaturaC6Input,
  validarRevogarFaturaC6Input,
  PayloadFaturaC6InvalidoError
} from '../../app/application/fatura-c6-pendencias.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { construirFaturaC6Sintetica, LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'

/** Camada IPC da resolução humana da fatura C6 (Pendências) — validação de entrada + leitura que nunca lança. */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-ipc-fatura-c6-'))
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

async function importarFaturaC6(): Promise<string> {
  process.env['LOCALAPPDATA'] = path.join(tempDir, 'AppData')
  const dirSecrets = path.join(tempDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dirSecrets, { recursive: true })
  const senha = 'senha-teste-ipc-fatura-c6-000'
  const protegido = Dpapi.protectData(Buffer.from(senha, 'utf16le'), null, 'CurrentUser')
  writeFileSync(path.join(dirSecrets, 'c6-fatura-master.dpapi'), Buffer.from(protegido).toString('hex'), 'utf-8')
  const bytes = new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })), { password: senha }))
  await criarProcessadorComPersistencia(opened.db)(bytes)
  return identificarDocumentoFisico(bytes).id
}

describe('validação de entrada — declarar/revogar', () => {
  it('recusa payload malformado', () => {
    expect(() => validarDeclararFaturaC6Input(null)).toThrow(PayloadFaturaC6InvalidoError)
    expect(() => validarDeclararFaturaC6Input({ documentos: [], ano: 2026, mes: 3, chaveSolicitacao: 'x' })).toThrow(PayloadFaturaC6InvalidoError)
    expect(() => validarDeclararFaturaC6Input({ documentos: ['a'], ano: '2026', mes: 3, chaveSolicitacao: 'x' })).toThrow(PayloadFaturaC6InvalidoError)
    expect(() => validarDeclararFaturaC6Input({ documentos: ['a'], ano: 2026, mes: '3', chaveSolicitacao: 'x' })).toThrow(PayloadFaturaC6InvalidoError)
    expect(() => validarDeclararFaturaC6Input({ documentos: ['a'], documentoEscolhidoId: 5, ano: 2026, mes: 3, chaveSolicitacao: 'x' })).toThrow(PayloadFaturaC6InvalidoError)
    expect(() => validarDeclararFaturaC6Input({ documentos: ['a', 'b'], ano: 2026, mes: 3, chaveSolicitacao: 'x' })).toThrow(PayloadFaturaC6InvalidoError) // documentoEscolhidoId ausente
    // Correção pós-auditoria: `chaveSolicitacao` é obrigatória nesta fronteira (identifica a ação humana, nunca o conteúdo).
    expect(() => validarDeclararFaturaC6Input({ documentos: ['a', 'b'], documentoEscolhidoId: 'a', ano: 2026, mes: 3 })).toThrow(PayloadFaturaC6InvalidoError)
    expect(() => validarDeclararFaturaC6Input({ documentos: ['a', 'b'], documentoEscolhidoId: 'a', ano: 2026, mes: 3, chaveSolicitacao: '' })).toThrow(PayloadFaturaC6InvalidoError)
    expect(validarDeclararFaturaC6Input({ documentos: ['a', 'b'], documentoEscolhidoId: 'a', ano: 2026, mes: 3, chaveSolicitacao: 'x' })).toEqual({
      documentos: ['a', 'b'],
      documentoEscolhidoId: 'a',
      ano: 2026,
      mes: 3,
      chaveSolicitacao: 'x'
    })

    expect(() => validarRevogarFaturaC6Input(null)).toThrow(PayloadFaturaC6InvalidoError)
    expect(() => validarRevogarFaturaC6Input({ decisaoId: 'x' })).toThrow(PayloadFaturaC6InvalidoError)
    expect(validarRevogarFaturaC6Input({ decisaoId: 5 })).toEqual({ decisaoId: 5 })
  })
})

describe('ciclo completo via IPC: pendência → declarar → revogar → pendente de novo', () => {
  it('lista pendência, declara com sucesso, some da lista de pendentes e aparece em decisões ativas; revogar devolve à lista de pendentes', async () => {
    const doc = await importarFaturaC6()

    const antes = await obterPendenciasFaturaC6(opened.db)
    expect(antes).toMatchObject({ estado: 'ok' })
    if (antes.estado !== 'ok') throw new Error('inesperado')
    expect(antes.pendentes.map((p) => p.documentoFisicoId)).toEqual([doc])
    expect(antes.decisoesAtivas).toEqual([])

    const declarado = await declararFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3, chaveSolicitacao: 'teste-ciclo-completo' })
    expect(declarado).toMatchObject({ resultado: 'aplicado' })
    if (declarado.resultado !== 'aplicado' && declarado.resultado !== 'reaproveitado') throw new Error('inesperado')

    const depois = await obterPendenciasFaturaC6(opened.db)
    if (depois.estado !== 'ok') throw new Error('inesperado')
    expect(depois.pendentes).toEqual([])
    expect(depois.decisoesAtivas).toEqual([{ id: declarado.decisaoId, ano: 2026, mes: 3, documentos: [doc], documentoEscolhidoId: doc, estado: 'ativa' }])

    const revogado = await revogarFaturaC6(opened.db, { decisaoId: declarado.decisaoId })
    expect(revogado).toMatchObject({ resultado: 'aplicado' })

    const final = await obterPendenciasFaturaC6(opened.db)
    if (final.estado !== 'ok') throw new Error('inesperado')
    expect(final.pendentes.map((p) => p.documentoFisicoId)).toEqual([doc])
    expect(final.decisoesAtivas).toEqual([])
  })

  it('recusa declarar com documento inexistente; nunca vaza erro técnico', async () => {
    const inexistente = '0'.repeat(64)
    const r = await declararFaturaC6(opened.db, { documentos: [inexistente], documentoEscolhidoId: inexistente, ano: 2026, mes: 3, chaveSolicitacao: 'teste-documento-inexistente' })
    expect(r).toMatchObject({ resultado: 'recusado', motivo: 'documento-nao-encontrado' })
    if (r.resultado !== 'recusado') throw new Error('inesperado')
    expect(r.mensagem).not.toMatch(/error|stack|Error:/i)
  })

  it('recusa revogar decisão inexistente sem vazar erro técnico', async () => {
    const r = await revogarFaturaC6(opened.db, { decisaoId: 999999 })
    expect(r).toMatchObject({ resultado: 'recusado', motivo: 'decisao-inexistente' })
  })
})

describe('F10 (auditoria forense Pacote 3): a pendência mostra COMPRAS e pagamentos/créditos — nunca o líquido do arquivo rotulado "total"', () => {
  it('arquivo com compras e um pagamento da fatura anterior: compras = soma positiva; créditos = módulo da negativa; líquido preservado com o sinal (nunca abs)', async () => {
    process.env['LOCALAPPDATA'] = path.join(tempDir, 'AppData')
    const dirSecrets = path.join(tempDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
    mkdirSync(dirSecrets, { recursive: true })
    const senha = 'senha-teste-ipc-fatura-c6-f10'
    writeFileSync(path.join(dirSecrets, 'c6-fatura-master.dpapi'), Buffer.from(Dpapi.protectData(Buffer.from(senha, 'utf16le'), null, 'CurrentUser')).toString('hex'), 'utf-8')
    // compras 100,00 + 50,00 e um pagamento de −400,00: o LÍQUIDO é −250,00 (o app antigo exibia "total R$ 250,00", sem sinal e sem ser total de nada)
    const linhas = [
      { ...LINHA_UNICA, descricao: 'LOJA A', valorReais: 100 },
      { ...LINHA_UNICA, descricao: 'LOJA B', valorReais: 50 },
      { ...LINHA_UNICA, descricao: 'Pag Fatura Boleto', valorReais: -400 }
    ]
    const bytes = new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ linhas })), { password: senha }))
    await criarProcessadorComPersistencia(opened.db)(bytes)
    const r = await obterPendenciasFaturaC6(opened.db)
    expect(r.estado).toBe('ok')
    if (r.estado !== 'ok') return
    expect(r.pendentes).toHaveLength(1)
    expect(r.pendentes[0]).toMatchObject({ itens: 3, compras: '150.00', creditos: '400.00', total: '-250.00' })
  })
})
