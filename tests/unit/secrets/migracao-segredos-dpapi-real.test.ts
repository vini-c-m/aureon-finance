import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { isPlatformSupported } from '@primno/dpapi'
import { definirPerfilSegredos, migrarSegredosParaProducao, pastaSegredos } from '../../../app/secrets/caminhos-segredos.js'
import { PROTETOR_DPAPI } from '../../../app/secrets/chaves-base-conhecimento-dev.js'
import { caminhoCredencialC6ExtratoDev, caminhoCredencialC6FaturaDev, caminhoCredencialItauFaturaDev, definirCredencialDpapi, lerCredencialDpapi } from '../../../app/secrets/credencial-dpapi-dev.js'
import { escreverContrapartesSensiveisDev, lerContrapartesSensiveisDev } from '../../../app/secrets/contrapartes-sensiveis-dev.js'
import { escreverIdentidadesPropriasDev, lerIdentidadesPropriasDev } from '../../../app/secrets/identidade-propria-dev.js'
import { caminhoChaveBaseLocal, criarArmazemChaveBaseLocal } from '../../../app/secrets/chave-base-local.js'

/**
 *  (correção pós-auditoria independente): a migração Dev → produção tem de preservar os segredos gravados em TEXTO hexadecimal
 * (credenciais de PDF, identidades próprias, contrapartes sensíveis) além dos gravados em bytes brutos (chave da base). DPAPI REAL da conta
 * que roda a suíte, valores 100% sintéticos e `LOCALAPPDATA` descartável — nenhum segredo real é lido. As asserções comparam por igualdade
 * e nunca imprimem conteúdo.
 */
const SENHA_C6_EXTRATO = 'senha-sintetica-extrato-01'
const SENHA_C6_FATURA = 'senha-sintetica-fatura-02'
const SENHA_ITAU = 'senha-sintetica-itau-03'
const CONTRAPARTES = ['CONTRAPARTE SINTETICA UM', 'CONTRAPARTE SINTETICA DOIS']
const IDENTIDADES = ['TITULAR SINTETICO DE TESTE']
const podeAbrir = (b: Uint8Array) => { try { PROTETOR_DPAPI.desproteger(b).fill(0); return true } catch { return false } }

let base: string
let env: NodeJS.ProcessEnv
beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-migracao-dpapi-')); env = { LOCALAPPDATA: base } })
afterEach(() => { definirPerfilSegredos('desenvolvimento'); rmSync(base, { recursive: true, force: true }) })

describe.skipIf(!isPlatformSupported)('migração de segredos com DPAPI real (formatos hexadecimal e bruto)', () => {
  it('copia e preserva credenciais de PDF, contrapartes, identidades e a chave da base; a origem fica intacta', () => {
    const dev = pastaSegredos(env, 'desenvolvimento')!
    definirCredencialDpapi(caminhoCredencialC6ExtratoDev(env)!, SENHA_C6_EXTRATO)
    definirCredencialDpapi(caminhoCredencialC6FaturaDev(env)!, SENHA_C6_FATURA)
    definirCredencialDpapi(caminhoCredencialItauFaturaDev(env)!, SENHA_ITAU)
    escreverContrapartesSensiveisDev(path.join(dev, 'contrapartes-sensiveis.dpapi'), CONTRAPARTES)
    escreverIdentidadesPropriasDev(path.join(dev, 'identidade-propria.dpapi'), IDENTIDADES)
    criarArmazemChaveBaseLocal(env, PROTETOR_DPAPI).gravar({ id: 'd'.repeat(32), chave: new Uint8Array(32).fill(9) })
    const nomes = ['base-conhecimento-chave.dpapi', 'c6-extrato-conta.dpapi', 'c6-fatura-master.dpapi', 'contrapartes-sensiveis.dpapi', 'identidade-propria.dpapi', 'itau-fatura.dpapi']
    const origemAntes = new Map(nomes.map((n) => [n, readFileSync(path.join(dev, n))]))

    const r = migrarSegredosParaProducao({ env, podeAbrir })
    expect(r.arquivos).toEqual(nomes.map((nome) => ({ nome, estado: 'copiado' })))

    definirPerfilSegredos('producao')
    const prod = pastaSegredos(env)!
    expect(prod).toBe(path.join(base, 'AureonFinancePortfolio', 'secrets'))
    const c6 = lerCredencialDpapi(caminhoCredencialC6ExtratoDev(env)!)
    const c6f = lerCredencialDpapi(caminhoCredencialC6FaturaDev(env)!)
    const itau = lerCredencialDpapi(caminhoCredencialItauFaturaDev(env)!)
    expect(c6.presente && c6.senha === SENHA_C6_EXTRATO).toBe(true)
    expect(c6f.presente && c6f.senha === SENHA_C6_FATURA).toBe(true)
    expect(itau.presente && itau.senha === SENHA_ITAU).toBe(true)
    expect(lerContrapartesSensiveisDev(path.join(prod, 'contrapartes-sensiveis.dpapi'))).toHaveLength(CONTRAPARTES.length)
    expect(lerIdentidadesPropriasDev(path.join(prod, 'identidade-propria.dpapi'))).toHaveLength(IDENTIDADES.length)
    expect(criarArmazemChaveBaseLocal(env, PROTETOR_DPAPI).ler().estado).toBe('presente')
    expect(path.dirname(caminhoChaveBaseLocal(env)!)).toBe(prod)

    for (const n of nomes) {
      expect(readFileSync(path.join(dev, n)).equals(origemAntes.get(n)!)).toBe(true) // origem intacta
      expect(readFileSync(path.join(prod, n)).equals(origemAntes.get(n)!)).toBe(true) // formato do arquivo preservado
      expect(existsSync(path.join(prod, `${n}.copiando`))).toBe(false)
    }
    expect(migrarSegredosParaProducao({ env, podeAbrir }).arquivos.every((a) => a.estado === 'ja-presente')).toBe(true)
  })

  it('hexadecimal válido que NÃO é um blob desta conta continua recusado (decrypt_failed), sem copiar', () => {
    const dev = pastaSegredos(env, 'desenvolvimento')!
    definirCredencialDpapi(path.join(dev, 'c6-extrato-conta.dpapi'), SENHA_C6_EXTRATO)
    writeFileSync(path.join(dev, 'itau-fatura.dpapi'), 'ab'.repeat(64), 'utf-8')
    const r = migrarSegredosParaProducao({ env, podeAbrir })
    expect(r.arquivos).toEqual([
      { nome: 'c6-extrato-conta.dpapi', estado: 'copiado' },
      { nome: 'itau-fatura.dpapi', estado: 'decrypt_failed' }
    ])
    expect(existsSync(path.join(pastaSegredos(env, 'producao')!, 'itau-fatura.dpapi'))).toBe(false)
  })
})
