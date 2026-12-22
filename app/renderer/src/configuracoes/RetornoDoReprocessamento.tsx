import { useRef, useState } from 'react'
import type { SlotCredencialDocumento } from '../../../application/ipc-contract'
import { contarPendentesComArquivo, contarSenhaIncorreta, type ResumoReprocessamento } from '../adicionar-documentos/importacao-store'

/**
 * O que aconteceu com os documentos pendentes depois de salvar uma senha. Salvamentos em sequência somam no mesmo retorno. `semArquivo`: recusas por senha
 * registradas cujo arquivo não está mais disponível (o aplicativo não guarda arquivo que não foi importado) — só o reenvio resolve. Nunca mostra senha.
 */
export type EstadoDoRetorno = { fase: 'tentando' } | { fase: 'fim'; resumo: ResumoReprocessamento; senhaRecusada: number; semArquivo: number } | null

/** Recusas por senha registradas, dos espaços salvos, além das que ainda têm o arquivo nesta sessão. Sem leitura, nada é afirmado (zero). */
async function contarSemArquivo(slots: ReadonlySet<SlotCredencialDocumento>): Promise<number> {
  try {
    const r = await window.aureon.documentos?.recusados?.()
    if (!r || r.estado !== 'ok') return 0
    const registradas = r.documentos.filter((d) => d.motivo === 'senha' && (!d.senha || d.senha.slots.some((s) => slots.has(s)))).length
    return Math.max(0, registradas - contarPendentesComArquivo(slots))
  } catch {
    return 0
  }
}

export function useRetornoDoReprocessamento() {
  const [estado, setEstado] = useState<EstadoDoRetorno>(null)
  const rodada = useRef({ pendentes: 0, slots: new Set<SlotCredencialDocumento>(), resumo: { importados: 0, outroMotivo: 0, naoTentados: 0 } })

  const acompanhar = (slot: SlotCredencialDocumento, tarefa: Promise<ResumoReprocessamento>) => {
    const r = rodada.current
    if (r.pendentes === 0) {
      r.slots = new Set()
      r.resumo = { importados: 0, outroMotivo: 0, naoTentados: 0 }
    }
    r.pendentes += 1
    r.slots.add(slot)
    setEstado({ fase: 'tentando' })
    void tarefa
      .then((resumo) => {
        for (const chave of Object.keys(r.resumo) as Array<keyof ResumoReprocessamento>) r.resumo[chave] += resumo[chave]
      })
      .catch(() => undefined) // a falha de uma tentativa já fica na linha do documento
      .then(async () => {
        r.pendentes -= 1
        if (r.pendentes > 0) return
        const senhaRecusada = contarSenhaIncorreta() // a MESMA lista do aviso: um documento, uma vez
        const semArquivo = await contarSemArquivo(r.slots)
        if (r.pendentes === 0) setEstado({ fase: 'fim', resumo: { ...r.resumo }, senhaRecusada, semArquivo })
      })
  }

  return { estado, acompanhar }
}

const documento = (n: number) => `${n} ${n === 1 ? 'documento' : 'documentos'}`

export function RetornoDoReprocessamento({ estado }: { estado: EstadoDoRetorno }) {
  if (estado === null) return null
  if (estado.fase === 'tentando') {
    return (
      <p className="alerta" role="status" data-testid="credenciais-documento-reprocessando">
        Verificando os documentos pendentes com a senha salva…
      </p>
    )
  }
  const { importados, outroMotivo, naoTentados } = estado.resumo
  const { senhaRecusada, semArquivo } = estado
  if (importados + senhaRecusada + outroMotivo + naoTentados + semArquivo === 0) return null
  return (
    <div role="status" data-testid="credenciais-documento-retorno">
      {importados > 0 && (
        <p className="alerta alerta--ok" data-testid="reprocessamento-importados">
          {documento(importados)} {importados === 1 ? 'foi importado e saiu' : 'foram importados e saíram'} das pendências.
        </p>
      )}
      {senhaRecusada > 0 && (
        <p className="alerta alerta--erro" data-testid="reprocessamento-senha-recusada">
          {documento(senhaRecusada)} {senhaRecusada === 1 ? 'continua pendente' : 'continuam pendentes'}: a senha cadastrada não {senhaRecusada === 1 ? 'o' : 'os'} abriu.
        </p>
      )}
      {outroMotivo > 0 && (
        <p className="alerta alerta--erro" data-testid="reprocessamento-outro-motivo">
          {documento(outroMotivo)} não {outroMotivo === 1 ? 'foi importado' : 'foram importados'} por outro motivo. O detalhe está em Documentos.
        </p>
      )}
      {naoTentados > 0 && (
        <p className="alerta alerta--erro" data-testid="reprocessamento-nao-tentados">
          Não foi possível verificar {documento(naoTentados)} agora; {naoTentados === 1 ? 'ele continua pendente' : 'eles continuam pendentes'}. Isso não diz nada sobre a senha. Em Documentos, use
          “Tentar com a senha cadastrada”.
        </p>
      )}
      {semArquivo > 0 && (
        <p className="alerta" data-testid="reprocessamento-sem-arquivo">
          {semArquivo === 1 ? 'Há 1 documento recusado por senha cujo arquivo não está mais disponível' : `Há ${semArquivo} documentos recusados por senha cujos arquivos não estão mais disponíveis`} nesta
          sessão: o Aureon não guarda arquivo que não foi importado. {semArquivo === 1 ? 'Envie esse arquivo' : 'Envie esses arquivos'} de novo em Documentos.
        </p>
      )}
    </div>
  )
}
