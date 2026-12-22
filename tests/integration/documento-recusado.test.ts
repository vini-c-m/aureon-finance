import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import {
  contarDocumentosRecusadosAbertos,
  dispensarDocumentoRecusado,
  fatosDaRecusaPorSenha,
  fraseDaRecusaPorSenha,
  listarDocumentosRecusados,
  MENSAGEM_BACKUP_EM_ANDAMENTO,
  motivoDaRecusa,
  registrarDesfechoImportacao
} from '../../app/application/documento-recusado.js'
import {
  MENSAGEM_CREDENCIAL_INDISPONIVEL,
  MENSAGEM_DESBLOQUEIO_FALHOU,
  MENSAGEM_ERRO_PROCESSAMENTO,
  MENSAGEM_EXTRATO_NAO_CONFERE_COM_SALDOS,
  MENSAGEM_NAO_SUPORTADO,
  MENSAGEM_PLANILHA_REFERENCIA_HISTORICA
} from '../../app/application/processar-documento.js'
import { MENSAGEM_OCR_CONFIRMACAO } from '../../app/application/aviso-pdf-escaneado.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import type { ProcessarArquivoResult } from '../../app/application/ipc-contract.js'

/**
 * A recusa de um documento é persistida até ser resolvida. Banco DESCARTÁVEL; "documentos" são bytes sintéticos (só o hash importa).
 * Reproduz o defeito da auditoria do notebook de teste: antes desta correção nada era gravado para uma recusa, então nenhuma tela fora de "Adicionar documentos" a via.
 */
let pasta: string
let db: OpenedDatabase
beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-recusa-'))
  db = openDatabase(path.join(pasta, 'descartavel.db'))
})
afterEach(async () => {
  await closeDatabase(db)
  if (db.sqlite.open) db.sqlite.close()
  // Windows: o antivírus/indexador às vezes segura o banco recém-criado por alguns instantes; a pasta é temporária
  try { if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 }) } catch { /* temporário do sistema */ }
})

const idDe = (conteudo: string) => createHash('sha256').update(conteudo).digest('hex')
const recusa = (mensagem: string, extra: Partial<Extract<ProcessarArquivoResult, { reconhecido: false }>> = {}): ProcessarArquivoResult => ({ reconhecido: false, mensagem, ...extra })
const reconhecido: ProcessarArquivoResult = { reconhecido: true, modelo: 'capacidade-unica', origem: 'cartao', formato: 'Fatura de cartão C6', movimentacoesPreparadas: 1, reaproveitado: false }
const linhas = () => db.sqlite.prepare('SELECT documento_fisico_id, nome_arquivo, motivo, tentativas, resolucao, resolvido_em FROM documento_recusado ORDER BY id').all() as Array<{ documento_fisico_id: string; nome_arquivo: string | null; motivo: string; tentativas: number; resolucao: string | null; resolvido_em: string | null }>

describe('Motivo da recusa (só no backend, pelas constantes do próprio pipeline)', () => {
  it('diferencia senha, formato inválido e documento não reconhecido', () => {
    expect(motivoDaRecusa(recusa(MENSAGEM_CREDENCIAL_INDISPONIVEL))).toBe('senha')
    expect(motivoDaRecusa(recusa(MENSAGEM_DESBLOQUEIO_FALHOU))).toBe('senha')
    expect(motivoDaRecusa(recusa(MENSAGEM_NAO_SUPORTADO))).toBe('nao_reconhecido')
    expect(motivoDaRecusa(recusa(MENSAGEM_ERRO_PROCESSAMENTO))).toBe('formato_invalido')
    expect(motivoDaRecusa(recusa(MENSAGEM_EXTRATO_NAO_CONFERE_COM_SALDOS))).toBe('formato_invalido')
    expect(motivoDaRecusa(recusa('Não foi possível processar este documento.'))).toBe('formato_invalido') // falha inesperada nunca some
  })
  it('não trata como recusa: reconhecido, aviso de leitura por imagem, planilha histórica e backup em andamento', () => {
    expect(motivoDaRecusa(reconhecido)).toBeNull()
    expect(motivoDaRecusa(recusa(MENSAGEM_OCR_CONFIRMACAO, { exigeConfirmacaoOcr: { paginas: 2 } }))).toBeNull()
    expect(motivoDaRecusa(recusa(MENSAGEM_PLANILHA_REFERENCIA_HISTORICA, { planilhaReferenciaHistorica: true }))).toBeNull()
    expect(motivoDaRecusa(recusa(MENSAGEM_BACKUP_EM_ANDAMENTO))).toBeNull()
  })
})

