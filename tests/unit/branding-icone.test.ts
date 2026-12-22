import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

/** O ícone do Windows é um ICO válido (não um PNG renomeado), com todas as resoluções exigidas, e o original foi preservado. */
const BRANDING = path.resolve(process.cwd(), 'assets/branding')
const ASSINATURA_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

describe('logo oficial — ativos', () => {
  it('icon.ico é um ICO real: ICONDIR, entradas coerentes e imagens PNG nas resoluções 16, 24, 32, 48, 64, 128 e 256', () => {
    const ico = readFileSync(path.join(BRANDING, 'icon.ico'))
    expect(ico.readUInt16LE(0)).toBe(0) // reservado
    expect(ico.readUInt16LE(2)).toBe(1) // tipo 1 = ícone
    const n = ico.readUInt16LE(4)
    const tamanhos: number[] = []
    for (let i = 0; i < n; i++) {
      const e = 6 + i * 16
      const t = ico.readUInt8(e) || 256
      const bytes = ico.readUInt32LE(e + 8)
      const off = ico.readUInt32LE(e + 12)
      expect(off + bytes).toBeLessThanOrEqual(ico.length)
      const img = ico.subarray(off, off + bytes)
      expect(img.subarray(0, 8).equals(ASSINATURA_PNG)).toBe(true)
      expect(img.readUInt32BE(16)).toBe(t) // largura do IHDR confere com a entrada
      expect(img.readUInt32BE(20)).toBe(t)
      tamanhos.push(t)
    }
    expect(tamanhos).toEqual([16, 24, 32, 48, 64, 128, 256])
    expect(ico.subarray(0, 8).equals(ASSINATURA_PNG)).toBe(false) // não é um PNG renomeado
  })

  it('PNGs de alta resolução e o original aprovado estão no projeto', () => {
    const png = (f: string) => {
      const b = readFileSync(path.join(BRANDING, f))
      expect(b.subarray(0, 8).equals(ASSINATURA_PNG)).toBe(true)
      return { l: b.readUInt32BE(16), a: b.readUInt32BE(20) }
    }
    expect(png('aureon-logo-1024.png')).toEqual({ l: 1024, a: 1024 })
    expect(png('icon.png')).toEqual({ l: 512, a: 512 })
    expect(png('aureon-logo-original.png').l).toBeGreaterThanOrEqual(1024)
    const ui = (f: string) => readFileSync(path.resolve(process.cwd(), 'app/renderer/src/assets', f)).readUInt32BE(16)
    expect([ui('aureon-logo-64.png'), ui('aureon-logo-128.png')]).toEqual([64, 128])
  })

  it('a configuração do electron-builder aponta para os ativos do projeto (caminhos relativos), não para a pasta Desktop/Imagens', () => {
    const p = JSON.parse(readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as {
      build: { directories: { buildResources: string }; win: { icon: string }; nsis: Record<string, string>; extraResources: { from: string; to: string }[] }
    }
    expect(p.build.win.icon).toBe('assets/branding/icon.ico')
    expect(p.build.directories.buildResources).toBe('assets/branding')
    // os três ícones do instalador; a seção também liga o script de reinstalação, conferido em tests/unit/instalador
    expect([p.build.nsis['installerIcon'], p.build.nsis['uninstallerIcon'], p.build.nsis['installerHeaderIcon']]).toEqual(['assets/branding/icon.ico', 'assets/branding/icon.ico', 'assets/branding/icon.ico'])
    expect(p.build.extraResources.some((r) => r.from === 'assets/branding/icon.ico' && r.to === 'icone/icon.ico')).toBe(true)
    expect(JSON.stringify(p)).not.toMatch(/Pictures|Imagens|Desktop|Users[\\/]/i)
  })

  it('o script gerador é reproduzível e nunca escreve sobre o arquivo de origem', () => {
    const s = readFileSync(path.resolve(process.cwd(), 'scripts/gerar-icones-aureon.mjs'), 'utf8')
    expect(s).toContain('copyFileSync(origem')
    expect(s).not.toMatch(/writeFileSync\(origem/)
  })
})
