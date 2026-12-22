import path from 'node:path'

export interface CaminhosRecursosOcr {
  workerPath: string
  corePath: string
  langPath: string
}

export function resolverRecursosOcr(input: { packaged: boolean; resourcesPath: string; cwd: string }): CaminhosRecursosOcr {
  if (input.packaged) {
    const modulosDesempacotados = path.join(input.resourcesPath, 'app.asar.unpacked', 'node_modules')
    return {
      workerPath: path.join(modulosDesempacotados, 'tesseract.js', 'src', 'worker-script', 'node', 'index.js'),
      corePath: path.join(modulosDesempacotados, 'tesseract.js-core'),
      langPath: path.join(input.resourcesPath, 'ocr', 'lang')
    }
  }
  return {
    workerPath: path.join(input.cwd, 'node_modules', 'tesseract.js', 'src', 'worker-script', 'node', 'index.js'),
    corePath: path.join(input.cwd, 'node_modules', 'tesseract.js-core'),
    langPath: path.join(input.cwd, 'node_modules', '@tesseract.js-data', 'por', '4.0.0')
  }
}
