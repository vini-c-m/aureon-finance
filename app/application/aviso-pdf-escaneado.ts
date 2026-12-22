import type { DeteccaoPdfRaster } from '../ingestion/itau-ocr/detectar-raster.js'
import type { ProcessarArquivoResult } from './ipc-contract.js'

/**
 *  (decisão de produto aprovada): PDF escaneado SEM camada de texto e PDF HÍBRIDO (imagem escaneada + camada de texto INVISÍVEL gerada por terceiros) têm o MESMO tratamento na entrada da importação: a importação é interrompida ANTES de qualquer leitura, gravação ou retenção, a tela mostra o aviso
 * que recomenda o PDF digital e oferece "Escolher outro arquivo" ou "Continuar mesmo assim". Só a continuação explícita (`autorizarOcr: true`) segue adiante.
 *
 * O que a continuação faz difere pela natureza do PDF, SEM contornar nenhuma trava:
 *  - escaneado sem texto: leitura por imagem (OCR) da fatura Itaú, com revisão humana linha a linha (fluxo existente em `app/main/index.ts`);
 *  - híbrido: o pipeline normal de sempre, com TODAS as suas verificações (reconciliação com o resumo impresso, saldo diário, conferência pela imagem e
 *    promoção só de linha confirmada na fatura Santander). A camada invisível NUNCA é promovida por este módulo: nada aqui promove, apenas pergunta.
 * Um híbrido nunca é aceito sem a escolha explícita; um PDF digital legítimo (texto visível) nunca chega aqui (a detecção devolve `textual`).
 */
export const MENSAGEM_TEXTO_SOBRE_IMAGEM =
  'Este PDF é uma imagem escaneada com uma camada de texto gerada por reconhecimento automático, que não é confiável para valores. Recomendamos a versão digital do documento, baixada no site ou aplicativo do banco. Nada foi importado.'

/** Texto do aviso de segurança (a tela é quem mostra as ações); sem a confirmação nada é lido por imagem. */
export const MENSAGEM_OCR_CONFIRMACAO = 'Este PDF é uma imagem (escaneado). Para ler, o Aureon precisa fazer reconhecimento de texto por imagem, o que é mais lento e menos preciso.'

/** O aviso (com `exigeConfirmacaoOcr`) enquanto não houver autorização explícita; `null` quando a pessoa já confirmou. Nenhum efeito colateral. */
export function avisoPdfHibrido(deteccao: DeteccaoPdfRaster, autorizarOcr: boolean | undefined): ProcessarArquivoResult | null {
  if (deteccao.tipo !== 'textual-sobre-imagem' || autorizarOcr === true) return null
  return { reconhecido: false, mensagem: MENSAGEM_TEXTO_SOBRE_IMAGEM, exigeConfirmacaoOcr: { paginas: deteccao.paginas } }
}
