import { describe, expect, it, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import {
  PayloadInvalidoError,
  processarArquivo,
  validarProcessarArquivoInput
} from '../../../app/application/processar-documento.js'
import {
  construirBancoASintetico,
  LINHA_MOVIMENTO_1,
  LINHA_MOVIMENTO_2,
  LINHA_SALDO_ANTERIOR
} from '../ingestion/banco-a/fixtures.js'
import { construirBtgSintetico, corromperCelula } from '../ingestion/btg/fixtures.js'
import { construirC6Sintetico, LINHA_ENTRADA, LINHA_SAIDA } from '../ingestion/c6/fixtures.js'
import { construirFaturaC6Sintetica, LINHA_UNICA, LINHA_PARCELADA } from '../ingestion/c6-fatura/fixtures.js'

/**
 * Nenhuma senha real é usada nos testes de C6 abaixo — só senhas de teste
 * sintéticas, seladas com DPAPI real num LOCALAPPDATA temporário isolado
 * (nunca o diretório real do usuário). Nunca imprime a senha.
 */
let localAppDataTemp: string | undefined
let localAppDataAnterior: string | undefined

afterEach(() => {
  if (localAppDataAnterior === undefined) delete process.env['LOCALAPPDATA']
  else process.env['LOCALAPPDATA'] = localAppDataAnterior
  localAppDataAnterior = undefined
  if (localAppDataTemp) {
    rmSync(localAppDataTemp, { recursive: true, force: true })
    localAppDataTemp = undefined
  }
})

function usarLocalAppDataTemporario(): string {
  localAppDataAnterior = process.env['LOCALAPPDATA']
  localAppDataTemp = mkdtempSync(path.join(tmpdir(), 'aureon-localappdata-teste-'))
  process.env['LOCALAPPDATA'] = localAppDataTemp
  return localAppDataTemp
}

function selarCredencialC6Sintetica(base: string, nomeArquivo: string, senhaTeste: string): void {
  const dir = path.join(base, 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dir, { recursive: true })
  const bytes = Buffer.from(senhaTeste, 'utf16le')
  const protegido = Dpapi.protectData(bytes, null, 'CurrentUser')
  const hex = Buffer.from(protegido).toString('hex')
  writeFileSync(path.join(dir, nomeArquivo), hex, 'utf-8')
}

function selarCredencialExtratoSintetica(base: string, senhaTeste: string): void {
  selarCredencialC6Sintetica(base, 'c6-extrato-conta.dpapi', senhaTeste)
}

function selarCredencialFaturaSintetica(base: string, senhaTeste: string): void {
  selarCredencialC6Sintetica(base, 'c6-fatura-master.dpapi', senhaTeste)
}

async function construirC6ProtegidoSintetico(senhaTeste: string): Promise<Uint8Array> {
  const bytesDesprotegidos = await construirC6Sintetico({ linhas: [LINHA_ENTRADA, LINHA_SAIDA] })
  const protegido = officeCrypto.encrypt(Buffer.from(bytesDesprotegidos), { password: senhaTeste })
  return new Uint8Array(protegido)
}

async function construirFaturaC6ProtegidaSintetica(senhaTeste: string): Promise<Uint8Array> {
  const bytesDesprotegidos = await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA, LINHA_PARCELADA] })
  const protegido = officeCrypto.encrypt(Buffer.from(bytesDesprotegidos), { password: senhaTeste })
  return new Uint8Array(protegido)
}

