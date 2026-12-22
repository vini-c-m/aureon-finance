import { useEffect, useState } from 'react'
import type { ResumoEscopoFaturasIpc } from '../../../application/ipc-contract'

/**
 * Aviso do escopo das faturas de cartão ("filtro de vigência
 * Itaú"). Com o filtro DESLIGADO (padrão): só contagens, nenhum filtro, nenhum número muda — texto
 * informativo preservado. Com o filtro LIGADO (modo de teste), o TEXTO declara explicitamente:
 * - falha de verificação → todas as compras Itaú foram excluídas até resolver;
 * - cobertura não confirmada (documento sem escopo/identidade insuficiente em qualquer lugar do Itaú) →
 *   mesmo os grupos aparentemente seguros não têm cobertura confirmada — a frase aparece MESMO SEM nenhum
 *   grupo individualmente excluído, porque o documento órfão pode ser uma reemissão de qualquer grupo;
 * - grupos excluídos por falta de escolha → contados explicitamente.
 * - faturas lidas por OCR com linha confirmada: estão incluídas nos totais; reemissões equivalentes lidas por OCR não são
 *   detectadas automaticamente (nota própria, `${testId}-ocr`, que não é um alerta de pendência).
 * Sem nada a informar, não renderiza. Falha de leitura aparece como erro, nunca como "tudo certo".
 */
export function AvisoEscopoFaturas({ testId, onAtencao }: { testId: string; onAtencao?: (atencao: boolean) => void }) {
  const [resumo, setResumo] = useState<ResumoEscopoFaturasIpc | null>(null)
  useEffect(() => {
    let cancelado = false
    Promise.resolve()
      // A API existe no app real; ambientes de teste sem ela simplesmente não têm o aviso.
      .then(() => window.aureon.faturasEscopo?.resumo())
      .then((r) => {
        if (!cancelado && r) setResumo(r)
      })
      .catch(() => {
        if (!cancelado) setResumo({ estado: 'erro' })
      })
    return () => {
      cancelado = true
    }
  }, [])
  useEffect(() => {
    if (resumo) onAtencao?.(resumo.estado === 'erro' || resumo.requerAtencao)
  }, [resumo, onAtencao])

  if (resumo === null) return null
  if (resumo.estado === 'erro') {
    return (
      <p className="home__nota" data-testid={testId} data-estado="erro">
        Não foi possível verificar a cobertura das faturas de cartão agora. Isso não significa que esteja tudo certo.
      </p>
    )
  }
  const notaOcr =
    resumo.documentosOcrConfirmados > 0 || resumo.ocrForaDosTotais > 0 ? (
      <p className="home__nota" data-testid={`${testId}-ocr`}>
        Compras de fatura Itaú que você confirmou pela leitura assistida estão incluídas nos totais.
        {resumo.ocrForaDosTotais > 0 &&
          ` ${resumo.ocrForaDosTotais} ${resumo.ocrForaDosTotais === 1 ? 'leitura assistida corresponde' : 'leituras assistidas correspondem'} a outra fatura do mesmo vencimento e não ${resumo.ocrForaDosTotais === 1 ? 'foi somada' : 'foram somadas'} de novo (nada foi apagado).`}
      </p>
    ) : null
  if (!resumo.requerAtencao) return notaOcr

  const itens: string[] = []
  if (resumo.semEscopo > 0) itens.push(`${resumo.semEscopo} sem cobertura registrada (importada antes desta verificação ou sem a chave da instalação)`)
  if (resumo.bloqueados > 0) itens.push(`${resumo.bloqueados} com evidência ambígua`)
  if (resumo.identidadeIndeterminada > 0) itens.push(`${resumo.identidadeIndeterminada} sem identidade ou referência comprovadas`)
  if (resumo.emConflito > 0) itens.push(`${resumo.emConflito} em conflito de conteúdo`)
  if (resumo.semDocumentoEscolhido > 0) itens.push(`${resumo.semDocumentoEscolhido} equivalentes ou de conteúdo distinto, sem documento escolhido`)
  if (resumo.correspondenciasOcrPendentes > 0) itens.push(`${resumo.correspondenciasOcrPendentes} lida(s) pela leitura assistida que pode(m) ser a mesma fatura de outra importada, sem prova — ambas continuam somadas até você decidir em Pendências`)

  if (!resumo.filtroItauAtivo) {
    return (
      <>
        <p className="home__nota" data-testid={testId} data-estado="atencao">
          <b>Faturas de cartão com versão em uso não resolvida:</b> {itens.join('; ')}. Aviso informativo: nenhum filtro é aplicado e os números não mudam —
          uma fatura reemitida pode estar somada mais de uma vez.
        </p>
        {notaOcr}
      </>
    )
  }

  if (resumo.falhaVerificacao) {
    return (
      <>
        <p className="home__nota" data-testid={testId} data-estado="falha-verificacao">
          <b>Não foi possível verificar a versão em uso das faturas Itaú.</b> Todas as compras Itaú foram excluídas dos totais até que a verificação seja
          possível novamente — nunca somadas como se fossem confirmadas.
        </p>
      </>
    )
  }

  const partesFiltro: string[] = []
  if (!resumo.coberturaGlobalConfirmada) {
    partesFiltro.push(
      'Os totais de faturas Itaú são PARCIAIS: há documento(s) sem identidade suficiente que podem representar reemissões não detectadas — mesmo os grupos abaixo não têm cobertura confirmada'
    )
  }
  if (resumo.gruposExcluidos > 0) {
    partesFiltro.push(`${resumo.gruposExcluidos} grupo(s) de fatura Itaú excluído(s) dos totais por falta de escolha aplicável (${resumo.gruposSeguros} grupo(s) seguro(s))`)
  }

  return (
    <>
      <p className="home__nota" data-testid={testId} data-estado="atencao">
        <b>Faturas de cartão com versão em uso não resolvida:</b> {itens.join('; ')}.{' '}
        {partesFiltro.length > 0 ? (
          <>
            <b>Filtro de versão em uso Itaú ATIVO:</b> {partesFiltro.join('; ')}.
          </>
        ) : (
          'Aviso informativo: nenhum filtro C6 é aplicado e os números C6 não mudam.'
        )}
      </p>
      {notaOcr}
    </>
  )
}
