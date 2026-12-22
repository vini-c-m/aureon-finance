import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { ProtetorLocal } from '../../../app/secrets/chaves-base-conhecimento-dev.js'
import { criarServicoPin } from '../../../app/secrets/pin-privacidade.js'
import { criarControleAcesso, MOTIVO_APP_BLOQUEADO } from '../../../app/main/controle-acesso-pin.js'

/** Controle de acesso do PIN no processo principal: bloqueio antes do desbloqueio, entrada sem PIN, entrada inválida e reinicialização. */
const protetorFalso: ProtetorLocal = { proteger: (d) => Uint8Array.from(d, (b) => b ^ 0x5a), desproteger: (d) => Uint8Array.from(d, (b) => b ^ 0x5a) }
const PIN = '482915'
let pasta: string
let arquivo: string
let t: number
const novoControle = () => criarControleAcesso(criarServicoPin({ caminho: arquivo, protetor: protetorFalso, agora: () => t }))

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-acesso-'))
  arquivo = path.join(pasta, 'pin.dpapi')
  t = 5_000_000
})
afterEach(() => {
  if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('sem PIN configurado', () => {
  it('nunca bloqueia: as chamadas protegidas passam e nada exige configuração', () => {
    const c = novoControle()
    expect(c.estado()).toEqual({ pinAtivo: false, bloqueado: false, esperaMs: 0, indisponivel: false })
    expect(c.proteger((x: number) => x + 1)(1)).toBe(2)
  })
})

describe('com PIN configurado', () => {
  it('antes do desbloqueio TODA chamada protegida é recusada; PIN errado não desbloqueia; o certo libera', async () => {
    expect(await novoControle().criar(PIN)).toMatchObject({ ok: true })
    const c = novoControle() // "reiniciar": novo processo, bloqueado de novo
    expect(c.estado()).toMatchObject({ pinAtivo: true, bloqueado: true })
    let executou = 0
    const protegida = c.proteger(() => { executou += 1; return 'dados' })
    expect(() => protegida()).toThrow(MOTIVO_APP_BLOQUEADO)
    expect(await c.desbloquear('000000')).toMatchObject({ ok: false, motivo: 'incorreto' })
    expect(() => protegida()).toThrow(MOTIVO_APP_BLOQUEADO)
    expect(executou).toBe(0)
    expect(await c.desbloquear(PIN)).toEqual({ ok: true })
    expect(protegida()).toBe('dados')
    expect(c.estado().bloqueado).toBe(false)
  })

  it('espera por tentativas excessivas vale também para o desbloqueio e sobrevive à reinicialização', async () => {
    await novoControle().criar(PIN)
    const c = novoControle()
    for (let i = 0; i < 3; i++) await c.desbloquear('000000')
    expect(await c.desbloquear(PIN)).toMatchObject({ ok: false, motivo: 'bloqueado' })
    const reiniciado = novoControle()
    expect(reiniciado.estado()).toMatchObject({ bloqueado: true, esperaMs: 5000 })
    expect(await reiniciado.desbloquear(PIN)).toMatchObject({ ok: false, motivo: 'bloqueado' })
    t += 5000
    expect(await reiniciado.desbloquear(PIN)).toEqual({ ok: true })
  })

  it('alterar e desativar só com o app desbloqueado; entrada que não é texto é recusada sem tocar no PIN', async () => {
    await novoControle().criar(PIN)
    const c = novoControle()
    expect(await c.alterar(PIN, '12345678')).toMatchObject({ ok: false, motivo: 'app-bloqueado' })
    expect(await c.desativar(PIN)).toMatchObject({ ok: false, motivo: 'app-bloqueado' })
    expect(await c.desbloquear({ pin: PIN } as unknown)).toMatchObject({ ok: false, motivo: 'entrada-invalida' })
    expect(await c.desbloquear(123456 as unknown)).toMatchObject({ ok: false, motivo: 'entrada-invalida' })
    expect(await c.desbloquear(PIN)).toEqual({ ok: true })
    expect(await c.alterar(PIN, '12345678')).toEqual({ ok: true })
    expect(await c.desativar(null as unknown)).toMatchObject({ ok: false, motivo: 'entrada-invalida' })
    expect(await c.desativar('12345678')).toEqual({ ok: true })
    expect(c.estado()).toMatchObject({ pinAtivo: false, bloqueado: false })
    expect(novoControle().estado().pinAtivo).toBe(false) // persistido: reiniciar não pede PIN
  })

  it('criar PIN já deixa a sessão atual desbloqueada; reiniciar pede o PIN', async () => {
    const c = novoControle()
    expect(await c.criar('1234')).toMatchObject({ ok: false, motivo: 'formato' })
    expect(await c.criar(PIN)).toMatchObject({ ok: true })
    expect(c.bloqueado()).toBe(false)
    expect(novoControle().bloqueado()).toBe(true)
  })

  it('"Esqueci meu PIN": com o app BLOQUEADO, o código certo define PIN novo, libera o app e gera outro código; o código usado e o PIN antigo deixam de valer', async () => {
    const criado = await novoControle().criar(PIN)
    const codigo = (criado as { codigoRecuperacao: string }).codigoRecuperacao
    const c = novoControle()
    let executou = 0
    const protegida = c.proteger(() => { executou += 1 })
    expect(() => protegida()).toThrow(MOTIVO_APP_BLOQUEADO)
    expect(await c.recuperar('AAAAA-AAAAA-AAAAA-AAAAA', '55556666')).toMatchObject({ ok: false, motivo: 'incorreto' })
    expect(() => protegida()).toThrow(MOTIVO_APP_BLOQUEADO) // código errado não libera nada
    const r = await c.recuperar(codigo, '55556666')
    expect(r).toMatchObject({ ok: true })
    const novo = (r as { codigoRecuperacao: string }).codigoRecuperacao
    expect(novo).not.toBe(codigo)
    protegida()
    expect(executou).toBe(1)
    const reiniciado = novoControle() // reiniciar: bloqueado de novo, agora com o PIN novo
    expect(reiniciado.bloqueado()).toBe(true)
    expect(await reiniciado.desbloquear(PIN)).toMatchObject({ ok: false, motivo: 'incorreto' })
    expect(await reiniciado.recuperar(codigo, '77778888')).toMatchObject({ ok: false }) // código antigo invalidado
    t += 60 * 60_000
    expect(await reiniciado.desbloquear('55556666')).toEqual({ ok: true })
  })

  it('recuperar: entrada que não é texto ou PIN novo inválido são recusados sem gastar tentativa; a espera vale para o código', async () => {
    await novoControle().criar(PIN)
    const c = novoControle()
    expect(await c.recuperar(123 as unknown, '55556666')).toMatchObject({ ok: false, motivo: 'entrada-invalida' })
    expect(await c.recuperar('AAAAA-AAAAA-AAAAA-AAAAA', {} as unknown)).toMatchObject({ ok: false, motivo: 'entrada-invalida' })
    expect(await c.recuperar('AAAAA-AAAAA-AAAAA-AAAAA', '12')).toMatchObject({ ok: false, motivo: 'formato' })
    for (let i = 0; i < 3; i++) await c.recuperar('AAAAA-AAAAA-AAAAA-AAAAA', '55556666')
    expect(await c.recuperar('AAAAA-AAAAA-AAAAA-AAAAA', '55556666')).toMatchObject({ ok: false, motivo: 'bloqueado' })
    expect(c.bloqueado()).toBe(true)
  })

  it('gerar novo código: só com o app desbloqueado e o PIN atual; invalida o anterior; entrada inválida recusada', async () => {
    const codigo = ((await novoControle().criar(PIN)) as { codigoRecuperacao: string }).codigoRecuperacao
    const c = novoControle() // reiniciado: bloqueado
    expect(await c.novoCodigo(PIN)).toMatchObject({ ok: false, motivo: 'app-bloqueado' })
    expect(await c.desbloquear(PIN)).toEqual({ ok: true })
    expect(await c.novoCodigo(123 as unknown)).toMatchObject({ ok: false, motivo: 'entrada-invalida' })
    expect(await c.novoCodigo('000000')).toMatchObject({ ok: false, motivo: 'incorreto' })
    const r = await c.novoCodigo(PIN)
    expect(r).toMatchObject({ ok: true })
    const novo = (r as { codigoRecuperacao: string }).codigoRecuperacao
    expect(novo).not.toBe(codigo)
    expect(await novoControle().recuperar(codigo, '55556666')).toMatchObject({ ok: false }) // o anterior morreu
    expect(await novoControle().recuperar(novo, '55556666')).toMatchObject({ ok: true })
  })

  it('arquivo E cópia ilegíveis: continua bloqueado e sinaliza indisponível (nunca libera em silêncio)', async () => {
    await novoControle().criar(PIN)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(arquivo, Buffer.from('corrompido'))
    writeFileSync(arquivo + '.bak', Buffer.from('corrompido'))
    const c = novoControle()
    expect(c.estado()).toMatchObject({ pinAtivo: true, bloqueado: true, indisponivel: true })
    expect(await c.desbloquear(PIN)).toMatchObject({ ok: false, motivo: 'indisponivel' })
    expect(c.bloqueado()).toBe(true)
  })
})