describe('validarProcessarArquivoInput — validação de fronteira IPC', () => {
  it('aceita payload bem formado', () => {
    const bytes = new Uint8Array([1, 2, 3])
    const resultado = validarProcessarArquivoInput({ nomeArquivo: 'arquivo.xlsx', bytes })
    expect(resultado).toEqual({ nomeArquivo: 'arquivo.xlsx', bytes })
  })

  it('rejeita payload sem nomeArquivo', () => {
    expect(() => validarProcessarArquivoInput({ bytes: new Uint8Array([1]) })).toThrow(PayloadInvalidoError)
  })

  it('rejeita payload sem bytes', () => {
    expect(() => validarProcessarArquivoInput({ nomeArquivo: 'a.xlsx' })).toThrow(PayloadInvalidoError)
  })

  it('rejeita bytes vazios', () => {
    expect(() =>
      validarProcessarArquivoInput({ nomeArquivo: 'a.xlsx', bytes: new Uint8Array([]) })
    ).toThrow(PayloadInvalidoError)
  })

  it('rejeita payload nulo/indefinido', () => {
    expect(() => validarProcessarArquivoInput(null)).toThrow(PayloadInvalidoError)
    expect(() => validarProcessarArquivoInput(undefined)).toThrow(PayloadInvalidoError)
  })
})

