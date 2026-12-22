import { useEffect, useState } from 'react'
import { avisarPendenciasMudaram } from '../home/useDecisoesPendentes'
import type { ExclusaoDocumentoItemIpc, PreviaExclusaoDocumentoIpc, ResultadoExclusaoDocumentoIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'

/**
 * Excluir uma fatura já importada. Dois caminhos, com prévia do impacto e confirmação explícita
 * - "Excluir para importar de novo": a fatura sai de todos os cálculos e telas; é possível reimportar o mesmo arquivo do zero (e desfazer a exclusão
 *   enquanto não reimportar).
 * - "Remover do aplicativo": também sai de tudo, sem previsão de reimportar; apaga a cópia guardada do arquivo (se não for necessária a outras provas).
 * Os registros de auditoria (histórico) permanecem no banco: isto NÃO é um apagamento físico de todos os dados. Os demais documentos, os pagamentos no
 * extrato e as suas decisões em outras faturas continuam como estão.
 */
const MOTIVO_BLOQUEIO: Record<NonNullable<PreviaExclusaoDocumentoIpc['bloqueio']>, string> = {
  'documento-inexistente': 'Esta fatura não está mais na sua base.',
  'ja-excluido': 'Esta fatura já foi excluída.',
  'formato-nao-suportado': 'Por enquanto só é possível excluir faturas de cartão.',
  'equivalente-dependente': 'Outra fatura foi reconhecida como cópia desta. Exclua primeiro a cópia (ou as duas, uma de cada vez).'
}

const novaChave = () => `excl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

export function ExcluirFatura({ documentoFisicoId, nomeArquivo, onFechar, onExcluida }: { documentoFisicoId: string; nomeArquivo: string | null; onFechar: () => void; onExcluida: () => void }) {
  const [previa, setPrevia] = useState<PreviaExclusaoDocumentoIpc | null>(null)
  const [modo, setModo] = useState<'reimportar' | 'definitiva'>('reimportar')
  const [confirmou, setConfirmou] = useState(false)
  const [confirmouCopia, setConfirmouCopia] = useState(false)
  const [ocupado, setOcupado] = useState(false)
  const [resultado, setResultado] = useState<ResultadoExclusaoDocumentoIpc | null>(null)
  const [falha, setFalha] = useState<string | null>(null)

  useEffect(() => {
    let ativo = true
    window.aureon.exclusaoDocumento.previa(documentoFisicoId).then((p) => ativo && setPrevia(p)).catch(() => ativo && setFalha('Não foi possível conferir o impacto agora. Nada foi alterado.'))
    return () => { ativo = false }
  }, [documentoFisicoId])

  async function excluir() {
    if (!previa || previa.bloqueio || !confirmou || (modo === 'definitiva' && previa.copiaRemovivel && !confirmouCopia)) return
    setOcupado(true)
    setFalha(null)
    try {
      const r = await window.aureon.exclusaoDocumento.excluir({ documentoFisicoId, modo, confirmar: true, confirmarRemocaoDaCopia: modo === 'definitiva', chaveSolicitacao: novaChave() })
      avisarPendenciasMudaram() // a exclusão pode resolver pendências da fatura: o selo atualiza na hora
      setResultado(r) // a lista é atualizada ao fechar: se ela ficar vazia a tela troca de estado e esta mensagem sumiria antes de ser lida
    } catch {
      setFalha('Não foi possível excluir agora. Nada foi alterado.')
    } finally {
      setOcupado(false)
    }
  }

  if (resultado?.resultado === 'excluida') {
    return (
      <section className="config-bloco" role="dialog" aria-label="Fatura excluída" data-testid="excluir-fatura-resultado">
        <p className="alerta alerta--ok" role="status">
          Fatura excluída: {resultado.lancamentos} {resultado.lancamentos === 1 ? 'lançamento deixou' : 'lançamentos deixaram'} de contar nos seus totais.
          {resultado.modo === 'reimportar' ? ' Você pode importar o mesmo arquivo de novo, como se fosse a primeira vez.' : resultado.copiaRemovida ? ' A cópia guardada do arquivo foi apagada.' : ' A cópia guardada do arquivo foi mantida porque outras provas do aplicativo dependem dela.'}
        </p>
        <button type="button" className="botao-secundario" onClick={() => { onExcluida(); onFechar() }} data-testid="excluir-fatura-resultado-fechar">Fechar</button>
      </section>
    )
  }

  return (
    <section className="config-bloco" role="dialog" aria-label="Excluir fatura" data-testid="excluir-fatura">
      <h3>Excluir fatura{nomeArquivo ? ` — ${nomeArquivo}` : ''}</h3>
      {falha && <p className="alerta alerta--erro" role="alert" data-testid="excluir-fatura-falha">{falha}</p>}
      {previa === null && !falha && <p className="estado-vazio__texto">Conferindo o que mudaria…</p>}
      {previa !== null && previa.bloqueio !== null && <p className="alerta alerta--erro" role="alert" data-testid="excluir-fatura-bloqueio">{MOTIVO_BLOQUEIO[previa.bloqueio]}{previa.bloqueio === 'equivalente-dependente' && previa.equivalentesDependentes.length > 0 ? ` (${previa.equivalentesDependentes.map((n) => n ?? 'outro arquivo').join(', ')})` : ''}</p>}
      {previa !== null && previa.bloqueio === null && (
        <>
          <p className="estado-vazio__texto">Esta fatura deixará de entrar em totais, telas e conferências. Veja o que será afetado antes de confirmar:</p>
          <ul data-testid="excluir-fatura-previa">
            <li data-testid="excluir-fatura-lancamentos">Lançamentos que saem dos seus totais: {previa.lancamentos} ({formatarMoedaExibicao((previa.valorComprasCentavos / 100).toFixed(2))} em compras)</li>
            <li data-testid="excluir-fatura-manuais">Decisões suas nesta fatura que deixam de valer: {previa.decisoesManuais}</li>
            <li>Classificações automáticas desta fatura: {previa.classificacoesAutomaticas}</li>
            <li>Pagamentos do extrato ligados a esta fatura: {previa.pagamentosVinculados} (o pagamento continua no extrato; só a ligação é desfeita)</li>
            <li>Escolhas de versão e mês desta fatura: {previa.decisoesVigenciaAfetadas}</li>
            <li>Regras aprendidas que existiam só por causa dela: {previa.regrasDesativadas} (ficam desativadas, com histórico); regras com menos evidência: {previa.regrasComMenosEvidencia}</li>
            <li>Correções em lote que incluíam estas compras: {previa.lotesAfetados}</li>
            {previa.leituraImagem && (
              <li data-testid="excluir-fatura-ocr">
                Leitura por imagem (OCR): {previa.leituraImagem.linhas} {previa.leituraImagem.linhas === 1 ? 'linha' : 'linhas'} de lançamento, {previa.leituraImagem.decididas} já {previa.leituraImagem.decididas === 1 ? 'confirmada ou rejeitada' : 'confirmadas ou rejeitadas'} por você e {previa.leituraImagem.pendentes} {previa.leituraImagem.pendentes === 1 ? 'pendente' : 'pendentes'}. A revisão inteira é guardada e sai da tela; se você importar o arquivo de novo, a leitura recomeça do zero.
              </li>
            )}
          </ul>
          <p className="estado-vazio__texto">Outros documentos e as suas decisões em outras faturas não são alterados.</p>
          <fieldset>
            <legend>O que você quer fazer?</legend>
            <label>
              <input type="radio" name="modo-exclusao" checked={modo === 'reimportar'} onChange={() => setModo('reimportar')} data-testid="excluir-modo-reimportar" /> Excluir para importar de novo — recomeçar esta fatura do zero
            </label>
            <label>
              <input type="radio" name="modo-exclusao" checked={modo === 'definitiva'} onChange={() => setModo('definitiva')} data-testid="excluir-modo-definitiva" /> Remover do aplicativo — não quero manter esta fatura
            </label>
          </fieldset>
          <p className="estado-vazio__texto" data-testid="excluir-fatura-aviso-auditoria">
            Os registros de auditoria (histórico das decisões e do que foi excluído) permanecem no banco do aplicativo. Isto não é um apagamento físico de todos os dados.
          </p>
          {modo === 'definitiva' && previa.temCopiaRetida && (
            <label data-testid="excluir-fatura-copia">
              {previa.copiaRemovivel ? (
                <>
                  <input type="checkbox" checked={confirmouCopia} onChange={(e) => setConfirmouCopia(e.target.checked)} data-testid="excluir-confirmar-copia" /> Também apagar a cópia guardada do arquivo desta fatura. Não será possível desfazer a exclusão.
                </>
              ) : (
                'A cópia guardada do arquivo será mantida porque outras provas do aplicativo dependem dela.'
              )}
            </label>
          )}
          <label>
            <input type="checkbox" checked={confirmou} onChange={(e) => setConfirmou(e.target.checked)} data-testid="excluir-confirmar" /> Entendi o que vai mudar e quero excluir esta fatura.
          </label>
          {resultado?.resultado === 'recusada' && <p className="alerta alerta--erro" role="alert" data-testid="excluir-fatura-recusada">Não foi possível excluir: {resultado.motivo === 'chave-reutilizada' ? 'este pedido já foi feito.' : 'a situação desta fatura mudou. Atualize a tela. Nada foi alterado.'}</p>}
          <div className="documento-estado__acoes">
            <button type="button" className="botao-primario" disabled={!confirmou || ocupado || (modo === 'definitiva' && previa.copiaRemovivel && !confirmouCopia)} onClick={() => void excluir()} data-testid="excluir-executar">
              {modo === 'reimportar' ? 'Excluir para importar de novo' : 'Remover do aplicativo'}
            </button>
            <button type="button" className="botao-secundario" onClick={onFechar} data-testid="excluir-cancelar">Cancelar</button>
          </div>
        </>
      )}
      {previa !== null && previa.bloqueio !== null && <button type="button" className="botao-secundario" onClick={onFechar}>Fechar</button>}
    </section>
  )
}

/** Lista das exclusões já feitas, com "Desfazer" enquanto for seguro (nunca depois de reimportar). */
export function ExclusoesDeFatura({ itens, onReverter }: { itens: ExclusaoDocumentoItemIpc[]; onReverter: (id: number) => void }) {
  if (itens.length === 0) return null
  return (
    <section data-testid="faturas-excluidas" aria-label="Faturas excluídas">
      <h3>Faturas excluídas</h3>
      <ul>
        {itens.map((e) => (
          <li key={e.exclusaoId} data-testid={`fatura-excluida-${e.exclusaoId}`}>
            {e.nomeArquivo ?? 'Fatura'} — {e.modo === 'reimportar' ? 'excluída para importar de novo' : 'removida do aplicativo'} ({e.lancamentos} lançamentos){e.estado === 'revertida' ? ' — exclusão desfeita' : ''}
            {e.podeReverter && (
              <button type="button" className="botao-link" onClick={() => onReverter(e.exclusaoId)} data-testid={`fatura-excluida-${e.exclusaoId}-desfazer`}>
                Desfazer a exclusão
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
