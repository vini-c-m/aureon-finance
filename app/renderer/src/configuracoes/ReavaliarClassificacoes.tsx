import { useState } from 'react'
import type { PreviaReavaliacaoClassificacoesIpc, ResultadoReavaliacaoClassificacoesIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'

/**
 * Reavaliar a classificação dos lançamentos já importados: depois de importar uma referência, atualizar regras ou confirmar uma
 * identidade, o que já estava no Aureon não muda sozinho. Aqui o usuário confere o que mudaria (sem alterar nada) e só então confirma.
 * Nenhum arquivo a escolher e nenhum PDF reimportado: a conferência lê o que já foi extraído. Decisões manuais nunca são tocadas.
 */
export function ReavaliarClassificacoes({ titulo = 'Reavaliar classificações já importadas' }: { titulo?: string }) {
  const [previa, setPrevia] = useState<PreviaReavaliacaoClassificacoesIpc | null>(null)
  const [resultado, setResultado] = useState<ResultadoReavaliacaoClassificacoesIpc | null>(null)
  const [confirmou, setConfirmou] = useState(false)
  const [ocupado, setOcupado] = useState(false)
  const [falha, setFalha] = useState<string | null>(null)

  async function conferir() {
    setResultado(null)
    setConfirmou(false)
    setFalha(null)
    setOcupado(true)
    try {
      setPrevia(await window.aureon.reavaliacaoClassificacao.previa())
    } catch {
      setFalha('Não foi possível conferir agora. Nada foi alterado.')
    } finally {
      setOcupado(false)
    }
  }

  async function executar() {
    if (previa === null || !confirmou) return
    setOcupado(true)
    setFalha(null)
    try {
      setResultado(await window.aureon.reavaliacaoClassificacao.executar({ confirmar: true }))
      setPrevia(null)
      setConfirmou(false)
    } catch {
      setFalha('Não foi possível concluir. Confira as movimentações antes de tentar de novo.')
    } finally {
      setOcupado(false)
    }
  }

  const haMudanca = previa !== null && previa.novasClassificacoes + previa.classificacoesAlteradas + previa.classificacoesRetiradas > 0
  return (
    <section className="config-bloco" data-testid="reavaliar-classificacoes" data-navegacao-rapida-bloqueada={(previa !== null && resultado === null) || confirmou || ocupado}>
      <h3>{titulo}</h3>
      <p className="estado-vazio__texto">
        Aplica de novo as regras atuais aos lançamentos que você já importou, sem importar os documentos outra vez. Suas decisões manuais
        nunca são alteradas e nenhum valor, data ou mês muda.
      </p>
      <button type="button" className="botao-secundario" disabled={ocupado} onClick={() => void conferir()} data-testid="reavaliar-conferir">
        Conferir o que mudaria
      </button>

      {falha !== null && (
        <p className="alerta alerta--erro" role="alert" data-testid="reavaliar-falha">
          {falha}
        </p>
      )}

      {previa !== null && (
        <div data-testid="reavaliar-previa">
          <p className={haMudanca ? 'alerta alerta--ok' : 'alerta'} role="status" data-testid="reavaliar-mensagem">
            {haMudanca
              ? `${previa.novasClassificacoes} lançamento${previa.novasClassificacoes === 1 ? '' : 's'} passaria${previa.novasClassificacoes === 1 ? '' : 'm'} a ser classificado${previa.novasClassificacoes === 1 ? '' : 's'}, ${previa.classificacoesAlteradas} teria${previa.classificacoesAlteradas === 1 ? '' : 'm'} a classificação atualizada e ${previa.classificacoesRetiradas} perderia${previa.classificacoesRetiradas === 1 ? '' : 'm'} uma classificação automática que nenhuma regra atual sustenta.`
              : 'Nada a mudar: as regras atuais não classificariam nem alterariam nenhum lançamento além do que já está.'}
          </p>
          <ul>
            <li data-testid="reavaliar-novas">Passariam a ter classificação: {previa.novasClassificacoes}</li>
            <li data-testid="reavaliar-alteradas">Teriam a classificação atualizada: {previa.classificacoesAlteradas}</li>
            <li data-testid="reavaliar-retiradas">Perderiam a classificação automática (nenhuma regra atual a sustenta): {previa.classificacoesRetiradas}</li>
            <li data-testid="reavaliar-manual">Decisões suas preservadas: {previa.manualPreservada}</li>
            <li data-testid="reavaliar-sem-evidencia">Continuam sem classificação (sem regra segura): {previa.semEvidencia}</li>
            <li data-testid="reavaliar-conflitos">Regras em conflito (ficam para sua revisão): {previa.conflitos}</li>
            <li data-testid="reavaliar-fluxo">
              Efeito nas entradas e saídas: {previa.passariamAExcluidoDoFluxo + previa.deixariamDeSerExcluido === 0
                ? 'nenhum'
                : `${formatarMoedaExibicao((previa.impactoNoFluxoCentavos / 100).toFixed(2))} (${previa.passariamAExcluidoDoFluxo} sairiam das entradas/saídas, ${previa.deixariamDeSerExcluido} voltariam a contar)`}
            </li>
          </ul>
          <ul data-testid="reavaliar-composicao" aria-label="Como os lançamentos estão classificados hoje">
            <li>Classificados por você: {previa.composicao.manual}</li>
            <li>Classificados por referência importada: {previa.composicao.regraImportada}</li>
            <li>Classificados pela base de conhecimento do Aureon: {previa.composicao.baseConhecimento}</li>
            <li>Classificados por regra padrão do Aureon: {previa.composicao.regraPadrao}</li>
            <li>Natureza identificada (pagamento de fatura, transferência própria etc.): {previa.composicao.estrutural}</li>
            <li>Sem classificação: {previa.composicao.semClassificacao}</li>
          </ul>
          {haMudanca && (
            <>
              <label>
                <input type="checkbox" checked={confirmou} onChange={(e) => setConfirmou(e.target.checked)} data-testid="reavaliar-confirmacao" /> Entendi e
                confirmo a reavaliação destes lançamentos.
              </label>
              <button type="button" className="botao-primario" disabled={!confirmou || ocupado} onClick={() => void executar()} data-testid="reavaliar-executar">
                Reavaliar agora
              </button>
            </>
          )}
        </div>
      )}

      {resultado !== null && (
        <div data-testid="reavaliar-resultado" data-resultado={resultado.resultado}>
          {resultado.resultado === 'concluida' ? (
            <>
              <p className="alerta alerta--ok" role="status">
                Reavaliação concluída: {resultado.reavaliadas} lançamento{resultado.reavaliadas === 1 ? '' : 's'} atualizado{resultado.reavaliadas === 1 ? '' : 's'}.
              </p>
              <ul>
                <li data-testid="reavaliar-resultado-sem-mudanca">Já estavam corretos: {resultado.semMudanca}</li>
                <li data-testid="reavaliar-resultado-manual">Decisões suas preservadas: {resultado.manualPreservada}</li>
                <li data-testid="reavaliar-resultado-falhas">Não reavaliados por falha: {resultado.falhas}</li>
              </ul>
            </>
          ) : (
            <p className="alerta alerta--erro" role="alert">
              {resultado.motivo === 'importacao-em-andamento'
                ? 'Há uma importação em andamento. Aguarde terminar e tente de novo. Nada foi alterado.'
                : 'Pedido inválido. Nada foi alterado.'}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
