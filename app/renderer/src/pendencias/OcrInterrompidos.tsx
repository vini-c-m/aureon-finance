import { useCallback, useEffect, useState } from 'react'
import type { OcrInterrompidoIpc, OcrInterrompidosIpc } from '../../../application/ipc-contract'

/**
 * OCR interrompido. Quando o app é fechado no meio de um OCR (ou ele falha), o documento NÃO desaparece: fica listado aqui
 * com a ação de retomar (há cópia cifrada) ou de reenviar o arquivo. Nada vira fato financeiro sem a revisão humana de sempre, e
 * reenviar o mesmo arquivo não duplica (a identidade é o conteúdo). Descartar é decisão do usuário.
 */
const MOTIVO_RETOMAR: Record<string, string> = {
  'ja-concluido': 'Este documento já foi processado: a revisão está em Pendências.',
  'em-andamento': 'Este documento já está sendo processado.',
  'sem-copia': 'Não há cópia guardada deste documento. Reenvie o arquivo original em Adicionar documentos.',
  inexistente: 'Este item não existe mais.',
  erro: 'Não foi possível retomar agora. Tente de novo em instantes ou reenvie o arquivo.'
}

export function OcrInterrompidos({ compacto = false, onAtualizar }: { compacto?: boolean; onAtualizar?: () => void | Promise<void> }) {
  const [dados, setDados] = useState<OcrInterrompidosIpc | null>(null)
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)

  const carregar = useCallback(async () => {
    try {
      if (typeof window.aureon?.ocrAssistido?.interrompidos !== 'function') { setDados({ estado: 'ok', documentos: [] }); return }
      setDados(await window.aureon.ocrAssistido.interrompidos())
    } catch {
      setDados({ estado: 'erro' })
    }
  }, [])

  useEffect(() => {
    void carregar()
    const parar = window.aureon?.ocrAssistido?.onProgresso?.((evento) => {
      if (evento.estado === 'concluido' || evento.estado === 'falha' || evento.estado === 'cancelado') {
        void carregar()
        void onAtualizar?.()
      }
    })
    return () => { if (typeof parar === 'function') parar() }
  }, [carregar, onAtualizar])

  if (!dados) return null
  if (dados.estado === 'erro') {
    return (
      <p className="alerta alerta--erro" role="alert" data-testid="ocr-interrompidos-erro">
        Não foi possível verificar se há documentos com OCR interrompido. Isso não significa que não haja.
      </p>
    )
  }
  if (dados.documentos.length === 0) return null

  async function retomar(d: OcrInterrompidoIpc) {
    setOcupado(d.documentoFisicoId); setAviso(null)
    try {
      const r = await window.aureon.ocrAssistido.retomar(d.documentoFisicoId)
      if (!r.sucesso) setAviso(MOTIVO_RETOMAR[r.motivo] ?? MOTIVO_RETOMAR['erro']!)
    } catch { setAviso(MOTIVO_RETOMAR['erro']!) } finally { setOcupado(null); await carregar(); void onAtualizar?.() }
  }
  async function descartar(d: OcrInterrompidoIpc) {
    setOcupado(d.documentoFisicoId); setAviso(null)
    try { await window.aureon.ocrAssistido.descartarInterrompido(d.documentoFisicoId) } finally { setOcupado(null); await carregar(); void onAtualizar?.() }
  }

  const n = dados.documentos.length
  return (
    <section className={compacto ? 'ocr-interrompidos' : 'pend-secao'} data-testid="ocr-interrompidos" aria-label="Faturas com leitura OCR interrompida">
      <header className="pend-secao__cab">
        <h2 data-testid="ocr-interrompidos-cabecalho">
          {n} {n === 1 ? 'fatura não terminou a leitura OCR' : 'faturas não terminaram a leitura OCR'}
        </h2>
        <span className="pend-secao__origem">Leitura OCR interrompida</span>
      </header>
      <p className="alerta" role="status">
        O Aureon foi fechado (ou a leitura falhou) antes do fim. Nada foi importado desses documentos e nada foi perdido: retome a leitura ou reenvie o arquivo. Reenviar o mesmo arquivo nunca duplica.
      </p>
      <ul className="pend-decisoes">
        {dados.documentos.map((d) => (
          <li className="pend-decisao" key={d.documentoFisicoId} data-testid={`ocr-interrompido-${d.documentoFisicoId}`} data-estado={d.estado}>
            <div className="pend-decisao__topo">
              <h3>{d.nomeArquivoOriginal ?? 'Fatura lida por OCR'}</h3>
              <p className="pend-decisao__resumo" data-testid={`ocr-interrompido-estado-${d.documentoFisicoId}`}>
                {d.estado === 'em-andamento' ? 'Leitura em andamento…' : d.estado === 'falhou' ? `A leitura falhou${d.codigoFalha ? ` (${d.codigoFalha})` : ''}.` : 'Leitura interrompida: o Aureon foi fechado antes do fim.'}
                {d.estado !== 'em-andamento' && !d.retomavel && ' Não há cópia guardada: reenvie o arquivo original em Adicionar documentos.'}
              </p>
              {d.estado !== 'em-andamento' && (
                <span>
                  {d.retomavel && (
                    <button type="button" className="botao-primario" disabled={ocupado !== null} onClick={() => void retomar(d)} data-testid={`ocr-interrompido-retomar-${d.documentoFisicoId}`}>
                      Retomar leitura
                    </button>
                  )}{' '}
                  <button type="button" className="botao-secundario botao-perigo" disabled={ocupado !== null} onClick={() => void descartar(d)} data-testid={`ocr-interrompido-descartar-${d.documentoFisicoId}`}>
                    Descartar
                  </button>
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>
      {aviso && <p className="home__nota" role="status" data-testid="ocr-interrompidos-aviso">{aviso}</p>}
    </section>
  )
}
