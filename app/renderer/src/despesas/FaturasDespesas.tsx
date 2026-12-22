import { Fragment, useCallback, useEffect, useState } from 'react'
import { avisarPendenciasMudaram } from '../home/useDecisoesPendentes'
import type { DocumentoHistoricoIpc, ExclusaoDocumentoItemIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { formatarRangePeriodo } from '../format'
import { ExcluirFatura, ExclusoesDeFatura } from './ExcluirFatura'
import { RevisarFatura } from './RevisarFatura'

/**
 * A fatura pertence ao mês da sua COMPETÊNCIA (vencimento impresso ou mês declarado), nunca ao intervalo das datas de compra (parcelas antigas
 * alargavam o intervalo e a fatura aparecia em vários meses). Sem competência definida: nunca entra num mês — vai para a seção própria.
 */
/** Nome de arquivo que quebra só em pontos naturais (_ e -) quando a coluna aperta; o texto continua o mesmo. */
function NomeArquivo({ nome }: { nome: string }) {
  return <>{nome.split(/(?<=[_-])/).map((parte, k) => <Fragment key={k}>{k > 0 && <wbr />}{parte}</Fragment>)}</>
}

export function faturaDoMes(d: DocumentoHistoricoIpc, mes: PeriodoIpc | null): boolean {
  if (!mes) return true
  const c = d.competencia
  if (!c) return false
  return c.periodo.ano === mes.ano && c.periodo.mes === mes.mes
}
const semCompetencia = (d: DocumentoHistoricoIpc) => !d.competencia
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
/** "abr/2026 · venc. 15/04" — o mês que manda e, quando lido, o vencimento. */
export function rotuloCompetencia(c: NonNullable<DocumentoHistoricoIpc['competencia']>, origemDoMes?: 'identificada-pelo-xp' | 'pessoa'): string {
  const mes = `${MESES[c.periodo.mes - 1]}/${c.periodo.ano}`
  if (c.base === 'vencimento' && c.vencimento) return `${mes} · venc. ${c.vencimento.slice(8, 10)}/${c.vencimento.slice(5, 7)}`
  // "informado por você" só quando a pessoa realmente informou; o mês que o Aureon identificou pela posição XP do mesmo titular diz isso.
  if (c.base === 'declarada') return `${mes} · ${origemDoMes === 'identificada-pelo-xp' ? 'mês identificado pelo Aureon' : 'informado por você'}`
  return mes
}

/**
 * Faturas importadas (agora em tabela): por fatura, revisar/corrigir as classificações (individual ou em lote, com prévia e desfazer) e excluir (para importar de novo
 * ou remover do aplicativo). Reaproveita o histórico de documentos e as decisões existentes; nenhuma lógica financeira aqui. Em Documentos mostra todas; na gaveta de Despesas
 * (`mes` informado), as do mês mais as sem mês declarado, que nunca somem por não pertencerem a um mês.
 */
export function FaturasDespesas({ onAlterou, mes, recarregarEm }: { onAlterou?: () => void; mes?: PeriodoIpc | null; recarregarEm?: unknown }) {
  const [docs, setDocs] = useState<DocumentoHistoricoIpc[] | null>(null)
  const [exclusoes, setExclusoes] = useState<ExclusaoDocumentoItemIpc[]>([])
  const [revisando, setRevisando] = useState<DocumentoHistoricoIpc | null>(null)
  const [excluindo, setExcluindo] = useState<DocumentoHistoricoIpc | null>(null)
  const [mensagem, setMensagem] = useState<string | null>(null)

  // Falha de leitura nunca vira "nenhuma fatura importada"; a última lista lida é preservada e declarada como não atualizada.
  const [erroLeitura, setErroLeitura] = useState(false)
  const carregar = useCallback(async () => {
    try {
      setDocs((await window.aureon.documentos.listarOrganizados()).filter((d) => d.excluivel === true))
      setExclusoes(await window.aureon.exclusaoDocumento.listar())
      setErroLeitura(false)
    } catch {
      setErroLeitura(true)
    }
  }, [])
  useEffect(() => { void carregar() }, [carregar, recarregarEm])

  async function reverter(id: number) {
    const r = await window.aureon.exclusaoDocumento.reverter(id)
    setMensagem(r.resultado === 'revertida' ? `Exclusão desfeita: ${r.restauradas} lançamentos voltaram a contar. Decisões de versão em uso e ligações de pagamento invalidadas pela exclusão precisam ser refeitas, se você usava.` : 'Não foi possível desfazer: esta fatura já foi importada de novo ou a exclusão não é reversível.')
    await carregar()
    avisarPendenciasMudaram()
    onAlterou?.()
  }

  const avisoErro = erroLeitura && (
    <p role="alert" data-testid="faturas-erro">
      {docs === null ? 'Não foi possível carregar as faturas importadas.' : 'Não foi possível atualizar as faturas importadas; a lista abaixo é a última leitura.'}{' '}
      <button type="button" onClick={() => void carregar()}>Tentar novamente</button>
    </p>
  )
  if (docs === null) return avisoErro || null
  if (docs.length === 0 && exclusoes.length === 0 && !erroLeitura) return null
  const visiveis = mes === undefined ? docs : docs.filter((d) => faturaDoMes(d, mes))
  // Na gaveta do mês, as faturas sem competência ficam numa seção própria (nunca "dentro" do mês)
  const semMes = mes === undefined ? [] : docs.filter(semCompetencia)
  return (
    <section className="desp-faturas" aria-label="Faturas importadas" data-testid="faturas-despesas" data-navegacao-rapida-bloqueada={revisando !== null || excluindo !== null}>
      {mes === undefined && <h2>Faturas importadas</h2>}
      {avisoErro}
      <p className="home__nota">Corrija as classificações de uma fatura ou exclua uma fatura importada por engano, sem mexer nas outras.</p>
      {mensagem && <p className="alerta alerta--ok" role="status" data-testid="faturas-mensagem">{mensagem}</p>}
      {visiveis.length === 0 ? (
        <p className="home__nota" data-testid="faturas-vazio-mes">Nenhuma fatura importada para este mês.</p>
      ) : (
        <div className="tabela-rolavel">
          <table className="tabela-faturas" data-testid="faturas-tabela">
            <thead>
              <tr>
                <th scope="col">Arquivo</th>
                <th scope="col">Tipo</th>
                <th scope="col">Mês</th>
                <th scope="col" className="tabela-faturas__num">Compras</th>
                <th scope="col"><span className="sr-only">Ações</span></th>
              </tr>
            </thead>
            <tbody>
              {visiveis.map((d) => (
                <tr key={d.documentoFisicoId} data-testid="fatura-item">
                  <th scope="row" className="documento-nome"><NomeArquivo nome={d.nomeArquivoOriginal ?? d.formato} /></th>
                  <td>{d.formato}</td>
                  <td data-testid="fatura-competencia">
                    {d.competencia ? rotuloCompetencia(d.competencia) : <span className="tag-sem-mes" data-testid="fatura-sem-mes">sem mês definido</span>}
                    {d.periodo && (!d.competencia || d.periodo.inicio.ano !== d.periodo.fim.ano || d.periodo.inicio.mes !== d.periodo.fim.mes) && (
                      <span className="tabela-faturas__nota" data-testid="fatura-periodo-movimentos"> · compras de {formatarRangePeriodo(d.periodo)}</span>
                    )}
                  </td>
                  <td className="tabela-faturas__num" data-testid="fatura-compras">
                    {d.comprasFatura ? d.comprasFatura.compras : d.quantidadeMovimentacoes}
                    {d.comprasFatura && d.comprasFatura.creditos > 0 && <span className="tabela-faturas__nota"> +{d.comprasFatura.creditos} {d.comprasFatura.creditos === 1 ? 'crédito' : 'créditos'}</span>}
                  </td>
                  <td className="tabela-faturas__acoes">
                    <button type="button" className="botao-secundario" onClick={() => { setExcluindo(null); setRevisando(d) }} data-testid="fatura-revisar">Revisar classificações</button>{' '}
                    <button type="button" className="botao-secundario" onClick={() => { setRevisando(null); setExcluindo(d) }} data-testid="fatura-excluir">Excluir fatura…</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {semMes.length > 0 && (
        <div className="desp-faturas__sem-mes" data-testid="faturas-sem-competencia">
          <h3>Sem mês definido — decida o mês</h3>
          <ul>
            {semMes.map((d) => (
              <li key={d.documentoFisicoId} data-testid="fatura-sem-competencia-item">
                <span className="documento-nome"><NomeArquivo nome={d.nomeArquivoOriginal ?? d.formato} /></span> · {d.formato}{' '}
                <button type="button" className="botao-secundario" onClick={() => { setExcluindo(null); setRevisando(d) }} data-testid="fatura-sem-competencia-revisar">Revisar classificações</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {revisando && <RevisarFatura documentoFisicoId={revisando.documentoFisicoId} documentoRef={revisando.documentoRef ?? ''} nomeArquivo={revisando.nomeArquivoOriginal} onFechar={() => setRevisando(null)} onAlterou={() => { void carregar(); onAlterou?.() }} />}
      {excluindo && <ExcluirFatura documentoFisicoId={excluindo.documentoFisicoId} nomeArquivo={excluindo.nomeArquivoOriginal} onFechar={() => setExcluindo(null)} onExcluida={() => { void carregar(); onAlterou?.() }} />}
      <ExclusoesDeFatura itens={exclusoes} onReverter={(id) => void reverter(id)} />
    </section>
  )
}

/** Quantas faturas aparecem para o mês (mesma regra da tabela): usada no atalho "Faturas do mês (N)". */
export async function contarFaturasDoMes(mes: PeriodoIpc | null): Promise<number> {
  const docs = (await window.aureon.documentos.listarOrganizados()).filter((d) => d.excluivel === true)
  return docs.filter((d) => faturaDoMes(d, mes)).length
}
