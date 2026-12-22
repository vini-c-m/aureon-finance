import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { resolverRecursosOcr } from '../../../app/main/ocr-recursos.js'

describe('paths dos recursos OCR locais', () => {
  it('resolve worker, core/WASM e português no desenvolvimento sem rede', () => {
    const recursos = resolverRecursosOcr({ packaged: false, resourcesPath: 'ignorado', cwd: process.cwd() })
    expect(existsSync(recursos.workerPath)).toBe(true)
    expect(existsSync(recursos.corePath)).toBe(true)
    expect(existsSync(path.join(recursos.langPath, 'por.traineddata.gz'))).toBe(true)
  })

  it('aponta o runtime empacotado para app.asar.unpacked e o modelo em extraResources', () => {
    const resourcesPath = path.join('D:', 'Aplicativo', 'resources')
    const recursos = resolverRecursosOcr({ packaged: true, resourcesPath, cwd: 'ignorado' })
    expect(recursos.workerPath).toBe(path.join(resourcesPath, 'app.asar.unpacked', 'node_modules', 'tesseract.js', 'src', 'worker-script', 'node', 'index.js'))
    expect(recursos.corePath).toBe(path.join(resourcesPath, 'app.asar.unpacked', 'node_modules', 'tesseract.js-core'))
    expect(recursos.langPath).toBe(path.join(resourcesPath, 'ocr', 'lang'))
  })
})