describe('processarArquivo — resultado sempre seguro para a UI', () => {
  it('reconhece o formato Banco A e devolve só contagem + rótulo humano', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2])
    const resultado = await processarArquivo(bytes)

    expect(resultado).toEqual({
      reconhecido: true,
      modelo: 'capacidade-unica',
      origem: 'conta',
      formato: 'Extrato de conta corrente',
      movimentacoesPreparadas: 2,
      reaproveitado: false,
      // O leitor conta o que viu (o marcador de saldo é ignorado de propósito); só contagens, nenhum dado do documento.
      contagemLinhas: { lidas: 3, aproveitadas: 2, ignoradas: 1, rejeitadas: 0 }
    })
  })

  it('arquivo não reconhecido devolve mensagem humana fixa, sem detalhe técnico', async () => {
    const bytesNaoSuportados = new TextEncoder().encode('não é uma planilha')
    const resultado = await processarArquivo(bytesNaoSuportados)

    expect(resultado).toEqual({
      reconhecido: false,
      mensagem: 'Este tipo de documento ainda não é suportado pelo Aureon.'
    })
  })

  it('linha estruturalmente inesperada dentro de um arquivo reconhecido não vaza detalhe técnico', async () => {
    const linhaComValorInvalido = ['02/03/2026', 'Compra Teste', 'Loja', '1', 'não-é-um-número', 'Saída'] as const
    const bytes = await construirBancoASintetico([linhaComValorInvalido])

    const resultado = await processarArquivo(bytes)

    expect(resultado).toEqual({
      reconhecido: false,
      mensagem: 'Não foi possível concluir o processamento deste documento.'
    })
    expect(JSON.stringify(resultado)).not.toMatch(/Error|stack|não-é-um-número/)
  })

  it('reconhece BTG e devolve as duas capacidades separadas, com contagem própria cada uma', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'A', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }],
      linhasTransito: [{ data: new Date(Date.UTC(2026, 2, 1)), descricao: 'DIVIDENDOS - A', valor: 1 }]
    })

    const resultado = await processarArquivo(bytes)

    expect(resultado.reconhecido).toBe(true)
    if (resultado.reconhecido && resultado.modelo === 'multi-capacidade') {
      expect(resultado.capacidades).toEqual(
        expect.arrayContaining([
          { capacidade: 'posicao', sucesso: true, quantidadePreparada: 1, reaproveitado: false },
          { capacidade: 'receita', sucesso: true, quantidadePreparada: 1, reaproveitado: false }
        ])
      )
    } else {
      expect.fail('esperava resultado multi-capacidade')
    }
  })

  it('BTG: falha isolada na capacidade posicao não invalida a receita extraída corretamente', async () => {
    const bytesBase = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'A', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }],
      linhasTransito: [{ data: new Date(Date.UTC(2026, 2, 1)), descricao: 'DIVIDENDOS - A', valor: 1 }]
    })
    const bytesCorrompidos = await corromperCelula(bytesBase, 'Renda Variavel', 7, 4, 'não-é-numero')

    const resultado = await processarArquivo(bytesCorrompidos)

    expect(resultado.reconhecido).toBe(true)
    if (resultado.reconhecido && resultado.modelo === 'multi-capacidade') {
      const posicao = resultado.capacidades.find((c) => c.capacidade === 'posicao')
      const receita = resultado.capacidades.find((c) => c.capacidade === 'receita')
      expect(posicao).toEqual({
        capacidade: 'posicao',
        sucesso: false,
        mensagem: 'Não foi possível concluir o processamento deste documento.',
        reaproveitado: false
      })
      expect(receita).toEqual({ capacidade: 'receita', sucesso: true, quantidadePreparada: 1, reaproveitado: false })
    } else {
      expect.fail('esperava resultado multi-capacidade')
    }
  })

  it('BTG: falha isolada na capacidade receita não invalida a posição extraída corretamente', async () => {
    const bytesBase = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'A', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }],
      linhasTransito: [{ data: new Date(Date.UTC(2026, 2, 1)), descricao: 'DIVIDENDOS - A', valor: 1 }]
    })
    const bytesCorrompidos = await corromperCelula(bytesBase, 'Valores em Trânsito', 7, 4, 'não-é-numero')

    const resultado = await processarArquivo(bytesCorrompidos)

    expect(resultado.reconhecido).toBe(true)
    if (resultado.reconhecido && resultado.modelo === 'multi-capacidade') {
      const posicao = resultado.capacidades.find((c) => c.capacidade === 'posicao')
      const receita = resultado.capacidades.find((c) => c.capacidade === 'receita')
      expect(posicao).toEqual({ capacidade: 'posicao', sucesso: true, quantidadePreparada: 1, reaproveitado: false })
      expect(receita).toEqual({
        capacidade: 'receita',
        sucesso: false,
        mensagem: 'Não foi possível concluir o processamento deste documento.',
        reaproveitado: false
      })
    } else {
      expect.fail('esperava resultado multi-capacidade')
    }
  })

  it('C6: credencial ausente devolve erro humano recuperável, sem senha solicitada nem detalhe técnico', async () => {
    usarLocalAppDataTemporario() // diretório temporário sem nenhuma credencial gravada

    const bytesProtegidos = await construirC6ProtegidoSintetico('senha-teste-nao-usada')
    const resultado = await processarArquivo(bytesProtegidos)

    expect(resultado).toEqual({
      reconhecido: false,
      mensagem: 'Não foi possível acessar a credencial necessária para abrir este documento.',
      protecao: { slots: ['c6Extrato', 'c6Fatura'], guardada: 'nenhuma', digitada: false } // Só espaços e estado, nunca o segredo
    })
    expect(JSON.stringify(resultado)).not.toMatch(/senha|password|dpapi/i)
  })

  it('C6: credencial presente e correta desbloqueia e processa sem pedir senha ao usuário', async () => {
    const base = usarLocalAppDataTemporario()
    selarCredencialExtratoSintetica(base, 'senha-teste-correta-000')

    const bytesProtegidos = await construirC6ProtegidoSintetico('senha-teste-correta-000')
    const resultado = await processarArquivo(bytesProtegidos)

    expect(resultado).toEqual({
      reconhecido: true,
      modelo: 'capacidade-unica',
      origem: 'conta',
      formato: 'Extrato de conta C6',
      movimentacoesPreparadas: 2,
      reaproveitado: false
    })
  })

  it('C6: credencial presente mas incorreta para este arquivo devolve erro humano recuperável', async () => {
    const base = usarLocalAppDataTemporario()
    selarCredencialExtratoSintetica(base, 'senha-teste-errada-111')

    const bytesProtegidos = await construirC6ProtegidoSintetico('senha-teste-correta-000')
    const resultado = await processarArquivo(bytesProtegidos)

    expect(resultado).toEqual({
      reconhecido: false,
      mensagem: 'Não foi possível abrir este documento protegido.',
      protecao: { slots: ['c6Extrato', 'c6Fatura'], guardada: 'nao-abriu', digitada: false }
    })
    expect(JSON.stringify(resultado)).not.toMatch(/senha-teste|Error|stack/i)
  })

  it('C6: nenhum segredo (senha) atravessa o resultado, mesmo em caminho de sucesso', async () => {
    const base = usarLocalAppDataTemporario()
    selarCredencialExtratoSintetica(base, 'senha-teste-correta-000')

    const bytesProtegidos = await construirC6ProtegidoSintetico('senha-teste-correta-000')
    const resultado = await processarArquivo(bytesProtegidos)

    expect(Object.keys(resultado).sort()).toEqual([
      'formato',
      'modelo',
      'movimentacoesPreparadas',
      'origem',
      'reaproveitado',
      'reconhecido'
    ])
    expect(JSON.stringify(resultado)).not.toMatch(/senha-teste-correta-000/)
  })

  it('C6 Fatura: credencial dedicada presente e correta desbloqueia e processa como fatura, não extrato', async () => {
    const base = usarLocalAppDataTemporario()
    selarCredencialFaturaSintetica(base, 'senha-fatura-teste-000')

    const bytesProtegidos = await construirFaturaC6ProtegidaSintetica('senha-fatura-teste-000')
    const resultado = await processarArquivo(bytesProtegidos)

    expect(resultado).toEqual({
      reconhecido: true,
      modelo: 'capacidade-unica',
      origem: 'cartao',
      formato: 'Fatura de cartão C6',
      movimentacoesPreparadas: 2,
      reaproveitado: false
    })
  })

  it('C6 Fatura: credencial do extrato presente mas NÃO é reutilizada automaticamente — usa a credencial dedicada da fatura', async () => {
    const base = usarLocalAppDataTemporario()
    selarCredencialExtratoSintetica(base, 'senha-extrato-000') // errada para este arquivo, presente
    selarCredencialFaturaSintetica(base, 'senha-fatura-teste-000') // correta para este arquivo

    const bytesProtegidos = await construirFaturaC6ProtegidaSintetica('senha-fatura-teste-000')
    const resultado = await processarArquivo(bytesProtegidos)

    expect(resultado).toEqual({
      reconhecido: true,
      modelo: 'capacidade-unica',
      origem: 'cartao',
      formato: 'Fatura de cartão C6',
      movimentacoesPreparadas: 2,
      reaproveitado: false
    })
  })

  it('C6 Fatura: credencial ausente (só a do extrato existe, e é errada para este arquivo) devolve erro de desbloqueio', async () => {
    const base = usarLocalAppDataTemporario()
    selarCredencialExtratoSintetica(base, 'senha-extrato-000')

    const bytesProtegidos = await construirFaturaC6ProtegidaSintetica('senha-fatura-teste-000')
    const resultado = await processarArquivo(bytesProtegidos)

    expect(resultado).toEqual({
      reconhecido: false,
      mensagem: 'Não foi possível abrir este documento protegido.',
      protecao: { slots: ['c6Extrato', 'c6Fatura'], guardada: 'nao-abriu', digitada: false }
    })
  })

  it('Extrato e Fatura são distinguidos corretamente quando as duas credenciais estão disponíveis', async () => {
    const base = usarLocalAppDataTemporario()
    selarCredencialExtratoSintetica(base, 'senha-extrato-000')
    selarCredencialFaturaSintetica(base, 'senha-fatura-000')

    const extrato = await processarArquivo(await construirC6ProtegidoSintetico('senha-extrato-000'))
    const fatura = await processarArquivo(await construirFaturaC6ProtegidaSintetica('senha-fatura-000'))

    expect(extrato.reconhecido && extrato.modelo === 'capacidade-unica' ? extrato.formato : null).toBe(
      'Extrato de conta C6'
    )
    expect(fatura.reconhecido && fatura.modelo === 'capacidade-unica' ? fatura.formato : null).toBe(
      'Fatura de cartão C6'
    )
  })
})
