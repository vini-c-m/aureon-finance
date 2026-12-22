import { useState } from 'react'
import type { CorrespondenciaOcrIpc, EscolhaCorrespondenciaOcrIpc, ResultadoFaturaItauIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'

/**
 * Decisão humana sobre uma fatura Itaú lida por leitura assistida que corresponde a outra fatura do MESMO vencimento (correção P0 de
 * dupla contabilização). O backend decide o estado e a prova; aqui só se apresenta e se devolve a
 * escolha com a impressão opaca do estado. Nada de cartão, hash ou conteúdo de lançamento na tela. Nenhuma fatura é apagada: a que sai
 * dos totais continua guardada, com suas correções.
 */

const EXPLICACAO: Record<CorrespondenciaOcrIpc['motivo'], string> = {
  'prova-completa': 'Todos os lançamentos confirmados da leitura assistida estão na outra fatura do mesmo vencimento e os totais são iguais: é a mesma fatura. A leitura assistida não é somada de novo.',
  'prova-por-linhas': 'Todos os lançamentos confirmados da leitura assistida (mesma data, valor e estabelecimento) estão na outra fatura do mesmo vencimento: é a mesma fatura. A leitura assistida não é somada de novo.',
  'corroboracao-insuficiente': 'Os lançamentos confirmados coincidem com a outra fatura, mas são poucos e os totais não conferem. Sem mais evidência não há prova de que seja a mesma fatura.',
  'linhas-sem-correspondencia': 'Os totais são iguais, mas os lançamentos não coincidem. Pode ser outra fatura com o mesmo valor: o Aureon não assume que seja a mesma.',
  'correspondencia-parcial': 'Só parte dos lançamentos confirmados coincide com a outra fatura. O Aureon não assume que seja a mesma fatura.',
  'dois-ocr': 'Duas leituras assistidas do mesmo vencimento parecem se corresponder. Nenhuma é fonte estruturada: o Aureon não escolhe qual vale.'
}

function dataBr(iso: string): string {
  const [a, m, d] = iso.split('-')
  return `${d}/${m}/${a}`
}

function formatarImportacao(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR')
}

interface Props {
  c: CorrespondenciaOcrIpc
  mascarar: (v: string) => string
  ocupado: boolean
  mensagem: { texto: string; revisao: boolean } | undefined
  executar: (chamada: () => Promise<ResultadoFaturaItauIpc>) => void
}

export function CorrespondenciaOcrCard({ c, mascarar, ocupado, mensagem, executar }: Props) {
  const [escolha, setEscolha] = useState<EscolhaCorrespondenciaOcrIpc | ''>('')
  const [reconhecido, setReconhecido] = useState(false)
  const [confirmandoRevogacao, setConfirmandoRevogacao] = useState(false)
  const doisOcr = c.documentoPar.origem === 'ocr'
  const rotuloOcr = doisOcr ? 'a primeira leitura assistida' : 'a leitura assistida'
  const rotuloPar = doisOcr ? 'a segunda leitura assistida' : 'a fatura em PDF'
  const correcoesInativas = escolha === 'contar-ocr' ? c.documentoPar.correcoesManuais : escolha === 'contar-par' ? c.documentoOcr.correcoesManuais : 0
  const podeConfirmar = escolha !== '' && (correcoesInativas === 0 || reconhecido) && !ocupado
  const opcoes: { valor: EscolhaCorrespondenciaOcrIpc; texto: string }[] = [
    { valor: 'contar-par', texto: `Somar só ${rotuloPar} (${rotuloOcr} sai dos totais)` },
    { valor: 'contar-ocr', texto: `Somar só ${rotuloOcr} (${rotuloPar} sai dos totais)` },
    { valor: 'contar-ambos', texto: 'Somar as duas: são faturas diferentes' }
  ]
  const descrever = (d: CorrespondenciaOcrIpc['documentoOcr'], rotulo: string) => (
    <li className="pend-evidencia" data-testid={`correspondencia-doc-${c.correspondencia}-${rotulo === 'Leitura assistida' || rotulo === 'Primeira leitura assistida' ? 'a' : 'b'}`}>
      <span>
        <b>{rotulo}</b> · {d.nomeArquivo ?? 'arquivo sem nome registrado'} · importada em {formatarImportacao(d.importadoEm)} · {d.lancamentos} lançamentos · total {mascarar(formatarMoedaExibicao(d.total))}
        {d.correcoesManuais > 0 && ` · ${d.correcoesManuais} ${d.correcoesManuais === 1 ? 'correção sua' : 'correções suas'}`}
        {d.foraDosTotais && ' · fora dos totais'}
      </span>
    </li>
  )
  return (
    <li className="pend-decisao" data-testid={`correspondencia-${c.correspondencia}`} data-estado={c.estado}>
      <div className="pend-decisao__topo">
        <h3>Fatura Itaú lida por leitura assistida — vencimento declarado {dataBr(c.vencimento)}</h3>
        <p className="pend-decisao__resumo" data-testid={`correspondencia-resumo-${c.correspondencia}`}>
          {c.estado === 'decidida' ? 'Sua escolha está registrada.' : EXPLICACAO[c.motivo]}
          {c.estado === 'pendente' && ' Enquanto você não decidir, as duas continuam somadas nos totais.'}
          {` (${c.linhasCasadas} de ${c.linhasConfirmadas} lançamentos confirmados coincidem${c.linhasFracas > 0 ? `, mais ${c.linhasFracas} só em data e valor` : ''}; totais ${c.totalIgual ? 'iguais' : 'não conferem'}.)`}
        </p>
        {c.decisaoInvalidadaPorMudanca && (
          <p className="alerta alerta--erro" role="status" data-testid={`correspondencia-revisao-${c.correspondencia}`}>
            O conteúdo das faturas mudou depois da sua escolha anterior. Ela não vale mais e não foi reaplicada: revise e escolha de novo.
          </p>
        )}
        {mensagem?.texto && (
          <p className="alerta alerta--erro" role="alert" data-testid={`correspondencia-mensagem-${c.correspondencia}`}>
            {mensagem.texto}
            {mensagem.revisao && ' Reveja os dados atualizados abaixo antes de confirmar.'}
          </p>
        )}
      </div>
      <div className="pend-decisao__evidencia">
        <ul className="pend-evidencias">
          {descrever(c.documentoOcr, doisOcr ? 'Primeira leitura assistida' : 'Leitura assistida')}
          {descrever(c.documentoPar, doisOcr ? 'Segunda leitura assistida' : 'Fatura em PDF')}
        </ul>
      </div>
      <div className="pend-decisao__acao">
        {c.decisaoAtiva && (
          <div className="pend-registrada" data-testid={`correspondencia-decisao-${c.correspondencia}`}>
            <p>Escolha registrada: {opcoes.find((o) => o.valor === c.decisaoAtiva!.escolha)?.texto.toLowerCase()}. Nada é apagado.</p>
            {!confirmandoRevogacao ? (
              <button type="button" className="botao-secundario" data-testid={`correspondencia-revogar-${c.correspondencia}`} disabled={ocupado} onClick={() => setConfirmandoRevogacao(true)}>
                Revogar escolha
              </button>
            ) : (
              <p>
                Revogar volta esta correspondência ao estado anterior; nada é apagado.{' '}
                <button
                  type="button"
                  className="botao-primario"
                  data-testid={`correspondencia-confirmar-revogacao-${c.correspondencia}`}
                  disabled={ocupado}
                  onClick={() => {
                    setConfirmandoRevogacao(false)
                    executar(() => window.aureon.faturasItau.revogarCorrespondenciaOcr({ correspondencia: c.correspondencia, decisao: c.decisaoAtiva!.id }))
                  }}
                >
                  Confirmar revogação
                </button>{' '}
                <button type="button" className="botao-secundario" onClick={() => setConfirmandoRevogacao(false)}>
                  Cancelar
                </button>
              </p>
            )}
          </div>
        )}
        <fieldset className="pend-escolha" disabled={ocupado} data-testid={`correspondencia-escolha-${c.correspondencia}`}>
          <legend>{c.decisaoAtiva ? 'Alterar a escolha' : c.estado === 'equivalente-automatica' ? 'Corrigir se não for a mesma fatura' : 'Qual fatura vale?'}</legend>
          {opcoes.map((o) => (
            <label key={o.valor} className={`pend-opcao${escolha === o.valor ? ' pend-opcao--sel' : ''}`}>
              <input
                type="radio"
                name={`correspondencia-${c.correspondencia}`}
                data-testid={`correspondencia-opcao-${c.correspondencia}-${o.valor}`}
                checked={escolha === o.valor}
                onChange={() => {
                  setEscolha(o.valor)
                  setReconhecido(false)
                }}
              />{' '}
              <span>{o.texto}</span>
            </label>
          ))}
          {escolha !== '' && (
            <div>
              <p>Nada é apagado nem copiado entre lançamentos: a fatura que sai dos totais continua guardada.</p>
              {correcoesInativas > 0 && (
                <label>
                  <input type="checkbox" data-testid={`correspondencia-reconhecimento-${c.correspondencia}`} checked={reconhecido} onChange={(ev) => setReconhecido(ev.target.checked)} /> Entendo que{' '}
                  {correcoesInativas === 1 ? 'a correção minha nela fica inativa' : `as ${correcoesInativas} correções minhas nela ficam inativas`}.
                </label>
              )}
              <button
                type="button"
                className="botao-primario"
                data-testid={`correspondencia-confirmar-${c.correspondencia}`}
                disabled={!podeConfirmar}
                onClick={() => {
                  const e = escolha
                  setEscolha('')
                  setReconhecido(false)
                  executar(() => window.aureon.faturasItau.decidirCorrespondenciaOcr({ correspondencia: c.correspondencia, impressao: c.impressao, escolha: e, correcoesReconhecidas: correcoesInativas }))
                }}
              >
                Confirmar escolha
              </button>
            </div>
          )}
        </fieldset>
      </div>
    </li>
  )
}