describe('Fatos da recusa por senha na coluna existente, compatíveis com registros antigos', () => {
  const protecoes = [['itauFatura'], ['c6Extrato', 'c6Fatura']].flatMap((slots) =>
    (['nenhuma', 'nao-abriu', 'ilegivel'] as const).flatMap((guardada) => [false, true].map((digitada) => ({ slots: slots as Array<'itauFatura' | 'c6Extrato' | 'c6Fatura'>, guardada, digitada })))
  )
  it('as 12 combinações vão e voltam; nenhuma frase se repete', () => {
    const frases = protecoes.map((p) => fraseDaRecusaPorSenha(p)!)
    expect(new Set(frases).size).toBe(12)
    protecoes.forEach((p, i) => expect(fatosDaRecusaPorSenha(frases[i]!)).toEqual(p))
  })
  it('mensagem antiga, trecho parecido ou texto qualquer não vira fato', () => {
    const exata = fraseDaRecusaPorSenha(protecoes[0])!
    for (const m of [MENSAGEM_CREDENCIAL_INDISPONIVEL, MENSAGEM_DESBLOQUEIO_FALHOU, exata + ' ', exata.slice(0, -1), exata.toUpperCase(), '']) expect(fatosDaRecusaPorSenha(m)).toBeUndefined()
    expect(fraseDaRecusaPorSenha(undefined)).toBeNull()
    expect(fraseDaRecusaPorSenha({ slots: ['c6Extrato'], guardada: 'nenhuma', digitada: false })).toBeNull()
  })
  it('grava os fatos, data a tentativa pelo INÍCIO e atualiza um registro antigo na mesma linha', async () => {
    const id = idDe('fatura-itau-sintetica-protegida')
    await registrarDesfechoImportacao(db.db, { documentoFisicoId: id, nomeArquivo: 'f.pdf', resultado: recusa(MENSAGEM_CREDENCIAL_INDISPONIVEL), agora: new Date('2026-11-01T10:00:00.000Z') })
    expect((await listarDocumentosRecusados(db.db))[0]).not.toHaveProperty('senha') // registro no formato antigo: sem fatos
    const protecao = { slots: ['itauFatura' as const], guardada: 'nao-abriu' as const, digitada: false }
    await registrarDesfechoImportacao(db.db, { documentoFisicoId: id, nomeArquivo: 'f.pdf', resultado: recusa(MENSAGEM_DESBLOQUEIO_FALHOU, { protecao }), agora: new Date('2026-11-02T10:00:00.000Z') })
    const [aberta, ...resto] = await listarDocumentosRecusados(db.db)
    expect(resto).toHaveLength(0)
    expect(aberta).toMatchObject({ tentativas: 2, ultimaTentativaEm: '2026-11-02T10:00:00.000Z', primeiraTentativaEm: '2026-11-01T10:00:00.000Z', senha: protecao })
    // a recusa por outro motivo não carrega fatos de senha
    await registrarDesfechoImportacao(db.db, { documentoFisicoId: id, nomeArquivo: 'f.pdf', resultado: recusa(MENSAGEM_NAO_SUPORTADO) })
    expect((await listarDocumentosRecusados(db.db))[0]).not.toHaveProperty('senha')
    expect(linhas()).toHaveLength(1)
  })
})

