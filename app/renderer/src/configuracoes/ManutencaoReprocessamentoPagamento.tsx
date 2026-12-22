import { useState } from 'react'
import type { PreviaManutencaoReprocessamentoPagamentoIpc, ResultadoManutencaoReprocessamentoPagamentoIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'

/**
 * Manutenção pontual — reprocessamento restrito do pagamento de cartão Santander (
 * extensão do mesmo procedimento de rollout). Diferente da manutenção de escopo: não há arquivo a escolher —
 * a prévia lê direto o que já foi importado. A gravação exige confirmação explícita; backup e revalidação
 * acontecem no servidor. Não liga nenhum filtro.
 */
export function ManutencaoReprocessamentoPagamento() {
  const [previa, setPrevia] = useState<PreviaManutencaoReprocessamentoPagamentoIpc | null>(null)
  const [resultado, setResultado] = useState<ResultadoManutencaoReprocessamentoPagamentoIpc | null>(null)
  const [confirmou, setConfirmou] = useState(false)
  const [ocupado, setOcupado] = useState(false)
  const [falha, setFalha] = useState<string | null>(null)

  async function conferir() {
    setResultado(null)
    setConfirmou(false)
    setFalha(null)
    setOcupado(true)
    try {
      setPrevia(await window.aureon.manutencaoReprocessamentoPagamento.previa())
    } catch {
      setFalha('Não foi possível conferir agora. Nada foi alterado.')
    } finally {
      setOcupado(false)
    }
  }

  async function executar() {
    if (previa === null || previa.impressao === undefined || !confirmou) return
    setOcupado(true)
    setFalha(null)
    try {
      setResultado(await window.aureon.manutencaoReprocessamentoPagamento.executar({ impressaoEsperada: previa.impressao, confirmar: true }))
      setPrevia(null)
      setConfirmou(false)
    } catch {
      setFalha('Não foi possível concluir. Verifique o estado antes de tentar de novo.')
    } finally {
      setOcupado(false)
    }
  }

  const pronta = previa?.estado === 'pronta'
  return (
    <section className="config-bloco" data-testid="manutencao-reprocessamento-pagamento" data-navegacao-rapida-bloqueada={(previa !== null && resultado === null) || confirmou || ocupado}>
      <h3>Pagamentos de cartão Santander mal classificados</h3>
      <p className="estado-vazio__texto">
        Corrige transações Santander do padrão "PAGAMENTO CARTAO CREDITO" que ficaram classificadas antes desta
        regra existir. Nenhum arquivo a escolher: a conferência lê o que já foi importado.
      </p>
      <button type="button" className="botao-secundario" disabled={ocupado} onClick={() => void conferir()} data-testid="manutencao-reprocessamento-pagamento-conferir">
        Conferir agora
      </button>

      {falha !== null && (
        <p className="alerta alerta--erro" data-testid="manutencao-reprocessamento-pagamento-falha">
          {falha}
        </p>
      )}

      {previa !== null && (
        <div data-testid="manutencao-reprocessamento-pagamento-previa" data-estado={previa.estado}>
          <p className={pronta ? 'alerta alerta--ok' : 'alerta alerta--erro'} data-testid="manutencao-reprocessamento-pagamento-mensagem">
            {previa.mensagem}
          </p>
          <ul>
            <li data-testid="manutencao-reprocessamento-pagamento-elegiveis">Transações elegíveis: {previa.elegiveis}</li>
            <li data-testid="manutencao-reprocessamento-pagamento-manual-preservada">Classificações manuais preservadas: {previa.manualPreservada}</li>
            <li data-testid="manutencao-reprocessamento-pagamento-impacto">
              Impacto no fluxo: {formatarMoedaExibicao((previa.impactoFluxoCentavos / 100).toFixed(2))} ({previa.passariamAExcluido} passariam a excluído
              {previa.deixariamDeSerExcluido > 0 ? `, ${previa.deixariamDeSerExcluido} deixariam de ser excluído` : ''})
            </li>
            <li data-testid="manutencao-reprocessamento-pagamento-fora-do-escopo">Outras diferenças fora desta correção (não aplicadas): {previa.outrasMudancasForaDoEscopo}</li>
          </ul>
          {pronta && (
            <>
              <ul data-testid="manutencao-reprocessamento-pagamento-efeito">
                {previa.efeitoEsperado.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
              <label>
                <input
                  type="checkbox"
                  checked={confirmou}
                  onChange={(e) => setConfirmou(e.target.checked)}
                  data-testid="manutencao-reprocessamento-pagamento-confirmacao"
                />{' '}
                Entendi o efeito e confirmo a correção destas transações.
              </label>
              <button
                type="button"
                className="botao-primario"
                disabled={!confirmou || ocupado}
                onClick={() => void executar()}
                data-testid="manutencao-reprocessamento-pagamento-executar"
              >
                Fazer backup e corrigir
              </button>
            </>
          )}
        </div>
      )}

      {resultado !== null && (
        <div data-testid="manutencao-reprocessamento-pagamento-resultado" data-resultado={resultado.resultado}>
          <p className={resultado.resultado === 'concluido' ? 'alerta alerta--ok' : 'alerta alerta--erro'}>{resultado.mensagem}</p>
          {resultado.resultado !== 'recusado' && (
            <ul>
              <li data-testid="manutencao-reprocessamento-pagamento-aplicados">Transações corrigidas: {resultado.aplicados}</li>
              <li data-testid="manutencao-reprocessamento-pagamento-backup">Backup verificado: {resultado.backup.arquivo}</li>
              <li data-testid="manutencao-reprocessamento-pagamento-idempotente">{resultado.idempotente ? 'Repetir não altera nada.' : 'Repetição corrigiu algo inesperado.'}</li>
              <li data-testid="manutencao-reprocessamento-pagamento-tabelas">
                {resultado.outrasTabelasIguais && resultado.mesesIguais ? 'Nenhuma outra tabela ou mês foi criado, alterado ou apagado.' : 'Divergência fora desta correção.'}
              </li>
            </ul>
          )}
        </div>
      )}
    </section>
  )
}
