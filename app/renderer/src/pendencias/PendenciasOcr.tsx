import { useState } from 'react'
import type { DocumentoOcrPendenteIpc, PendenciasOcrIpc } from '../../../application/ipc-contract'
import { RevisaoOcrAssistido } from '../adicionar-documentos/RevisaoOcrAssistido'

/**
 * Revisões OCR pendentes: fatura Itaú rasterizada cuja revisão assistida ainda tem linhas sem decisão. A revisão vive no banco
 * (nunca se perde ao fechar o app); esta seção só a torna acessível e sinalizada depois do reinício — sem reprocessar o documento nem
 * criar uma segunda revisão: "Retomar revisão" abre a MESMA revisão persistida (`ocrAssistido.listar`). Nenhuma regra financeira aqui: a
 * decisão linha a linha e a promoção são as de sempre (`decidirLinhaOcr`). Valores ocultos seguem a privacidade da própria revisão.
 */
const ROTULO = (n: number) => `${n} ${n === 1 ? 'linha aguarda' : 'linhas aguardam'} sua decisão`

export function PendenciasOcr({ dados, onAtualizar }: { dados: PendenciasOcrIpc; onAtualizar: () => void | Promise<void> }) {
  const [aberta, setAberta] = useState<string | null>(null)

  if (dados.estado === 'erro') {
    return (
      <section className="pend-secao" data-testid="pendencias-ocr-erro">
        <p className="alerta alerta--erro" role="alert">
          Não foi possível verificar as revisões de fatura (OCR). Isso não significa que não haja nenhuma.
        </p>
      </section>
    )
  }
  if (dados.documentos.length === 0) return null
  const n = dados.documentos.length

  return (
    <section className="pend-secao" data-testid="pendencias-ocr" aria-label="Revisões de fatura (OCR)">
      <header className="pend-secao__cab">
        <h2 data-testid="pendencias-ocr-cabecalho">
          {n} {n === 1 ? 'revisão de fatura precisa' : 'revisões de fatura precisam'} de você
        </h2>
        <span className="pend-secao__origem">Revisão de fatura (OCR)</span>
      </header>
      <ul className="pend-decisoes">
        {dados.documentos.map((d: DocumentoOcrPendenteIpc) => (
          <li className="pend-decisao" key={d.documentoFisicoId} data-testid={`pendencia-ocr-${d.documentoFisicoId}`}>
            <div className="pend-decisao__topo">
              <h3>{d.nomeArquivo ?? 'Fatura lida por OCR'}</h3>
              <p className="pend-decisao__resumo" data-testid={`pendencia-ocr-resumo-${d.documentoFisicoId}`}>
                {ROTULO(d.resumo.pendentes)} · {d.resumo.promovidas} confirmadas · {d.resumo.rejeitadas} rejeitadas
              </p>
              <button
                type="button"
                className="botao-primario"
                data-testid={`pendencia-ocr-retomar-${d.documentoFisicoId}`}
                onClick={() => setAberta(aberta === d.documentoFisicoId ? null : d.documentoFisicoId)}
              >
                {aberta === d.documentoFisicoId ? 'Fechar revisão' : 'Retomar revisão'}
              </button>
            </div>
            {aberta === d.documentoFisicoId && (
              <RevisaoOcrAssistido
                resultado={{
                  reconhecido: true,
                  modelo: 'ocr-assistido',
                  formato: 'Fatura Itaú — revisão OCR',
                  documentoFisicoId: d.documentoFisicoId,
                  jobId: null,
                  estado: 'aguardando-revisao',
                  resumo: d.resumo,
                  reaproveitado: true
                }}
                onMudou={() => void onAtualizar()}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