describe('Recusa persistida até a resolução; histórico preservado', () => {
  it('recusa grava uma linha aberta; nova recusa do mesmo conteúdo soma tentativa; importar o mesmo conteúdo resolve sem apagar', async () => {
    const fatura = idDe('fatura-c6-sintetica-protegida')
    expect(await registrarDesfechoImportacao(db.db, { documentoFisicoId: fatura, nomeArquivo: 'fatura-c6.xlsx', resultado: recusa(MENSAGEM_CREDENCIAL_INDISPONIVEL) })).toBe('senha')
    expect(await contarDocumentosRecusadosAbertos(db.db)).toBe(1)
    expect(await registrarDesfechoImportacao(db.db, { documentoFisicoId: fatura, nomeArquivo: 'fatura-c6.xlsx', resultado: recusa(MENSAGEM_DESBLOQUEIO_FALHOU) })).toBe('senha')
    const abertas = await listarDocumentosRecusados(db.db)
    expect(abertas).toHaveLength(1)
    expect(abertas[0]).toMatchObject({ nomeArquivo: 'fatura-c6.xlsx', motivo: 'senha', mensagem: MENSAGEM_DESBLOQUEIO_FALHOU, tentativas: 2 })
    expect(JSON.stringify(abertas)).not.toContain(fatura) // o hash nunca sai para a tela

    expect(await registrarDesfechoImportacao(db.db, { documentoFisicoId: fatura, nomeArquivo: 'fatura-c6.xlsx', resultado: reconhecido })).toBeNull()
    expect(await contarDocumentosRecusadosAbertos(db.db)).toBe(0)
    expect(linhas()).toEqual([expect.objectContaining({ documento_fisico_id: fatura, motivo: 'senha', tentativas: 2, resolucao: 'importado' })])
    expect(linhas()[0]!.resolvido_em).not.toBeNull()
  })

  it('identidade é o CONTEÚDO, nunca o nome: outro arquivo com o mesmo nome não resolve a recusa', async () => {
    const a = idDe('conteudo-a')
    const b = idDe('conteudo-b')
    await registrarDesfechoImportacao(db.db, { documentoFisicoId: a, nomeArquivo: 'extrato.pdf', resultado: recusa(MENSAGEM_NAO_SUPORTADO) })
    await registrarDesfechoImportacao(db.db, { documentoFisicoId: b, nomeArquivo: 'extrato.pdf', resultado: reconhecido })
    expect(await listarDocumentosRecusados(db.db)).toEqual([expect.objectContaining({ nomeArquivo: 'extrato.pdf', motivo: 'nao_reconhecido', tentativas: 1 })])
  })

  it('dispensar é decisão humana: some dos avisos, fica no histórico; recusar de novo depois abre outra linha', async () => {
    const x = idDe('arquivo-qualquer')
    await registrarDesfechoImportacao(db.db, { documentoFisicoId: x, nomeArquivo: 'qualquer.txt', resultado: recusa(MENSAGEM_NAO_SUPORTADO) })
    const [aberta] = await listarDocumentosRecusados(db.db)
    expect(await dispensarDocumentoRecusado(db.db, aberta!.id)).toEqual({ dispensado: true })
    expect(await dispensarDocumentoRecusado(db.db, aberta!.id)).toEqual({ dispensado: false }) // idempotente
    expect(await dispensarDocumentoRecusado(db.db, 999_999)).toEqual({ dispensado: false })
    expect(await contarDocumentosRecusadosAbertos(db.db)).toBe(0)
    await registrarDesfechoImportacao(db.db, { documentoFisicoId: x, nomeArquivo: 'qualquer.txt', resultado: recusa(MENSAGEM_NAO_SUPORTADO) })
    expect(linhas().map((l) => l.resolucao)).toEqual(['dispensado', null])
  })

  it('desfechos que não são recusa não gravam nada; id inválido nunca vira linha; nome é limpo e limitado', async () => {
    const y = idDe('y')
    await registrarDesfechoImportacao(db.db, { documentoFisicoId: y, resultado: recusa(MENSAGEM_OCR_CONFIRMACAO, { exigeConfirmacaoOcr: { paginas: 1 } }) })
    await registrarDesfechoImportacao(db.db, { documentoFisicoId: y, resultado: recusa(MENSAGEM_BACKUP_EM_ANDAMENTO) })
    await registrarDesfechoImportacao(db.db, { documentoFisicoId: 'nao-e-hash', resultado: recusa(MENSAGEM_NAO_SUPORTADO) })
    expect(linhas()).toEqual([])
    await registrarDesfechoImportacao(db.db, { documentoFisicoId: y, nomeArquivo: `  ${'n'.repeat(400)}\u0007.pdf `, resultado: recusa(MENSAGEM_ERRO_PROCESSAMENTO) })
    expect(linhas()[0]!.nome_arquivo!.length).toBe(255)
    expect(linhas()[0]!.nome_arquivo).not.toMatch(/[\u0000-\u001f]/)
  })

  it('o resumo mensal declara as recusas abertas (o mês nunca é "completo" com recusa); resolvida, volta a zero', async () => {
    const periodo = { ano: 2026, mes: 3 }
    expect((await obterFinanceiroMensal(db.db, periodo)).documentosRecusados).toBe(0)
    const z = idDe('z')
    await registrarDesfechoImportacao(db.db, { documentoFisicoId: z, nomeArquivo: 'z.xlsx', resultado: recusa(MENSAGEM_CREDENCIAL_INDISPONIVEL) })
    expect((await obterFinanceiroMensal(db.db, periodo)).documentosRecusados).toBe(1)
    await registrarDesfechoImportacao(db.db, { documentoFisicoId: z, nomeArquivo: 'z.xlsx', resultado: reconhecido })
    expect((await obterFinanceiroMensal(db.db, periodo)).documentosRecusados).toBe(0)
  })

  it('a linha aberta é única por conteúdo (índice parcial); a migration 66 é aditiva', () => {
    const tabela = db.sqlite.prepare("SELECT sql FROM sqlite_master WHERE name = 'ux_documento_recusado_aberto'").get() as { sql: string } | undefined
    expect(tabela?.sql).toMatch(/WHERE resolvido_em IS NULL/)
    expect(db.migrationVersion).toBe(73)
  })
})
