import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Dpapi, isPlatformSupported } from '@primno/dpapi'
import { caminhoContrapartesSensiveisDev, lerContrapartesSensiveisDev } from '../../app/secrets/contrapartes-sensiveis-dev.js'

/**
 * BUG/PRODUTO — "nome completo real não pode ficar hardcoded em código/
 * comentário/teste versionável".
 *
 * Prova que contrapartes sensíveis funcionam via armazenamento local seguro
 * — arquivo cifrado por DPAPI (`app/secrets/contrapartes-sensiveis-dev.ts`,
 * mesmo mecanismo de `identidade-propria-dev.ts`/`credencial-dpapi-dev.ts`)
 * — nunca como constante hardcoded no domínio. `LOCALAPPDATA` é
 * redirecionado para um diretório temporário (não mexe no real desta
 * máquina).
 *
 * Contraparte sempre sintética — nunca o nome real do usuário.
 */
const CONTRAPARTE_TESTE = 'FULANO DE TAL COMERCIO LTDA'
const CONTRAPARTE_TESTE_SECUNDARIA = 'SEGUNDA CONTRAPARTE TESTE'

let localAppDataFake: string
let localAppDataOriginal: string | undefined

function escreverContraparteDpapi(caminhoArquivo: string, linhas: readonly string[]): void {
  mkdirSync(path.dirname(caminhoArquivo), { recursive: true })
  const buffer = Buffer.from(linhas.join('\n'), 'utf16le')
  const protegido = Dpapi.protectData(buffer, null, 'CurrentUser')
  writeFileSync(caminhoArquivo, Buffer.from(protegido).toString('hex'), 'utf-8')
}

beforeAll(() => {
  localAppDataOriginal = process.env['LOCALAPPDATA']
  localAppDataFake = mkdtempSync(path.join(tmpdir(), 'aureon-contrapartes-sensiveis-localappdata-'))
  process.env['LOCALAPPDATA'] = localAppDataFake
})

afterAll(() => {
  process.env['LOCALAPPDATA'] = localAppDataOriginal
  if (existsSync(localAppDataFake)) rmSync(localAppDataFake, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe.skipIf(!isPlatformSupported)('contrapartes sensíveis — leitura real do arquivo DPAPI (nunca hardcoded)', () => {
  it('caminho resolvido usa LOCALAPPDATA, nunca hardcoded', () => {
    expect(caminhoContrapartesSensiveisDev()).toBe(path.join(localAppDataFake, 'AureonFinancePortfolioDev', 'secrets', 'contrapartes-sensiveis.dpapi'))
  })

  it('configuração ausente: arquivo nunca escrito devolve lista vazia, nunca lança', () => {
    expect(lerContrapartesSensiveisDev(caminhoContrapartesSensiveisDev()!)).toEqual([])
  })

  it('configuração presente: uma contraparte, normalizada', () => {
    const caminho = caminhoContrapartesSensiveisDev()!
    escreverContraparteDpapi(caminho, [CONTRAPARTE_TESTE])
    expect(lerContrapartesSensiveisDev(caminho)).toEqual([CONTRAPARTE_TESTE.toLowerCase()])
  })

  it('configuração presente: múltiplas contrapartes (uma por linha)', () => {
    const caminho = caminhoContrapartesSensiveisDev()!
    escreverContraparteDpapi(caminho, [CONTRAPARTE_TESTE, CONTRAPARTE_TESTE_SECUNDARIA])
    expect(lerContrapartesSensiveisDev(caminho)).toEqual([CONTRAPARTE_TESTE.toLowerCase(), CONTRAPARTE_TESTE_SECUNDARIA.toLowerCase()])
  })

  it('arquivo corrompido (não é um blob DPAPI válido): decrypt_failed, devolve lista vazia, nunca lança', () => {
    const caminho = caminhoContrapartesSensiveisDev()!
    mkdirSync(path.dirname(caminho), { recursive: true })
    writeFileSync(caminho, 'nao-e-hex-dpapi-valido', 'utf-8')
    expect(lerContrapartesSensiveisDev(caminho)).toEqual([])
  })
})
