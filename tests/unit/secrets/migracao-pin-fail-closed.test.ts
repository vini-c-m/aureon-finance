import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { isPlatformSupported } from '@primno/dpapi'
import { indicioDePinNaOrigem, migrarSegredosParaProducao, pastaSegredos } from '../../../app/secrets/caminhos-segredos.js'
import { PROTETOR_DPAPI, type ProtetorLocal } from '../../../app/secrets/chaves-base-conhecimento-dev.js'
import { criarServicoPin } from '../../../app/secrets/pin-privacidade.js'
import { criarControleAcesso } from '../../../app/main/controle-acesso-pin.js'

/**
 *  (auditoria final pré-B9): a migração Dev → produção NÃO pode abrir mão do PIN. Havendo PIN na origem (principal, cópia ou sentinela), a produção
 * nunca pode ficar sem exigi-lo — ainda que a cópia falhe, o arquivo esteja corrompido ou a migração seja interrompida. Usa o SERVIÇO DO PIN REAL
 * (o que o aplicativo usa) sobre `LOCALAPPDATA` descartável e protetor fictício; um caso extra usa o DPAPI local de teste. PIN e valores 100% sintéticos;
 * nenhuma asserção imprime conteúdo secreto.
 */
const FALSO: ProtetorLocal = {
  proteger: (b) => Uint8Array.from([0x41, ...b.map((x) => x ^ 0x5a)]),
  desproteger: (b) => { if (b[0] !== 0x41) throw new Error('decrypt_failed'); return Uint8Array.from(b.subarray(1)).map((x) => x ^ 0x5a) }
}
const abrirFalso = (b: Uint8Array) => { try { FALSO.desproteger(b); return true } catch { return false } }
const abrirDpapi = (b: Uint8Array) => { try { PROTETOR_DPAPI.desproteger(b).fill(0); return true } catch { return false } }
const PIN = '482915'
const OUTRO_PIN = '73019284'

let base: string
let env: NodeJS.ProcessEnv
const dev = () => pastaSegredos(env, 'desenvolvimento')!
const prod = () => pastaSegredos(env, 'producao')!
const servicoEm = (pasta: string, protetor: ProtetorLocal = FALSO) => criarServicoPin({ caminho: path.join(pasta, 'pin-privacidade.dpapi'), protetor })
const migrar = () => migrarSegredosParaProducao({ env, podeAbrir: abrirFalso })

beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-migracao-pin-')); env = { LOCALAPPDATA: base } })
afterEach(() => { rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

async function ativarPinNaOrigem(pin = PIN) {
  const r = await servicoEm(dev()).criar(pin)
  expect(r.ok).toBe(true)
}
const lerBytes = (pasta: string, nome: string) => readFileSync(path.join(pasta, nome))
const ARQUIVOS_PIN = ['pin-privacidade.dpapi', 'pin-privacidade.dpapi.bak', 'pin-privacidade.ativo']
const fotoDaOrigem = () => new Map(ARQUIVOS_PIN.filter((n) => existsSync(path.join(dev(), n))).map((n) => [n, lerBytes(dev(), n)]))
function origemIntacta(antes: Map<string, Buffer>) {
  for (const [n, b] of antes) expect(lerBytes(dev(), n).equals(b)).toBe(true)
}
/** A pessoa que chega à produção só entra com o PIN: o controle de acesso do processo principal recusa tudo antes do desbloqueio. */
function exigeAutenticacao(pasta: string) {
  const acesso = criarControleAcesso(servicoEm(pasta))
  expect(acesso.bloqueado()).toBe(true)
  expect(() => acesso.proteger(() => 'dado-financeiro')()).toThrow('app-bloqueado')
}

describe('Migração do PIN (fail-closed)', () => {
  it('migração normal com PIN: o PIN da origem passa a valer em produção, o PIN errado não, a origem fica intacta', async () => {
    await ativarPinNaOrigem()
    const antes = fotoDaOrigem()
    const r = migrar()
    expect(r.pin).toBe('migrado')
    const s = servicoEm(prod())
    expect(s.estado()).toMatchObject({ configurado: true, ilegivel: false })
    expect((await s.verificar(OUTRO_PIN)).ok).toBe(false)
    expect((await s.verificar(PIN)).ok).toBe(true)
    exigeAutenticacao(prod())
    origemIntacta(antes)
    expect(existsSync(path.join(prod(), 'pin-privacidade.ativo'))).toBe(true) // a sentinela acompanha o PIN
  })

  it('migração sem PIN: nada é criado e produção segue sem PIN (não bloqueia quem nunca configurou)', () => {
    mkdirSync(dev(), { recursive: true })
    writeFileSync(path.join(dev(), 'base-conhecimento-chave.dpapi'), FALSO.proteger(Buffer.from('k-ficticia')))
    const r = migrar()
    expect(r.pin).toBe('sem-pin-na-origem')
    for (const n of ARQUIVOS_PIN) expect(existsSync(path.join(prod(), n))).toBe(false)
    expect(servicoEm(prod()).estado()).toMatchObject({ configurado: false, ilegivel: false })
    expect(criarControleAcesso(servicoEm(prod())).bloqueado()).toBe(false)
    expect(indicioDePinNaOrigem(env)).toBe(false)
  })

  it('sem pasta antiga: nada a fazer e nenhum PIN inventado', () => {
    expect(migrar()).toEqual({ arquivos: [], pin: 'sem-pin-na-origem' })
    expect(existsSync(prod())).toBe(false)
  })

  it('falha na cópia do principal + cópia de segurança legível: o PIN vem pela cópia e o principal é restaurado pelo serviço', async () => {
    await ativarPinNaOrigem()
    mkdirSync(path.join(prod(), 'pin-privacidade.dpapi.copiando'), { recursive: true }) // bloqueia a cópia do principal (diretório no lugar do temporário)
    const r = migrar()
    expect(r.arquivos.find((a) => a.nome === 'pin-privacidade.dpapi')?.estado).toBe('falha-copia')
    expect(r.pin).toBe('migrado')
    const s = servicoEm(prod())
    expect(s.estado()).toMatchObject({ configurado: true, ilegivel: false, reparadoPelaCopia: true })
    expect((await s.verificar(PIN)).ok).toBe(true)
  })

  it('falha na cópia SEM cópia de segurança: produção fica configurada e ILEGÍVEL (bloqueada), nunca sem PIN', async () => {
    await ativarPinNaOrigem()
    rmSync(path.join(dev(), 'pin-privacidade.dpapi.bak'))
    const antes = fotoDaOrigem()
    mkdirSync(path.join(prod(), 'pin-privacidade.dpapi.copiando'), { recursive: true })
    const r = migrar()
    expect(r.arquivos.find((a) => a.nome === 'pin-privacidade.dpapi')?.estado).toBe('falha-copia')
    expect(r.pin).toBe('bloqueado-ilegivel')
    expect(servicoEm(prod()).estado()).toMatchObject({ configurado: true, ilegivel: true })
    exigeAutenticacao(prod())
    expect(existsSync(path.join(prod(), 'pin-privacidade.dpapi'))).toBe(false)
    origemIntacta(antes)
  })

  it('arquivo DPAPI corrompido na origem + cópia legível: restaura pela cópia; o PIN continua exigido', async () => {
    await ativarPinNaOrigem()
    writeFileSync(path.join(dev(), 'pin-privacidade.dpapi'), Buffer.from('corrompido-sintetico'))
    const antes = fotoDaOrigem()
    const r = migrar()
    expect(r.arquivos.find((a) => a.nome === 'pin-privacidade.dpapi')?.estado).toBe('decrypt_failed')
    expect(r.pin).toBe('migrado')
    const s = servicoEm(prod())
    expect((await s.verificar(OUTRO_PIN)).ok).toBe(false)
    expect((await s.verificar(PIN)).ok).toBe(true)
    origemIntacta(antes)
  })

  it('arquivo DPAPI corrompido na origem SEM cópia legível: bloqueado, nunca aberto sem PIN', async () => {
    await ativarPinNaOrigem()
    writeFileSync(path.join(dev(), 'pin-privacidade.dpapi'), Buffer.from('corrompido-sintetico'))
    writeFileSync(path.join(dev(), 'pin-privacidade.dpapi.bak'), Buffer.from('tambem-corrompido'))
    const r = migrar()
    expect(r.pin).toBe('bloqueado-ilegivel')
    expect(servicoEm(prod()).estado()).toMatchObject({ configurado: true, ilegivel: true })
    exigeAutenticacao(prod())
    expect(existsSync(path.join(prod(), 'pin-privacidade.dpapi'))).toBe(false)
    expect(existsSync(path.join(prod(), 'pin-privacidade.dpapi.bak'))).toBe(false)
  })

  it('sentinela existente com segredo ausente: bloqueado; não dá para criar PIN novo por cima nem recuperar/desativar', async () => {
    mkdirSync(dev(), { recursive: true })
    writeFileSync(path.join(dev(), 'pin-privacidade.ativo'), '{"v":1}')
    const r = migrar()
    expect(r.pin).toBe('bloqueado-ilegivel')
    const s = servicoEm(prod())
    expect(s.estado()).toMatchObject({ configurado: true, ilegivel: true })
    exigeAutenticacao(prod())
    expect(await s.criar(PIN)).toMatchObject({ ok: false, motivo: 'ja-configurado' }) // nunca sobrescreve um PIN ilegível
    expect(await s.desativar(PIN)).toMatchObject({ ok: false, motivo: 'indisponivel' }) // nem desativa em silêncio
    expect(await s.recuperar('ABCDE-FGHJK-LMNPQ-RSTUV', OUTRO_PIN)).toMatchObject({ ok: false, motivo: 'indisponivel' })
    expect(servicoEm(prod()).estado().configurado).toBe(true)
  })

  it('interrupção durante a migração (sentinela já gravada, principal ainda não copiado, temporário sobrando): a retomada conclui', async () => {
    await ativarPinNaOrigem()
    mkdirSync(prod(), { recursive: true })
    writeFileSync(path.join(prod(), 'pin-privacidade.ativo'), '{"v":1}') // o que a execução interrompida deixou
    writeFileSync(path.join(prod(), 'pin-privacidade.dpapi.copiando'), Buffer.from('metade-da-copia'))
    // enquanto a migração não conclui, o estado já é fechado
    expect(servicoEm(prod()).estado()).toMatchObject({ configurado: true, ilegivel: true })
    exigeAutenticacao(prod())
    const r = migrar()
    expect(r.pin).toBe('migrado')
    expect(existsSync(path.join(prod(), 'pin-privacidade.dpapi.copiando'))).toBe(false)
    const s = servicoEm(prod())
    expect(s.estado()).toMatchObject({ configurado: true, ilegivel: false })
    expect((await s.verificar(PIN)).ok).toBe(true)
  })

  it('retomada após falha: primeira abertura bloqueada, causa removida, segunda abertura traz o PIN sem pedir nada ao usuário', async () => {
    await ativarPinNaOrigem()
    rmSync(path.join(dev(), 'pin-privacidade.dpapi.bak'))
    const bloqueio = path.join(prod(), 'pin-privacidade.dpapi.copiando')
    mkdirSync(bloqueio, { recursive: true })
    expect(migrar().pin).toBe('bloqueado-ilegivel')
    exigeAutenticacao(prod())
    rmSync(bloqueio, { recursive: true })
    expect(migrar().pin).toBe('migrado')
    const s = servicoEm(prod())
    expect((await s.verificar(PIN)).ok).toBe(true)
    // e rodar de novo não muda nada
    const antes = lerBytes(prod(), 'pin-privacidade.dpapi')
    expect(migrar().pin).toBe('ja-em-producao')
    expect(lerBytes(prod(), 'pin-privacidade.dpapi').equals(antes)).toBe(true)
  })

  it('nem a sentinela pôde ser gravada e nada foi copiado: "nao-garantido" (o aplicativo não pode abrir)', async () => {
    await ativarPinNaOrigem()
    rmSync(path.join(dev(), 'pin-privacidade.dpapi.bak'))
    mkdirSync(path.join(prod(), 'pin-privacidade.ativo.tmp'), { recursive: true }) // impede gravar a sentinela
    mkdirSync(path.join(prod(), 'pin-privacidade.dpapi.copiando'), { recursive: true }) // impede copiar o principal
    const r = migrar()
    expect(r.pin).toBe('nao-garantido')
    expect(indicioDePinNaOrigem(env)).toBe(true)
  })

  it('PIN já existente em produção vence: nada é sobrescrito e o PIN da origem não vale', async () => {
    await ativarPinNaOrigem(PIN)
    expect((await servicoEm(prod()).criar(OUTRO_PIN)).ok).toBe(true)
    const prodAntes = lerBytes(prod(), 'pin-privacidade.dpapi')
    const r = migrar()
    expect(r.pin).toBe('ja-em-producao')
    expect(lerBytes(prod(), 'pin-privacidade.dpapi').equals(prodAntes)).toBe(true)
    const s = servicoEm(prod())
    expect((await s.verificar(PIN)).ok).toBe(false)
    expect((await s.verificar(OUTRO_PIN)).ok).toBe(true)
  })

  it('a migração nunca remove, desativa ou redefine o PIN da origem (nem o contador de falhas)', async () => {
    await ativarPinNaOrigem()
    await servicoEm(dev()).verificar(OUTRO_PIN) // 1 falha registrada na origem
    const antes = fotoDaOrigem()
    migrar()
    migrar()
    origemIntacta(antes)
    expect(servicoEm(dev()).estado().configurado).toBe(true)
  })
})

describe.skipIf(!isPlatformSupported)('Migração do PIN com DPAPI local de teste', () => {
  it('PIN criado pelo serviço real (DPAPI) migra e continua exigido; corrompido sem cópia bloqueia', async () => {
    await servicoEm(dev(), PROTETOR_DPAPI).criar(PIN)
    const r = migrarSegredosParaProducao({ env, podeAbrir: abrirDpapi })
    expect(r.pin).toBe('migrado')
    const s = servicoEm(prod(), PROTETOR_DPAPI)
    expect((await s.verificar(OUTRO_PIN)).ok).toBe(false)
    expect((await s.verificar(PIN)).ok).toBe(true)

    // segundo perfil descartável: principal e cópia corrompidos
    const base2 = mkdtempSync(path.join(tmpdir(), 'aureon-migracao-pin2-'))
    try {
      const env2 = { LOCALAPPDATA: base2 }
      const dev2 = pastaSegredos(env2, 'desenvolvimento')!
      await servicoEm(dev2, PROTETOR_DPAPI).criar(PIN)
      writeFileSync(path.join(dev2, 'pin-privacidade.dpapi'), Buffer.from('corrompido-sintetico'))
      writeFileSync(path.join(dev2, 'pin-privacidade.dpapi.bak'), Buffer.from('corrompido-sintetico'))
      expect(migrarSegredosParaProducao({ env: env2, podeAbrir: abrirDpapi }).pin).toBe('bloqueado-ilegivel')
      expect(servicoEm(pastaSegredos(env2, 'producao')!, PROTETOR_DPAPI).estado()).toMatchObject({ configurado: true, ilegivel: true })
    } finally {
      rmSync(base2, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})
