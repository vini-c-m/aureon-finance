import { afterEach, describe, expect, it } from 'vitest'
import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { bloquearRede, RedeBloqueada, type BloqueioRede } from '../../helpers/bloqueio-rede'

describe('bloqueio de rede para execuções com material privado', () => {
  let bloqueio: BloqueioRede | null = null
  afterEach(() => { bloqueio?.liberar(); bloqueio = null })

  it('recusa TCP, HTTP(S), DNS, fetch e Socket.connect para host, contando cada tentativa', async () => {
    bloqueio = bloquearRede()
    expect(() => net.connect({ host: '127.0.0.1', port: 9 })).toThrow(RedeBloqueada)
    expect(() => http.get('http://127.0.0.1:9/')).toThrow(RedeBloqueada)
    expect(() => https.request('https://127.0.0.1:9/')).toThrow(RedeBloqueada)
    expect(() => dns.lookup('localhost', () => undefined)).toThrow(RedeBloqueada)
    await expect((async () => dns.promises.lookup('localhost'))()).rejects.toThrow(RedeBloqueada)
    await expect((async () => fetch('http://127.0.0.1:9/'))()).rejects.toThrow(RedeBloqueada)
    expect(() => new net.Socket().connect(9, '127.0.0.1')).toThrow(RedeBloqueada)
    expect(bloqueio.tentativas()).toMatchObject({ 'net.connect': 1, 'http.get': 1, 'https.request': 1, 'dns.lookup': 1, 'dns.promises.lookup': 1, fetch: 1, 'net.Socket.connect': 1 })
  })

  it('liberar() restaura as funções originais', () => {
    const original = net.connect
    bloqueio = bloquearRede()
    expect(net.connect).not.toBe(original)
    bloqueio.liberar()
    bloqueio = null
    expect(net.connect).toBe(original)
  })
})
