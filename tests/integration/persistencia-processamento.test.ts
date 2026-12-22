import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import {
  criarProcessadorComPersistencia,
  processarArquivoComEvidencia
} from '../../app/application/processar-documento.js'
import {
  buscarProcessamentosDoDocumento,
  persistirCapacidade,
  type RegistroParaPersistir
} from '../../app/persistence/repositorio-processamento.js'
import { VERSOES_PROCESSAMENTO } from '../../app/persistence/versoes-processamento.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import {
  construirBancoASintetico,
  LINHA_MOVIMENTO_1,
  LINHA_MOVIMENTO_2,
  LINHA_SALDO_ANTERIOR
} from '../unit/ingestion/banco-a/fixtures.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'
import { construirC6Sintetico, LINHA_ENTRADA, LINHA_SAIDA } from '../unit/ingestion/c6/fixtures.js'

/**
 * Fundação persistente F2-A
 * banco disposable real, nunca o banco de produção. Cada teste abre seu
 * próprio arquivo SQLite temporário fora de documentos reais de referência (fora do repositório).
 */
let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-persistencia-'))
  opened = openDatabase(path.join(tempDir, 'aureon-teste.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

let localAppDataAnterior: string | undefined
let localAppDataTemp: string | undefined

afterEach(() => {
  if (localAppDataAnterior === undefined) delete process.env['LOCALAPPDATA']
  else process.env['LOCALAPPDATA'] = localAppDataAnterior
  localAppDataAnterior = undefined
  if (localAppDataTemp) {
    rmSync(localAppDataTemp, { recursive: true, force: true })
    localAppDataTemp = undefined
  }
})

function selarCredencialExtratoSintetica(senhaTeste: string): void {
  localAppDataAnterior = process.env['LOCALAPPDATA']
  localAppDataTemp = mkdtempSync(path.join(tmpdir(), 'aureon-localappdata-persist-'))
  process.env['LOCALAPPDATA'] = localAppDataTemp
  const dir = path.join(localAppDataTemp, 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dir, { recursive: true })
  const protegido = Dpapi.protectData(Buffer.from(senhaTeste, 'utf16le'), null, 'CurrentUser')
  writeFileSync(path.join(dir, 'c6-extrato-conta.dpapi'), Buffer.from(protegido).toString('hex'), 'utf-8')
}

/** Remove a credencial sem restaurar LOCALAPPDATA — simula "credencial ficou indisponível" entre duas apresentações. */
function removerCredencialAtual(): void {
  if (localAppDataTemp) rmSync(localAppDataTemp, { recursive: true, force: true })
}

describe('persistência do pipeline documental — preflight, reuso e continuidade', () => {
  it('primeira importação persiste; segunda importação idêntica reaproveita sem duplicar linhas', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2])
    const processar = criarProcessadorComPersistencia(opened.db)

    const r1 = await processar(bytes)
    expect(r1.reconhecido).toBe(true)
    if (!r1.reconhecido || r1.modelo !== 'capacidade-unica') return expect.fail('esperava capacidade-unica')
    expect(r1.reaproveitado).toBe(false)
    expect(r1.movimentacoesPreparadas).toBe(2)

    const documentoFisicoId = identificarDocumentoFisico(bytes).id
    const linhasApos1 = await buscarProcessamentosDoDocumento(opened.db, documentoFisicoId)
    expect(linhasApos1).toHaveLength(1)

    const r2 = await processar(bytes)
    expect(r2.reconhecido).toBe(true)
    if (!r2.reconhecido || r2.modelo !== 'capacidade-unica') return expect.fail('esperava capacidade-unica')
    expect(r2.reaproveitado).toBe(true)
    expect(r2.movimentacoesPreparadas).toBe(2)

    const linhasApos2 = await buscarProcessamentosDoDocumento(opened.db, documentoFisicoId)
    expect(linhasApos2).toHaveLength(1)
    expect(linhasApos2[0]!.id).toBe(linhasApos1[0]!.id)

    const contagemRegistros = opened.sqlite
      .prepare('SELECT COUNT(*) as n FROM registro_extraido WHERE processamento_id = ?')
      .get(linhasApos1[0]!.id) as { n: number }
    expect(contagemRegistros.n).toBe(2)
  })

  it('documento protegido totalmente reaproveitável NÃO chama decrypt/credencial de novo', async () => {
    const senhaTeste = 'senha-teste-persistencia-000'
    selarCredencialExtratoSintetica(senhaTeste)

    const bytesDesprotegidos = await construirC6Sintetico({ linhas: [LINHA_ENTRADA, LINHA_SAIDA] })
    const bytesProtegidos = new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesDesprotegidos), { password: senhaTeste }))

    const processar = criarProcessadorComPersistencia(opened.db)

    const r1 = await processar(bytesProtegidos)
    expect(r1.reconhecido).toBe(true)
    if (!r1.reconhecido || r1.modelo !== 'capacidade-unica') return expect.fail('esperava capacidade-unica')
    expect(r1.reaproveitado).toBe(false)
    expect(r1.movimentacoesPreparadas).toBe(2)

    // Remove a credencial: se a segunda apresentação tentasse desbloquear de novo, falharia com
    // "credencial indisponível". Ela continuar dando sucesso prova que decrypt/parser não rodaram de novo.
    removerCredencialAtual()

    const r2 = await processar(bytesProtegidos)
    expect(r2.reconhecido).toBe(true)
    if (!r2.reconhecido || r2.modelo !== 'capacidade-unica') return expect.fail('esperava capacidade-unica')
    expect(r2.reaproveitado).toBe(true)
    expect(r2.movimentacoesPreparadas).toBe(2)
  })

  it('BTG: posição e receita têm continuidade persistente independente', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'A', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }],
      linhasTransito: [{ data: new Date(Date.UTC(2026, 2, 1)), descricao: 'DIVIDENDOS - A', valor: 1 }]
    })
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    // Simula "posição já concluída, receita nunca tentada" persistindo só a posição diretamente
    // (sem passar pelo orquestrador), depois roda o orquestrador uma vez.
    const { capacidades } = await processarArquivoComEvidencia(bytes)
    const posicaoEvidencia = capacidades.find((c) => c.capacidade === 'posicao')!
    const persistidoPosicao = await persistirCapacidade(opened.db, documentoFisicoId, 'btg', 'posicao', posicaoEvidencia.registros)
    expect(persistidoPosicao.reaproveitado).toBe(false)

    const processar = criarProcessadorComPersistencia(opened.db)
    const resultado = await processar(bytes)

    expect(resultado.reconhecido).toBe(true)
    if (!resultado.reconhecido || resultado.modelo !== 'multi-capacidade') return expect.fail('esperava multi-capacidade')

    const posicao = resultado.capacidades.find((c) => c.capacidade === 'posicao')!
    const receita = resultado.capacidades.find((c) => c.capacidade === 'receita')!

    // Posição reaproveitada, MESMO processamento — nunca sobrescrita/duplicada.
    expect(posicao.reaproveitado).toBe(true)
    expect(posicao.sucesso && posicao.quantidadePreparada).toBe(1)

    // Receita processada e persistida agora pela primeira vez.
    expect(receita.reaproveitado).toBe(false)
    expect(receita.sucesso && receita.quantidadePreparada).toBe(1)

    const linhasFinal = await buscarProcessamentosDoDocumento(opened.db, documentoFisicoId)
    expect(linhasFinal).toHaveLength(2)
    const linhaPosicaoFinal = linhasFinal.find((l) => l.capacidade === 'posicao')!
    expect(linhaPosicaoFinal.id).toBe(persistidoPosicao.processamentoId) // nunca recriada
  })

  it('versão de processamento nova reprocessa sem apagar a linha antiga (versão anterior permanece no banco)', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
    const processar = criarProcessadorComPersistencia(opened.db)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    const r1 = await processar(bytes)
    expect(r1.reconhecido).toBe(true)

    const versoesMutavel = VERSOES_PROCESSAMENTO as Record<string, number>
    const versaoOriginal = versoesMutavel['banco-a:unica']!
    versoesMutavel['banco-a:unica'] = versaoOriginal + 1
    try {
      const r2 = await processar(bytes)
      expect(r2.reconhecido).toBe(true)
      if (!r2.reconhecido || r2.modelo !== 'capacidade-unica') return expect.fail('esperava capacidade-unica')
      // O documento FOI reprocessado (nova linha de processamento abaixo, versão antiga preservada). Como a nova leitura não trouxe NENHUM fato além dos que a versão
      // anterior do MESMO documento já gravou, todos casam por conteúdo (evidência, sem duplicar item/entidade) e o resultado é declarado "já na base".
      expect(r2.reaproveitado).toBe(true)

      const linhas = await buscarProcessamentosDoDocumento(opened.db, documentoFisicoId)
      expect(linhas).toHaveLength(2) // versão antiga preservada + versão nova, nenhuma apagada
      const versoesPersistidas = linhas.map((l) => l.processamentoVersao).sort()
      expect(versoesPersistidas).toEqual([versaoOriginal, versaoOriginal + 1])
    } finally {
      versoesMutavel['banco-a:unica'] = versaoOriginal
    }
  })

  it('guardrail de formato conflitante: nunca escolhe silenciosamente, ignora o cache e reprocessa', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2])
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    // Corrupção simulada: dois formatos distintos persistidos para o mesmo DocumentoFisico
    // (nunca deveria acontecer organicamente — só via bug ou corrupção manual, exatamente o que este teste prova ser seguro).
    await persistirCapacidade(opened.db, documentoFisicoId, 'banco-a', 'unica', [])
    await persistirCapacidade(opened.db, documentoFisicoId, 'c6-extrato', 'unica', [])

    const processar = criarProcessadorComPersistencia(opened.db)
    const resultado = await processar(bytes)

    expect(resultado.reconhecido).toBe(true)
    if (!resultado.reconhecido || resultado.modelo !== 'capacidade-unica') return expect.fail('esperava capacidade-unica')
    expect(resultado.formato).toBe('Extrato de conta corrente') // reclassificado do zero pelos bytes reais, não pelo cache conflitante
    expect(resultado.reaproveitado).toBe(false)
    expect(resultado.movimentacoesPreparadas).toBe(2)
  })

  it('double-submit: duas chamadas concorrentes com os mesmos bytes nunca duplicam linhas nem lançam erro', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
    const processar = criarProcessadorComPersistencia(opened.db)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    const [r1, r2] = await Promise.all([processar(bytes), processar(bytes)])

    expect(r1.reconhecido).toBe(true)
    expect(r2.reconhecido).toBe(true)

    const linhas = await buscarProcessamentosDoDocumento(opened.db, documentoFisicoId)
    expect(linhas).toHaveLength(1)
  })

  it('corrida de persistência (nível banco): segunda tentativa da mesma chave nunca lança — reconstrói do banco', async () => {
    const registros: RegistroParaPersistir[] = [
      {
        tipo: 'banco-a-conta-corrente',
        provenancia: { aba: 'Movimentações', linha: 2 },
        payload: {
          dataLancamento: '2026-03-05',
          descricaoLancamento: 'Compra',
          detalheLancamento: null,
          identificadorDocumentoBanco: null,
          valorNormalizado: -10,
          direcaoDeclarada: 'Saida'
        },
        proposta: {
          tipo: 'lancamento-banco-a',
          payload: {
            data: '2026-03-05',
            descricaoLancamento: 'Compra',
            detalheLancamento: null,
            identificadorDocumentoBanco: null,
            valor: -10,
            direcaoDeclarada: 'Saida'
          }
        }
      }
    ]

    const primeira = await persistirCapacidade(opened.db, 'doc-corrida-teste', 'banco-a', 'unica', registros)
    expect(primeira.reaproveitado).toBe(false)

    const segunda = await persistirCapacidade(opened.db, 'doc-corrida-teste', 'banco-a', 'unica', registros)
    expect(segunda.reaproveitado).toBe(true)
    expect(segunda.processamentoId).toBe(primeira.processamentoId)

    const linhas = await buscarProcessamentosDoDocumento(opened.db, 'doc-corrida-teste')
    expect(linhas).toHaveLength(1)
  })

  it('atomicidade: falha no meio da inserção de evidências não deixa processamento nem evidência parcial persistidos', async () => {
    const payloadCircular: Record<string, unknown> = {}
    payloadCircular['auto'] = payloadCircular // força TypeError em JSON.stringify

    const registrosComFalha: RegistroParaPersistir[] = [
      {
        tipo: 'banco-a-conta-corrente',
        provenancia: { aba: 'Movimentações', linha: 1 },
        payload: {
          dataLancamento: '2026-03-05',
          descricaoLancamento: 'Compra 1',
          detalheLancamento: null,
          identificadorDocumentoBanco: null,
          valorNormalizado: -10,
          direcaoDeclarada: 'Saida'
        },
        proposta: null
      },
      {
        tipo: 'banco-a-conta-corrente',
        provenancia: { aba: 'Movimentações', linha: 2 },
        payload: payloadCircular,
        proposta: null
      }
    ]

    await expect(
      persistirCapacidade(opened.db, 'doc-rollback-teste', 'banco-a', 'unica', registrosComFalha)
    ).rejects.toThrow()

    const linhas = await buscarProcessamentosDoDocumento(opened.db, 'doc-rollback-teste')
    expect(linhas).toHaveLength(0) // nem o primeiro registro (que seria válido isoladamente) sobrou

    const contagemDocumentoFisico = opened.sqlite
      .prepare('SELECT COUNT(*) as n FROM documento_fisico WHERE id = ?')
      .get('doc-rollback-teste') as { n: number }
    expect(contagemDocumentoFisico.n).toBe(0) // o upsert do DocumentoFisico também reverteu
  })
})
