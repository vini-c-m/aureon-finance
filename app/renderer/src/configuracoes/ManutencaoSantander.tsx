import { useState } from 'react'
import type { PreviaManutencaoSantanderIpc, ResultadoManutencaoSantanderIpc } from '../../../application/ipc-contract'
import { CampoArquivo } from './CampoArquivo'

/**
 * Manutenção pontual — extratos Santander importados antes do registro de escopo.
 * O usuário escolhe o PDF; a prévia mostra só contagens e o efeito esperado (nunca conta ou valores). A gravação
 * exige confirmação explícita; o backup e a revalidação acontecem no servidor. Não liga nenhum filtro.
 */
export function ManutencaoSantander() {
  const [bytes, setBytes] = useState<Uint8Array | null>(null)
  const [previa, setPrevia] = useState<PreviaManutencaoSantanderIpc | null>(null)
  const [resultado, setResultado] = useState<ResultadoManutencaoSantanderIpc | null>(null)
  const [confirmou, setConfirmou] = useState(false)
  const [ocupado, setOcupado] = useState(false)
  const [falha, setFalha] = useState<string | null>(null)

  async function escolher(arquivo: File | undefined) {
    setPrevia(null)
    setResultado(null)
    setConfirmou(false)
    setFalha(null)
    setBytes(null)
    if (arquivo === undefined) return
    setOcupado(true)
    try {
      const lidos = new Uint8Array(await arquivo.arrayBuffer())
      setBytes(lidos)
      setPrevia(await window.aureon.manutencaoSantander.previa({ bytes: lidos }))
    } catch {
      setFalha('Não foi possível conferir o arquivo. Nada foi alterado.')
    } finally {
      setOcupado(false)
    }
  }

  async function executar() {
    if (bytes === null || previa === null || previa.impressao === undefined || !confirmou) return
    setOcupado(true)
    setFalha(null)
    try {
      setResultado(await window.aureon.manutencaoSantander.executar({ bytes, impressaoEsperada: previa.impressao, confirmar: true }))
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
    <section className="config-bloco" data-testid="manutencao-santander" data-navegacao-rapida-bloqueada={(bytes !== null && resultado === null) || (previa !== null && resultado === null) || confirmou || ocupado}>
      <h3>Extratos Santander anteriores</h3>
      <p className="estado-vazio__texto">
        Para extratos importados antes do registro de cobertura: escolha de novo o PDF original. Nada é reimportado; só a cobertura do extrato é registrada, depois de um backup.
      </p>
      <CampoArquivo rotulo="Escolher PDF" accept="application/pdf,.pdf" disabled={ocupado} testId="manutencao-santander-arquivo" onEscolher={(arquivo) => void escolher(arquivo)} />

      {falha !== null && (
        <p className="alerta alerta--erro" data-testid="manutencao-santander-falha">
          {falha}
        </p>
      )}

      {previa !== null && (
        <div data-testid="manutencao-santander-previa" data-estado={previa.estado}>
          <p className={pronta ? 'alerta alerta--ok' : 'alerta alerta--erro'} data-testid="manutencao-santander-mensagem">
            {previa.mensagem}
          </p>
          <ul>
            <li data-testid="manutencao-santander-sem-escopo">Extratos sem cobertura registrada: {previa.semEscopo}</li>
            <li data-testid="manutencao-santander-elegiveis">Prontos para registrar: {previa.elegiveis}</li>
            <li data-testid="manutencao-santander-bloqueados">Não lidos com segurança: {previa.bloqueados}</li>
          </ul>
          {pronta && (
            <>
              <ul data-testid="manutencao-santander-efeito">
                {previa.efeitoEsperado.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
              <label>
                <input type="checkbox" checked={confirmou} onChange={(e) => setConfirmou(e.target.checked)} data-testid="manutencao-santander-confirmacao" /> Entendi o efeito e confirmo o registro deste extrato.
              </label>
              <button type="button" className="botao-primario" disabled={!confirmou || ocupado} onClick={() => void executar()} data-testid="manutencao-santander-executar">
                Fazer backup e registrar
              </button>
            </>
          )}
        </div>
      )}

      {resultado !== null && (
        <div data-testid="manutencao-santander-resultado" data-resultado={resultado.resultado}>
          <p className={resultado.resultado === 'concluido' ? 'alerta alerta--ok' : 'alerta alerta--erro'}>{resultado.mensagem}</p>
          {resultado.resultado !== 'recusado' && (
            <ul>
              <li data-testid="manutencao-santander-gravados">Extratos registrados: {resultado.gravados}</li>
              <li data-testid="manutencao-santander-backup">Backup verificado: {resultado.backup.arquivo}</li>
              <li data-testid="manutencao-santander-idempotente">{resultado.idempotente ? 'Repetir não altera nada.' : 'Repetição gravou algo inesperado.'}</li>
              <li data-testid="manutencao-santander-totais">
                {resultado.totaisIguais && resultado.movimentacoesEClassificacoesIguais ? 'Movimentações, classificações e totais permanecem iguais.' : 'Divergência em movimentações, classificações ou totais.'}
              </li>
              <li data-testid="manutencao-santander-prontidao">
                Falta para o filtro: sem cobertura registrada {resultado.prontidao.semEscopo}, não avaliados {resultado.prontidao.naoAvaliados}, em conflito {resultado.prontidao.emConflito}, correções não reconhecidas{' '}
                {resultado.prontidao.decisoesEmDocumentoNaoVigente}.
              </li>
            </ul>
          )}
        </div>
      )}
    </section>
  )
}
