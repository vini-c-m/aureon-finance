import type { VigenciaSantanderHomeIpc, VigenciaSantanderMesIpc } from '../../../application/ipc-contract'
import { Explicacao } from '../comunicacao/Explicacao'

/**
 * Aviso de vigência dos extratos Santander do mês. O backend decidiu o estado — nenhuma regra financeira
 * aqui e nenhum texto interpretado: só `estado`, `filtroAtivo` e contagens do DTO.
 * - Filtro DESLIGADO: extratos não vigentes ou em conflito continuam somando nos totais.
 * - Filtro ATIVO: só o extrato vigente soma. Sem vigente (conflito, não avaliado, sem escopo) o Santander do mês
 *   fica FORA dos totais, que então NÃO são confirmados — nunca zero, nunca "sem movimentações".
 */
export function VigenciaSantander({ vigencia, testId }: { vigencia: VigenciaSantanderMesIpc; testId: string }) {
  if (vigencia.estado === 'sem-extrato-santander') return null

  const decisoes =
    vigencia.decisoesForaDaVigencia > 0
      ? ` ${vigencia.decisoesForaDaVigencia} ${vigencia.decisoesForaDaVigencia === 1 ? 'correção sua está' : 'correções suas estão'} em extrato que não é o que está em uso e não se perde: fica registrada.`
      : ''
  const naoReconhecidas =
    vigencia.filtroAtivo && vigencia.correcoesNaoReconhecidas > 0
      ? ` ${vigencia.correcoesNaoReconhecidas} ${vigencia.correcoesNaoReconhecidas === 1 ? 'correção sua' : 'correções suas'} em extrato que não vale ainda não foi reconhecida e não entra nos totais: revise em Pendências.`
      : ''

  if (vigencia.filtroAtivo) {
    if (vigencia.versaoProvisoria) {
      return (
        <div className="home__nota" role="status" data-testid={testId} data-estado="provisoria">
          <b>Santander deste mês usa uma versão provisória.</b> Os extratos importados divergem entre si; os totais usam o que cobre mais dias, mas há linhas
          que podem estar erradas. Confirme a versão em Pendências.{decisoes}
          {naoReconhecidas}
        </div>
      )
    }
    if (vigencia.estado === 'indeterminada') {
      return (
        <div className="home__nota" role="status" data-testid={testId} data-estado="indeterminada">
          <b>Não foi possível verificar a versão em uso dos extratos Santander deste mês.</b> Os valores do Santander podem estar fora dos totais abaixo: trate
          Entradas, Saídas, Resultado e Salário identificado como não confirmados.
        </div>
      )
    }
    if (vigencia.estado === 'em-conflito') {
      return (
        <div className="home__nota" role="status" data-testid={testId} data-estado="em-conflito">
          <b>Extratos Santander em conflito neste mês.</b> {vigencia.emConflito} {vigencia.emConflito === 1 ? 'extrato diverge' : 'extratos divergem'} entre si
          e o Aureon não escolheu qual vale. As movimentações do Santander ficam FORA dos totais: Entradas, Saídas, Resultado e Salário identificado não os
          incluem e NÃO são valores confirmados — isto não é zero. Resolva em Pendências.{decisoes}{' '}<Explicacao rotulo="Comparações neste mês" testId={`${testId}-explicacao`}><p>Comparações e destaques, quando aparecem, vêm marcados como parciais.</p></Explicacao>
        </div>
      )
    }
    if (vigencia.estado === 'nao-avaliada') {
      return (
        <div className="home__nota" role="status" data-testid={testId} data-estado="nao-avaliada">
          <b>Ainda não está definido qual extrato Santander vale.</b> {vigencia.naoAvaliados}{' '}
          {vigencia.naoAvaliados === 1 ? 'extrato deste mês não tem' : 'extratos deste mês não têm'} versão em uso avaliada e ficam FORA dos totais: Entradas,
          Saídas, Resultado e Salário identificado não incluem o Santander e NÃO são valores confirmados — isto não é zero.{decisoes}
        </div>
      )
    }
    if (vigencia.naoVigentes === 0 && vigencia.correcoesNaoReconhecidas === 0) return null
    return (
      <div className="home__nota" role="status" data-testid={testId} data-estado="definida">
        {vigencia.naoVigentes > 0 && (
          <>
            <b>Este mês tem mais de um extrato Santander.</b> Só o extrato em uso entra nos totais; {vigencia.naoVigentes}{' '}
            {vigencia.naoVigentes === 1 ? 'extrato (equivalente, contido ou substituído) ficou de fora' : 'extratos (equivalentes, contidos ou substituídos) ficaram de fora'}
            , sem contar o mesmo movimento duas vezes.
          </>
        )}
        {decisoes}
        {naoReconhecidas}
      </div>
    )
  }

  if (vigencia.estado === 'indeterminada') {
    return (
      <div className="home__nota" role="status" data-testid={testId} data-estado="indeterminada">
        <b>Não foi possível verificar a versão em uso dos extratos Santander deste mês.</b> Trate os totais como não confirmados: podem
        incluir o mesmo movimento mais de uma vez.
      </div>
    )
  }
  if (vigencia.estado === 'em-conflito') {
    return (
      <div className="home__nota" role="status" data-testid={testId} data-estado="em-conflito">
        <b>Extratos Santander em conflito neste mês.</b> {vigencia.emConflito} {vigencia.emConflito === 1 ? 'extrato diverge' : 'extratos divergem'} entre si e
        o Aureon não escolheu qual vale. O filtro de versão em uso ainda não está ativo: os valores abaixo somam todos os extratos e NÃO são valores
        confirmados.{decisoes}{' '}<Explicacao rotulo="Comparações neste mês" testId={`${testId}-explicacao`}><p>Comparações e destaques, quando aparecem, vêm marcados como parciais.</p></Explicacao>
      </div>
    )
  }
  if (vigencia.estado === 'nao-avaliada') {
    return (
      <div className="home__nota" role="status" data-testid={testId} data-estado="nao-avaliada">
        <b>Ainda não avaliamos qual extrato Santander vale.</b> {vigencia.naoAvaliados} {vigencia.naoAvaliados === 1 ? 'extrato' : 'extratos'} deste mês.
        Os totais somam todos os extratos e podem contar o mesmo movimento mais de uma vez.{decisoes}
      </div>
    )
  }
  if (!vigencia.totaisIncluemDocumentosNaoVigentes) return null
  return (
    <div className="home__nota" role="status" data-testid={testId} data-estado="definida">
      <b>Este mês tem mais de um extrato Santander.</b> {vigencia.naoVigentes} {vigencia.naoVigentes === 1 ? 'extrato além do que está em uso' : 'extratos além do que está em uso'}{' '}
      (equivalentes, contidos ou substituídos). O filtro de versão em uso ainda não está ativo: os totais somam todos os extratos e podem contar o
      mesmo movimento mais de uma vez.{decisoes}
    </div>
  )
}

