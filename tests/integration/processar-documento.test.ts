import { describe, expect, it, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { processarArquivo, validarProcessarArquivoInput } from '../../app/application/processar-documento.js'
import {
  construirBancoASintetico,
  LINHA_MOVIMENTO_1,
  LINHA_MOVIMENTO_2,
  LINHA_SALDO_ANTERIOR,
  LINHA_SALDO_FINAL
} from '../unit/ingestion/banco-a/fixtures.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'
import { construirC6Sintetico, LINHA_ENTRADA, LINHA_SAIDA } from '../unit/ingestion/c6/fixtures.js'
import { construirFaturaC6Sintetica, LINHA_UNICA, LINHA_PARCELADA } from '../unit/ingestion/c6-fatura/fixtures.js'
import { construirItauFaturaPdfSintetico } from '../unit/ingestion/itau-fatura/pdf-sintetico.js'

/**
 * PDF sintético mínimo (sem senha real, sem criptografia de PDF) só para
 * exercitar a fronteira de aplicação (roteamento por assinatura %PDF,
 * leitura de credencial, abertura via pdfjs-dist, detector, extrator,
 * mapeamento para o contrato de IPC) sem depender de um arquivo real. A
 * decodificação de PDF protegido por senha em si já é validada pelo golden
 * real (tests/golden/itau-fatura.test.ts) contra o exemplar de
 * documentos reais de referência (fora do repositório); não há biblioteca de escrita de PDF neste projeto,
 * então recriar aqui uma criptografia de PDF só para o teste duplicaria
 * essa prova sem agregar cobertura nova. `abrirPdfComSenha` ignora a senha
 * quando o PDF não está protegido — o restante do pipeline roda de verdade.
 */
/** Senha de teste sintética — nunca uma senha real (mesma disciplina dos testes unitários de C6). */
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

/**
 * Integração real da fronteira de aplicação: payload no formato exato que
 * atravessa o IPC → validação → detector → parser → resultado seguro de UI.
 * Nenhuma camada interna é mockada aqui — só o processo Electron em si fica
 * fora (coberto pelo E2E Playwright em tests/e2e).
 */
describe('pipeline arquivo -> validação -> detecção -> parser -> aplicação', () => {
  it('payload IPC válido de um extrato Banco A real atravessa todo o pipeline até o resultado de UI', async () => {
    const bytes = await construirBancoASintetico([
      LINHA_SALDO_ANTERIOR,
      LINHA_MOVIMENTO_1,
      LINHA_MOVIMENTO_2,
      LINHA_SALDO_FINAL
    ])

    const input = validarProcessarArquivoInput({ nomeArquivo: 'extrato-teste.xlsx', bytes })
    const resultado = await processarArquivo(input.bytes)

    expect(resultado).toEqual({
      reconhecido: true,
      modelo: 'capacidade-unica',
      origem: 'conta',
      formato: 'Extrato de conta corrente',
      movimentacoesPreparadas: 2,
      reaproveitado: false,
      // Contagem do leitor (2 movimentações + 2 marcadores de saldo ignorados de propósito).
      contagemLinhas: { lidas: 4, aproveitadas: 2, ignoradas: 2, rejeitadas: 0 }
    })
  })

  it('payload IPC de um arquivo de outro formato atravessa o pipeline até "não processado", sem exceção', async () => {
    const bytes = new TextEncoder().encode('<table><tr><td>não é o formato Banco A</td></tr></table>')
    const input = validarProcessarArquivoInput({ nomeArquivo: 'outro-formato.xls', bytes })

    const resultado = await processarArquivo(input.bytes)

    expect(resultado).toEqual({
      reconhecido: false,
      mensagem: 'Este tipo de documento ainda não é suportado pelo Aureon.'
    })
  })

  it('payload IPC válido de um BTG sintético atravessa o pipeline até as duas capacidades independentes', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'A', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }],
      linhasTransito: [{ data: new Date(Date.UTC(2026, 2, 1)), descricao: 'DIVIDENDOS - A', valor: 1 }]
    })
    const input = validarProcessarArquivoInput({ nomeArquivo: 'btg-teste.xlsx', bytes })

    const resultado = await processarArquivo(input.bytes)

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

  it('payload IPC válido de um C6 Extrato sintético (protegido) atravessa desbloqueio real -> detector -> parser -> LancamentoProposto', async () => {
    localAppDataAnterior = process.env['LOCALAPPDATA']
    localAppDataTemp = mkdtempSync(path.join(tmpdir(), 'aureon-localappdata-integ-'))
    process.env['LOCALAPPDATA'] = localAppDataTemp

    const senhaTeste = 'senha-teste-integracao-000'
    const dirSecrets = path.join(localAppDataTemp, 'AureonFinancePortfolioDev', 'secrets')
    mkdirSync(dirSecrets, { recursive: true })
    const protegidoDpapi = Dpapi.protectData(Buffer.from(senhaTeste, 'utf16le'), null, 'CurrentUser')
    writeFileSync(path.join(dirSecrets, 'c6-extrato-conta.dpapi'), Buffer.from(protegidoDpapi).toString('hex'), 'utf-8')

    const bytesDesprotegidos = await construirC6Sintetico({ linhas: [LINHA_ENTRADA, LINHA_SAIDA] })
    const bytesProtegidos = new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesDesprotegidos), { password: senhaTeste }))

    const input = validarProcessarArquivoInput({ nomeArquivo: 'extrato-c6-teste.xlsx', bytes: bytesProtegidos })
    const resultado = await processarArquivo(input.bytes)

    expect(resultado).toEqual({
      reconhecido: true,
      modelo: 'capacidade-unica',
      origem: 'conta',
      formato: 'Extrato de conta C6',
      movimentacoesPreparadas: 2,
      reaproveitado: false
    })
  })

  it('payload IPC válido de uma C6 Fatura sintética (protegida) atravessa desbloqueio real -> detector -> parser -> LancamentoProposto de fatura', async () => {
    localAppDataAnterior = process.env['LOCALAPPDATA']
    localAppDataTemp = mkdtempSync(path.join(tmpdir(), 'aureon-localappdata-integ-fatura-'))
    process.env['LOCALAPPDATA'] = localAppDataTemp

    const senhaTeste = 'senha-teste-integracao-fatura-000'
    const dirSecrets = path.join(localAppDataTemp, 'AureonFinancePortfolioDev', 'secrets')
    mkdirSync(dirSecrets, { recursive: true })
    const protegidoDpapi = Dpapi.protectData(Buffer.from(senhaTeste, 'utf16le'), null, 'CurrentUser')
    writeFileSync(path.join(dirSecrets, 'c6-fatura-master.dpapi'), Buffer.from(protegidoDpapi).toString('hex'), 'utf-8')

    const bytesDesprotegidos = await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA, LINHA_PARCELADA] })
    const bytesProtegidos = new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesDesprotegidos), { password: senhaTeste }))

    const input = validarProcessarArquivoInput({ nomeArquivo: 'fatura-c6-teste.xlsx', bytes: bytesProtegidos })
    const resultado = await processarArquivo(input.bytes)

    expect(resultado).toEqual({
      reconhecido: true,
      modelo: 'capacidade-unica',
      origem: 'cartao',
      formato: 'Fatura de cartão C6',
      movimentacoesPreparadas: 2,
      reaproveitado: false
    })
  })

  it('payload IPC válido de uma fatura Itaú sintética (PDF) atravessa abertura real via pdfjs -> detector -> extrator -> LancamentoProposto de fatura Itaú', async () => {
    localAppDataAnterior = process.env['LOCALAPPDATA']
    localAppDataTemp = mkdtempSync(path.join(tmpdir(), 'aureon-localappdata-integ-itau-'))
    process.env['LOCALAPPDATA'] = localAppDataTemp

    const senhaTeste = 'senha-teste-integracao-itau-000'
    const dirSecrets = path.join(localAppDataTemp, 'AureonFinancePortfolioDev', 'secrets')
    mkdirSync(dirSecrets, { recursive: true })
    const protegidoDpapi = Dpapi.protectData(Buffer.from(senhaTeste, 'utf16le'), null, 'CurrentUser')
    writeFileSync(path.join(dirSecrets, 'itau-fatura.dpapi'), Buffer.from(protegidoDpapi).toString('hex'), 'utf-8')

    const bytes = construirItauFaturaPdfSintetico([
      { x: 400, y: 780, texto: 'Titular' },
      { x: 400, y: 760, texto: 'Cartão 1234.XXXX.XXXX.5678' },
      { x: 400, y: 740, texto: 'Lançamentos: compras e saques' },
      { x: 400, y: 720, texto: 'PESSOA TESTE(final1111)' },
      { x: 400, y: 700, texto: 'DATA' },
      { x: 470, y: 700, texto: 'ESTABELECIMENTO' },
      { x: 750, y: 700, texto: 'VALOR EM R$' },
      { x: 400, y: 680, texto: '05/03' },
      { x: 470, y: 680, texto: 'LOJA TESTE' },
      { x: 750, y: 680, texto: '10,00' },
      { x: 400, y: 660, texto: '06/03' },
      { x: 470, y: 660, texto: 'LOJA TESTE DOIS' },
      { x: 750, y: 660, texto: '20,00' }
    ])

    const input = validarProcessarArquivoInput({ nomeArquivo: 'fatura-itau-teste.pdf', bytes: new Uint8Array(bytes) })
    const resultado = await processarArquivo(input.bytes)

    expect(resultado).toEqual({
      reconhecido: true,
      modelo: 'fatura-itau',
      formato: 'Fatura de cartão Itaú',
      lancamentosCorrentesPreparados: 2,
      parcelasFuturasIdentificadas: 0,
      portadoresIdentificados: 1,
      reaproveitado: false
    })
  })
})
