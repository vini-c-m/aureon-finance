import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ajustarAosMonitores, gravarEstadoJanela, lerEstadoJanela } from '../../../app/main/estado-janela.js'

/** A janela volta do jeito que a pessoa a deixou (tamanho, posição, maximizada) sem nunca ficar fora da tela nem travar a abertura. */
let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-janela-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const MONITOR = { x: 0, y: 0, width: 1366, height: 728 }

describe('estado da janela', () => {
  it('grava e lê de volta (inclusive maximizada)', () => {
    const arquivo = path.join(dir, 'janela-estado.json')
    expect(gravarEstadoJanela(arquivo, { width: 1100, height: 700, x: 40, y: 30, maximizada: true })).toBe(true)
    expect(lerEstadoJanela(arquivo)).toEqual({ width: 1100, height: 700, x: 40, y: 30, maximizada: true })
    expect(existsSync(`${arquivo}.tmp`)).toBe(false)
  })

  it('arquivo ausente, corrompido ou fora do contrato = sem estado (abre no padrão)', () => {
    expect(lerEstadoJanela(path.join(dir, 'nao-existe.json'))).toBeNull()
    const ruim = path.join(dir, 'ruim.json')
    writeFileSync(ruim, '{ isto nao e json')
    expect(lerEstadoJanela(ruim)).toBeNull()
    writeFileSync(ruim, JSON.stringify({ width: 'larga', height: 700, maximizada: false }))
    expect(lerEstadoJanela(ruim)).toBeNull()
    writeFileSync(ruim, JSON.stringify({ width: 1e9, height: 700, maximizada: false }))
    expect(lerEstadoJanela(ruim)).toBeNull()
  })

  it('posição só é lida quando x e y são números válidos', () => {
    const arquivo = path.join(dir, 'j.json')
    writeFileSync(arquivo, JSON.stringify({ width: 1000, height: 650, x: 10, maximizada: false }))
    expect(lerEstadoJanela(arquivo)).toEqual({ width: 1000, height: 650, maximizada: false })
  })

  it('tamanho mínimo é respeitado', () => {
    expect(ajustarAosMonitores({ width: 300, height: 200, maximizada: false }, [MONITOR])).toEqual({ width: 900, height: 600, maximizada: false })
  })

  it('posição visível em algum monitor é mantida', () => {
    expect(ajustarAosMonitores({ width: 1200, height: 700, x: 100, y: 20, maximizada: false }, [MONITOR])).toEqual({ width: 1200, height: 700, x: 100, y: 20, maximizada: false })
  })

  it('monitor desconectado (posição fora de todos): descarta a posição, mantém o resto', () => {
    expect(ajustarAosMonitores({ width: 1200, height: 700, x: 5000, y: 20, maximizada: true }, [MONITOR])).toEqual({ width: 1200, height: 700, maximizada: true })
  })

  it('segundo monitor presente: posição nele continua válida', () => {
    const segundo = { x: 1366, y: 0, width: 1920, height: 1040 }
    expect(ajustarAosMonitores({ width: 1200, height: 700, x: 1500, y: 50, maximizada: false }, [MONITOR, segundo]).x).toBe(1500)
  })
})