/**
 * Aviso da Home (todo o histórico): se QUALQUER mês tiver conflito, escopo não avaliado ou — filtro desligado —
 * extrato não vigente ainda somando ou correção manual fora da vigência, ou se a leitura falhar, os totais da Home
 * NÃO estão confirmados. Com o filtro ativo o Santander desses meses fica fora dos totais (parciais). Só reage ao DTO.
 */
export function VigenciaSantanderHome({ vigencia, testId }: { vigencia: VigenciaSantanderHomeIpc; testId: string }) {
  if (!vigencia.totaisNaoConfirmados) return null
  if (vigencia.versaoProvisoria) {
    return (
      <div className="home__nota" role="status" data-testid={testId} data-estado="provisoria">
        <b>Totais com Santander provisório.</b> Há extratos que divergem entre si; os totais usam o que cobre mais dias. Confirme a versão em Pendências.
      </div>
    )
  }
  const motivo =
    vigencia.estado === 'indeterminada'
      ? 'Não foi possível verificar a versão em uso dos extratos Santander.'
      : vigencia.estado === 'em-conflito'
        ? `${vigencia.emConflito} ${vigencia.emConflito === 1 ? 'extrato Santander está' : 'extratos Santander estão'} em conflito de versão.`
        : vigencia.estado === 'nao-avaliada'
          ? `${vigencia.naoAvaliados} ${vigencia.naoAvaliados === 1 ? 'extrato Santander ainda não teve' : 'extratos Santander ainda não tiveram'} a versão em uso avaliada.`
          : vigencia.filtroAtivo
            ? `${vigencia.correcoesNaoReconhecidas} ${vigencia.correcoesNaoReconhecidas === 1 ? 'correção sua em extrato que não vale ainda não foi reconhecida' : 'correções suas em extrato que não vale ainda não foram reconhecidas'}.`
            : `${vigencia.naoVigentes} ${vigencia.naoVigentes === 1 ? 'extrato Santander além do que está em uso' : 'extratos Santander além do que está em uso'} (equivalentes, contidos ou substituídos).`
  const decisoes =
    vigencia.decisoesForaDaVigencia > 0
      ? ` ${vigencia.decisoesForaDaVigencia} ${vigencia.decisoesForaDaVigencia === 1 ? 'correção sua está' : 'correções suas estão'} em extrato que não é o que está em uso e não se perde: fica registrada.`
      : ''
  const consequencia = vigencia.filtroAtivo
    ? 'O filtro de versão em uso está ativo: só extratos em uso entram nos totais, e o Santander dos meses sem versão em uso definida fica FORA deles — os totais são parciais, não zero. Destaques, quando aparecem, vêm marcados como parciais.'
    : 'O filtro de versão em uso ainda não está ativo: os totais somam todos os extratos e podem contar o mesmo movimento mais de uma vez. Destaques, quando aparecem, vêm marcados como parciais.'
  return (
    <div className="home__nota" role="status" data-testid={testId} data-estado={vigencia.estado}>
      <b>Totais da Home não confirmados.</b> {motivo} {consequencia}
      {decisoes}
    </div>
  )
}

