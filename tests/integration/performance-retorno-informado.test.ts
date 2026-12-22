import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { obterRetornoInformado } from '../../app/application/retorno-informado.js'
import {
  CONTA_SINTETICA_A,
  CONTA_SINTETICA_B,
  construirBtgSintetico,
  type LinhaFundoSintetica,
  type RetornoFundoSintetico
} from '../unit/ingestion/btg/fixtures.js'

/**
 * Performance › Informado: pipeline → persistência (`retorno-fundos`) → leitura.
 * 100% sintético. Cobre reapresentação idempotente, emissões idênticas (não
 * divergem), emissões divergentes (sem vencedor automático) e ausência ≠ zero.
 */
const CHAVE = new Uint8Array(32).fill(5)

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-performance-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function posicao(nome: string, saldoLiquido: number): LinhaFundoSintetica {
  return {
    nomeAtivo: `${nome} - Classe CNPJ: 11.111.111/0001-11`,
    dataReferencia: new Date(Date.UTC(2026, 2, 31)),
    saldoLiquidoAnterior: 1000,
    quantidadeCotas: 100,
    cotacaoAtual: 10,
    saldoBruto: saldoLiquido + 5,
    provisaoIr: 5,
    provisaoIof: '-',
    saldoLiquido,
    variacaoNominal: 10
  }
}

const RETORNO: RetornoFundoSintetico = {
  fundo: 'FUNDO ALFA',
  benchmark: 'CDI',
  mes: [1.1, 1.0],
  ano: [4.5, 4.0],
  dozeMeses: [15, 14],
  movimentacoes: { aplicacoes: '-', resgates: 200 }
}

async function documento(opcoes: { emitidoEm: string; saldo: number; mesFundo?: number; conta?: typeof CONTA_SINTETICA_A; titular?: string }) {
  const conta = opcoes.conta ?? CONTA_SINTETICA_A
  return construirBtgSintetico({
    incluirFundos: true,
    linhasFundos: [posicao('FUNDO ALFA', opcoes.saldo)],
    retornosFundos: [{ ...RETORNO, mes: [opcoes.mesFundo ?? 1.1, 1.0] }],
    capa: { ...conta, titular: opcoes.titular ?? 'TITULAR SINTETICO UM', periodoInicio: '01/03/26', periodoFim: '31/03/26', emitidoEm: opcoes.emitidoEm }
  })
}

