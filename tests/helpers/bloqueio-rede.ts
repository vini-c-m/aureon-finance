import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'

/**
 * Bloqueio de rede para execuções com material privado: toda tentativa de conexão de saída do processo de teste (TCP, TLS, HTTP(S), DNS, fetch)
 * lança `RedeBloqueada` e é contada. Não afeta o canal IPC do runner (criado antes, sem `connect`). `liberar()` restaura as funções originais.
 * Nunca registra destino, porta ou conteúdo — só a contagem e o tipo de chamada.
 */
export class RedeBloqueada extends Error {
  constructor(readonly via: string) {
    super(`rede bloqueada nesta execução (${via})`)
    this.name = 'RedeBloqueada'
  }
}

export interface BloqueioRede {
  tentativas(): Readonly<Record<string, number>>
  liberar(): void
}

type Alvo = { obj: Record<string, unknown>; nome: string; via: string }

export function bloquearRede(): BloqueioRede {
  const contagem: Record<string, number> = {}
  const alvos: Alvo[] = [
    { obj: net as unknown as Record<string, unknown>, nome: 'connect', via: 'net.connect' },
    { obj: net as unknown as Record<string, unknown>, nome: 'createConnection', via: 'net.createConnection' },
    { obj: tls as unknown as Record<string, unknown>, nome: 'connect', via: 'tls.connect' },
    { obj: http as unknown as Record<string, unknown>, nome: 'request', via: 'http.request' },
    { obj: http as unknown as Record<string, unknown>, nome: 'get', via: 'http.get' },
    { obj: https as unknown as Record<string, unknown>, nome: 'request', via: 'https.request' },
    { obj: https as unknown as Record<string, unknown>, nome: 'get', via: 'https.get' },
    { obj: dns as unknown as Record<string, unknown>, nome: 'lookup', via: 'dns.lookup' },
    { obj: dns as unknown as Record<string, unknown>, nome: 'resolve', via: 'dns.resolve' },
    { obj: dns.promises as unknown as Record<string, unknown>, nome: 'lookup', via: 'dns.promises.lookup' },
    { obj: dns.promises as unknown as Record<string, unknown>, nome: 'resolve', via: 'dns.promises.resolve' },
    { obj: globalThis as unknown as Record<string, unknown>, nome: 'fetch', via: 'fetch' }
  ]
  const originais = alvos.map((a) => ({ ...a, original: a.obj[a.nome] }))
  for (const a of originais) {
    if (typeof a.original !== 'function') continue
    a.obj[a.nome] = (..._args: unknown[]) => {
      contagem[a.via] = (contagem[a.via] ?? 0) + 1
      throw new RedeBloqueada(a.via)
    }
  }
  // conexões abertas por Socket já criado (ex.: new net.Socket().connect)
  const connectOriginal = net.Socket.prototype.connect
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    // caminho de pipe nomeado/IPC local (string sem host) continua permitido: não é rede
    const primeiro = args[0]
    const ehPipe = typeof primeiro === 'string' || (typeof primeiro === 'object' && primeiro !== null && 'path' in primeiro)
    if (ehPipe) return (connectOriginal as (...a: unknown[]) => net.Socket).apply(this, args)
    contagem['net.Socket.connect'] = (contagem['net.Socket.connect'] ?? 0) + 1
    throw new RedeBloqueada('net.Socket.connect')
  } as typeof net.Socket.prototype.connect
  return {
    tentativas: () => ({ ...contagem }),
    liberar: () => {
      for (const a of originais) if (typeof a.original === 'function') a.obj[a.nome] = a.original
      net.Socket.prototype.connect = connectOriginal
    }
  }
}