/**
 * Aviso de Movimentações (mês ou histórico). Só existe com o filtro ativo: é nele que as movimentações Santander
 * de um mês sem vigência deixam de ser listadas — e isso nunca pode parecer "não houve movimentações".
 */
export function VigenciaSantanderMovimentacoes({ vigencia, testId }: { vigencia: VigenciaSantanderHomeIpc; testId: string }) {
  if (vigencia.estado === 'indeterminada') {
    return (
      <div className="home__nota" role="status" data-testid={testId} data-estado="indeterminada">
        <b>Não foi possível verificar a versão em uso dos extratos Santander.</b> As movimentações do Santander podem estar fora desta lista.
      </div>
    )
  }
  if (vigencia.versaoProvisoria) {
    return (
      <div className="home__nota" role="status" data-testid={testId} data-estado="provisoria">
        <b>Santander em versão provisória.</b> Há extratos que divergem entre si; a lista usa o que cobre mais dias. Confirme a versão em Pendências.
      </div>
    )
  }
  if (!vigencia.filtroAtivo || !vigencia.totaisSantanderIndeterminados) return null
  const conflito = vigencia.estado === 'em-conflito'
  const n = conflito ? vigencia.emConflito : vigencia.naoAvaliados
  return (
    <div className="home__nota" role="status" data-testid={testId} data-estado={vigencia.estado}>
      <b>Movimentações do Santander fora da lista.</b>{' '}
      {conflito
        ? `${n} ${n === 1 ? 'extrato em conflito de versão' : 'extratos em conflito de versão'}`
        : `${n} ${n === 1 ? 'extrato sem versão em uso definida' : 'extratos sem versão em uso definida'}`}
      : o Aureon não escolheu qual vale, então as movimentações deles não aparecem aqui nem entram nos totais. Isto não significa que não houve
      movimentações. Resolva em Pendências.
    </div>
  )
}
