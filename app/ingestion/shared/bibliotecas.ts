import { createRequire } from 'node:module'
import path from 'node:path'
import type ExcelJSModulo from 'exceljs'
import type OfficeCryptoModulo from 'officecrypto-tool'
import type * as XlsxModulo from 'xlsx'
import type * as PdfjsModulo from 'pdfjs-dist/legacy/build/pdf.mjs'
import type * as CanvasModulo from '@napi-rs/canvas'

/**
 * As bibliotecas de leitura de documentos só são carregadas quando um documento é lido — nunca na abertura do aplicativo, antes da janela.
 * É o MESMO `require` que o processo principal fazia no topo do bundle (mesma resolução, mesmo módulo, mesma instância), apenas adiado para o primeiro uso;
 * depois do primeiro uso o módulo fica guardado. Nenhuma lógica de leitura muda.
 */
// Sem `import.meta`: o bundle do processo principal e o Playwright carregam este arquivo como CommonJS (`__filename` nativo). No ESM do Vitest, sem `__filename`,
// a resolução parte da raiz do projeto, onde está o `node_modules`.
const requerer = createRequire(typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'package.json'))

function sobDemanda<T>(id: string): () => T {
  let modulo: T | undefined
  return () => (modulo ??= requerer(id) as T)
}

export const exceljs = sobDemanda<typeof ExcelJSModulo>('exceljs')
export const officeCrypto = sobDemanda<typeof OfficeCryptoModulo>('officecrypto-tool')
export const xlsx = sobDemanda<typeof XlsxModulo>('xlsx')
export const pdfjs = sobDemanda<typeof PdfjsModulo>('pdfjs-dist/legacy/build/pdf.mjs')
export const canvas = sobDemanda<typeof CanvasModulo>('@napi-rs/canvas')