describe('Performance › Informado — integração', () => {
  it('sem documento → estado ausente (nunca lista vazia/zero)', async () => {
    expect(await obterRetornoInformado(opened.db)).toEqual({ estado: 'ausente' })
  })

  it('persiste só registro extraído e lê o retorno publicado, sem item_proposto', async () => {
    const processar = criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })
    const r = await processar(await documento({ emitidoEm: '02/04/26 08:30', saldo: 1010 }))
    expect(r.reconhecido).toBe(true)
    if (!r.reconhecido || r.modelo !== 'multi-capacidade') return expect.fail('esperava multi-capacidade')
    const cap = r.capacidades.find((c) => c.capacidade === 'retorno-fundos')!
    expect(cap.sucesso).toBe(true)

    const itens = await opened.db
      .selectFrom('item_proposto as ip')
      .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
      .select('ip.tipo')
      .where('re.tipo', 'in', ['btg-retorno-fundo', 'btg-fundos-documento'])
      .execute()
    expect(itens).toEqual([])

    const leitura = await obterRetornoInformado(opened.db)
    expect(leitura.estado).toBe('disponivel')
    if (leitura.estado !== 'disponivel') return
    expect(leitura.grupos).toHaveLength(1)
    const g = leitura.grupos[0]!
    expect(g).toMatchObject({ competencia: '2026-03', contaMascarada: '•••223' })
    expect(JSON.stringify(g)).not.toContain(CONTA_SINTETICA_A.conta)
    // Nada interno nem pessoal chega ao renderer: sem HMAC da conta, sem id de documento, sem nome da Capa.: o campo \"titular\" existe (vem do VÍNCULO de titularidade, nunca da Capa) e aqui
    // sem vínculo, é nulo — o nome observado na Capa nunca atravessa.
    expect(JSON.stringify(leitura)).not.toMatch(/contaId|documentoFisicoId|TITULAR SINTETICO/i)
    expect(g.titular ?? null).toBeNull()
    expect(g.titularOrigem ?? null).toBeNull()
    expect(g.origemId).toBe('origem-1')
    expect(g.fundos[0]).toMatchObject({ divergente: false, benchmark: 'CDI' })
    expect(g.fundos[0]?.valores?.mes).toEqual({ fundo: 1.1, benchmark: 1 })
    expect(g.fundos[0]?.valores?.aplicacoesLiquidas).toBeNull()
    expect(g.fundos[0]?.valores?.resgatesLiquidos).toBe('200.00')
  })

  it('reapresentar o MESMO documento não duplica', async () => {
    const processar = criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })
    const bytes = await documento({ emitidoEm: '02/04/26 08:30', saldo: 1010 })
    await processar(bytes)
    await processar(bytes)
    const leitura = await obterRetornoInformado(opened.db)
    if (leitura.estado !== 'disponivel') return expect.fail('esperava disponível')
    expect(leitura.grupos).toHaveLength(1)
    expect(leitura.grupos[0]?.emissoes).toHaveLength(1)
    expect(leitura.grupos[0]?.fundos).toHaveLength(1)
  })

  it('duas emissões IDÊNTICAS nos valores do mesmo (conta, período) não divergem', async () => {
    const processar = criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })
    await processar(await documento({ emitidoEm: '02/04/26 08:30', saldo: 1010 }))
    await processar(await documento({ emitidoEm: '05/04/26 09:00', saldo: 1010 }))
    const leitura = await obterRetornoInformado(opened.db)
    if (leitura.estado !== 'disponivel') return expect.fail('esperava disponível')
    expect(leitura.grupos).toHaveLength(1)
    expect(leitura.grupos[0]?.emissoes).toHaveLength(2)
    expect(leitura.grupos[0]?.fundos[0]?.divergente).toBe(false)
    expect(leitura.grupos[0]?.fundos[0]?.valores).not.toBeNull()
  })

  it('emissões DIVERGENTES: retorno definitivo null, sem vencedor automático, ambas visíveis', async () => {
    const processar = criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })
    await processar(await documento({ emitidoEm: '02/04/26 08:30', saldo: 1010, mesFundo: 1.1 }))
    await processar(await documento({ emitidoEm: '05/04/26 09:00', saldo: 1090, mesFundo: 1.4 }))
    const leitura = await obterRetornoInformado(opened.db)
    if (leitura.estado !== 'disponivel') return expect.fail('esperava disponível')
    const f = leitura.grupos[0]!.fundos[0]!
    expect(f.divergente).toBe(true)
    expect(f.valores).toBeNull()
    expect(f.porEmissao.map((v) => v?.mes.fundo)).toEqual([1.1, 1.4])
    expect(f.porEmissao.map((v) => v?.posicao?.saldoLiquido)).toEqual(['1010.00', '1090.00'])
  })

  it('contas diferentes no mesmo período são grupos distintos (nunca divergência entre si)', async () => {
    const processar = criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })
    await processar(await documento({ emitidoEm: '02/04/26 08:30', saldo: 1010 }))
    await processar(await documento({ emitidoEm: '02/04/26 08:31', saldo: 1090, mesFundo: 2, conta: CONTA_SINTETICA_B, titular: 'TITULAR SINTETICO DOIS' }))
    const leitura = await obterRetornoInformado(opened.db)
    if (leitura.estado !== 'disponivel') return expect.fail('esperava disponível')
    expect(leitura.grupos).toHaveLength(2)
    expect(leitura.grupos.every((g) => g.fundos.every((f) => !f.divergente))).toBe(true)
    expect(new Set(leitura.grupos.map((g) => g.origemId)).size).toBe(2)
  })
})
