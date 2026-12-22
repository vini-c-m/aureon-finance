import { parentPort, workerData } from 'node:worker_threads'
import { createWorker, OEM, PSM, type Worker as TesseractWorker } from 'tesseract.js'
import { executarOcrItau, type ReconhecedorOcr, type ResultadoLeituraOcr } from '../ingestion/itau-ocr/pipeline.js'
import type { CaminhosRecursosOcr } from './ocr-recursos.js'

interface ExecutarMensagem { tipo: 'executar'; jobId: string; bytes: Uint8Array }
interface CancelarMensagem { tipo: 'cancelar'; jobId: string }
type MensagemEntrada = ExecutarMensagem | CancelarMensagem

const porta = parentPort
if (!porta) throw new Error('ocr-worker-sem-parent-port')

const recursos = workerData as CaminhosRecursosOcr
let tesseract: TesseractWorker | null = null
let jobAtual: string | null = null
const cancelados = new Set<string>()

async function obterTesseract(): Promise<TesseractWorker> {
  if (tesseract) return tesseract
  tesseract = await createWorker('por', OEM.LSTM_ONLY, {
    workerPath: recursos.workerPath,
    corePath: recursos.corePath,
    langPath: recursos.langPath,
    gzip: true,
    cacheMethod: 'none',
    logger: () => undefined,
    errorHandler: () => undefined
  })
  return tesseract
}

const PSM_POR_OPCAO = {
  auto: PSM.AUTO,
  coluna: PSM.SINGLE_COLUMN,
  linha: PSM.SINGLE_LINE,
  bloco: PSM.SINGLE_BLOCK
} as const

const reconhecedor: ReconhecedorOcr = {
  async reconhecer(imagem, opcoes): Promise<ResultadoLeituraOcr> {
    const worker = await obterTesseract()
    await worker.setParameters({
      tessedit_pageseg_mode: PSM_POR_OPCAO[opcoes.psm],
      user_defined_dpi: '300',
      preserve_interword_spaces: '1',
      ...(opcoes.whitelist ? { tessedit_char_whitelist: opcoes.whitelist } : { tessedit_char_whitelist: '' })
    })
    const resultado = await worker.recognize(Buffer.from(imagem), {}, { text: true, blocks: true })
    const linhas = (resultado.data.blocks ?? []).flatMap((bloco) => bloco.paragraphs.flatMap((paragrafo) => paragrafo.lines)).map((linha) => ({
      texto: linha.text,
      confianca: linha.confidence,
      bbox: linha.bbox,
      palavras: linha.words.map((palavra) => ({ texto: palavra.text, confianca: palavra.confidence, bbox: palavra.bbox }))
    }))
    return { texto: resultado.data.text, confianca: resultado.data.confidence, linhas }
  }
}

porta.on('message', (mensagem: MensagemEntrada) => {
  if (mensagem.tipo === 'cancelar') {
    cancelados.add(mensagem.jobId)
    return
  }
  if (jobAtual !== null) {
    porta.postMessage({ tipo: 'erro', jobId: mensagem.jobId, codigo: 'concorrencia-invalida' })
    return
  }
  jobAtual = mensagem.jobId
  void executarOcrItau(mensagem.bytes, reconhecedor, {
    cancelado: () => cancelados.has(mensagem.jobId),
    progresso: (evento) => porta.postMessage({ tipo: 'progresso', jobId: mensagem.jobId, evento })
  }).then(
    (resultado) => porta.postMessage({ tipo: 'resultado', jobId: mensagem.jobId, resultado }),
    (erro: unknown) => {
      const codigo = erro instanceof Error ? erro.message.split(':')[0] : 'falha-ocr'
      porta.postMessage({ tipo: 'erro', jobId: mensagem.jobId, codigo })
    }
  ).finally(() => {
    cancelados.delete(mensagem.jobId)
    jobAtual = null
  })
})

process.on('exit', () => {
  if (tesseract) void tesseract.terminate()
})
