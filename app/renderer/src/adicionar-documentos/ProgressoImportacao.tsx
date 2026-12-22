import type { EtapaImportacaoIpc, IntegridadeImportacaoIpc } from '../../../application/ipc-contract'
import type { DocumentoEmFila } from './importacao-store'

/**
 * Acompanhamento visual da importação. Só apresenta: as etapas e contagens vêm do backend (`documentos:progresso`), nunca
 * calculadas aqui. Barra determinada SOMENTE quando existe um total conhecido (colunas da fatura lidas por OCR; arquivos do lote); nas
 * demais etapas a barra é indeterminada — nunca uma porcentagem inventada. 100% só aparece com o arquivo efetivamente concluído.
 */
export const ROTULO_ETAPA: Record<EtapaImportacaoIpc, string> = {
  leitura: 'Lendo o documento',
  ocr: 'Lendo as imagens da fatura (OCR)',
  extracao: 'Extraindo os lançamentos',
  gravacao: 'Gravando os dados',
  interpretacao: 'Classificando e incluindo nos totais'
}

export function Barra({ valor, rotulo, testId }: { valor: number | null; rotulo: string; testId: string }) {
  const percentual = valor === null ? null : Math.max(0, Math.min(100, Math.round(valor)))
  return (
    <div
      className={`progresso-barra${percentual === null ? ' progresso-barra--indeterminada' : ''}`}
      role="progressbar"
      aria-label={rotulo}
      aria-valuemin={0}
      aria-valuemax={100}
      {...(percentual === null ? {} : { 'aria-valuenow': percentual })}
      data-testid={testId}
      data-percentual={percentual === null ? 'indeterminado' : percentual}
    >
      <span className="progresso-barra__preenchimento" style={percentual === null ? undefined : { width: `${percentual}%` }} />
    </div>
  )
}

/** Quantos arquivos ainda estão à frente deste na fila (aguardando ou em processamento). */
function aFrente(lista: readonly DocumentoEmFila[], chave: string): number {
  const i = lista.findIndex((d) => d.chave === chave)
  return lista.slice(0, Math.max(0, i)).filter((d) => d.estado === 'aguardando' || d.estado === 'identificando').length
}

export function ProgressoDocumento({ doc, lista }: { doc: DocumentoEmFila; lista: readonly DocumentoEmFila[] }) {
  if (doc.estado === 'aguardando') {
    const n = aFrente(lista, doc.chave)
    return (
      <>
        <span className="documento-estado documento-estado--aguardando" data-testid="documento-estado">
          Aguardando na fila…
        </span>
        <span className="documento-estado__nota" data-testid="documento-aguardando-motivo">
          {n > 0
            ? `O Aureon importa um arquivo por vez, para não misturar os dados. ${n === 1 ? 'Há 1 arquivo' : `Há ${n} arquivos`} na sua frente.`
            : 'É o próximo a ser importado.'}
        </span>
      </>
    )
  }
  if (doc.estado === 'identificando') {
    const p = doc.progresso
    const determinado = p?.total !== undefined && p.total > 0 && p.atual !== undefined
    const rotuloEtapa = p ? ROTULO_ETAPA[p.etapa] : 'Preparando'
    const detalhe = determinado ? ` — ${p!.atual} de ${p!.total}` : ''
    return (
      <>
        <span className="documento-estado documento-estado--processando" data-testid="documento-estado">
          Organizando este documento…
        </span>
        <span className="documento-estado__nota" data-testid="documento-etapa" aria-live="polite">
          {`${rotuloEtapa}${detalhe}`}
        </span>
        <Barra valor={determinado ? (p!.atual! / p!.total!) * 100 : null} rotulo={`Progresso de ${doc.nomeArquivo}`} testId="documento-progresso" />
      </>
    )
  }
  return null
}

export function ProgressoLote({ documentos }: { documentos: readonly DocumentoEmFila[] }) {
  const finalizados = documentos.filter((d) => d.estado === 'concluido' || d.estado === 'nao_processado').length
  const total = documentos.length
  const comAtencao = documentos.filter((d) => d.estado === 'concluido' && d.resultado?.integridade && d.resultado.integridade.nivel !== 'integral').length
  // Recusa já resolvida (o mesmo conteúdo foi importado depois) não conta como "não importado".
  const comErro = documentos.filter((d) => d.estado === 'nao_processado' && !d.resolvidoDepois).length
  const aguardandoDecisao = documentos.filter((d) => d.estado === 'aguardando_ocr').length
  const emAndamento = finalizados + aguardandoDecisao < total
  return (
    <>
      <Barra valor={total === 0 ? null : (finalizados / total) * 100} rotulo="Progresso do lote" testId="progresso-lote" />
      {!emAndamento && (comAtencao > 0 || comErro > 0) && (
        <p className="adicionar-documentos__resumo" data-testid="lote-ressalvas">
          {comAtencao > 0 && `${comAtencao} ${comAtencao === 1 ? 'arquivo precisa' : 'arquivos precisam'} de conferência ou ${comAtencao === 1 ? 'foi importado' : 'foram importados'} parcialmente. `}
          {comErro > 0 && `${comErro} ${comErro === 1 ? 'arquivo não foi importado' : 'arquivos não foram importados'}.`}
        </p>
      )}
    </>
  )
}

const ROTULO_NIVEL: Record<IntegridadeImportacaoIpc['nivel'], string> = {
  integral: 'Importado integralmente',
  parcial: 'Importado parcialmente',
  'exige-conferencia': 'Precisa da sua conferência',
  rejeitado: 'Não importado'
}

const contar = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`

/** Desfecho de integridade do documento (calculado no backend). Em `integral` fica discreto; nos demais é aviso explícito — erro nunca parece sucesso. */
export function IntegridadeDocumento({ integridade }: { integridade: IntegridadeImportacaoIpc }) {
  const linhas = integridade.linhas
  return (
    <div className={`documento-integridade documento-integridade--${integridade.nivel}`} data-testid="documento-integridade" data-nivel={integridade.nivel} role={integridade.nivel === 'integral' ? undefined : 'status'}>
      <span className="documento-integridade__titulo">{ROTULO_NIVEL[integridade.nivel]}</span>
      <span>{integridade.mensagem}</span>
      {linhas && (
        <span className="documento-estado__nota" data-testid="documento-integridade-linhas">
          {[
            contar(linhas.lidas, 'linha lida', 'linhas lidas'),
            contar(linhas.aproveitadas, 'aproveitada', 'aproveitadas'),
            `${contar(linhas.ignoradas, 'ignorada', 'ignoradas')} de propósito (marcadores de saldo)`,
            contar(linhas.rejeitadas, 'rejeitada', 'rejeitadas')
          ].join(' · ')}
        </span>
      )}
    </div>
  )
}
