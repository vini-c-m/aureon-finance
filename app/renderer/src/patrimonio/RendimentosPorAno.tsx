import { AvisoSuspensaoBtg } from '../AvisoSuspensaoBtg'
import { useEffect, useState } from 'react'
import type { GrupoRendaIpc, MesProventosIpc, RendasAnuaisIpc, TipoRendaAnualIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao, humanizarGrupoRenda, humanizarNaturezaRenda } from '../format'
import { useValoresOcultos } from '../privacidade'
import { VerDetalhes } from './VerDetalhes'

/**
 * Rendimentos por tipo e por ano. O renderer só apresenta o DTO: valores, estados e MOTIVOS
 * das limitações vêm prontos do backend. Proventos recebidos e Resultado Realizado são leituras separadas e nunca se somam; onde a
 * regra ou a fonte não existe (Aluguel, mapeamento de Opções/Ações Brasil, Internacionais, Cripto) a tela mostra o motivo, nunca um valor.
 */
type Estado = { tipo: 'carregando' } | { tipo: 'erro' } | { tipo: 'pronto'; dados: RendasAnuaisIpc }

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
const ROTULO_ESTADO: Record<TipoRendaAnualIpc['estado'], string> = {
  disponivel: 'Disponível',
  parcial: 'Parcial',
  indisponivel: 'Indisponível',
  bloqueado: 'Bloqueado — método pendente',
  'mapeamento-pendente': 'Mapeamento pendente',
  'sem-fonte': 'Sem fonte de dados'
}
/** Estados com motivo fixo por natureza (1:1 com o enum): frase curta visível; o texto completo do backend fica no expansível. */
const FRASE_CURTA_ESTADO: Partial<Record<TipoRendaAnualIpc['estado'], string>> = {
  bloqueado: 'Cálculo ainda não liberado.',
  'mapeamento-pendente': 'Falta definir quais operações entram.',
  'sem-fonte': 'Nenhum documento deste tipo é lido ainda.'
}
const ESTADOS_COM_ATENCAO: ReadonlySet<TipoRendaAnualIpc['estado']> = new Set(['parcial', 'bloqueado', 'mapeamento-pendente'])
const ROTULO_MES: Record<MesProventosIpc['estado'], string> = { 'com-renda': '', 'zero-legitimo': 'sem crédito (mês coberto)', 'sem-cobertura': 'sem extrato que cubra o mês' }
/** Colunas da tabela mensal. Os dois primeiros grupos sempre aparecem; "Rendimentos de ações" só no ano em que há crédito, como na tabela de tipos. */
const COLUNAS_DO_MES: ReadonlyArray<{ grupo: GrupoRendaIpc; rotulo: string; sempre: boolean }> = [
  { grupo: 'Dividendos', rotulo: 'Dividendos (inclui JCP)', sempre: true },
  { grupo: 'RendimentosFii', rotulo: 'Rendimentos FIIs', sempre: true },
  { grupo: 'RendimentosAcoes', rotulo: humanizarGrupoRenda('RendimentosAcoes'), sempre: false }
]
/** JCP aparece pela sigla nesta linha compacta; as demais naturezas usam o rótulo canônico. */
/**
 * Régua dos 12 meses do ano: cada mês com o estado de cobertura que o contrato traz (completa, parcial, nenhuma). Só é desenhada se o
 * contrato trouxer os 12 meses e a contagem de meses completos bater com `mesesComCoberturaCompleta` — nunca se preenche um mês por suposição.
 */
function ReguaMeses({ meses, completos }: { meses: ReadonlyArray<MesProventosIpc>; completos: number }) {
  const ordenados = [...meses].sort((a, b) => a.mes - b.mes)
  if (ordenados.length !== 12 || ordenados.some((m, i) => m.mes !== i + 1)) return null
  if (ordenados.filter((m) => m.cobertura.estado === 'completa').length !== completos) return null
  const rotulo = { completa: 'mês inteiro coberto', parcial: 'cobertura parcial', nenhuma: 'sem extrato' } as const
  return (
    <div className="rendimentos-ano__regua" data-testid="rendimentos-ano-regua">
      <ol className="rendimentos-ano__regua-meses" aria-hidden="true">
        {ordenados.map((m) => (
          <li key={m.mes} className={`rendimentos-ano__regua-mes rendimentos-ano__regua-mes--${m.cobertura.estado}`} title={`${MESES[m.mes - 1]}: ${rotulo[m.cobertura.estado]}`}>
            <span className="rendimentos-ano__regua-cel" />
            <span className="rendimentos-ano__regua-rot">{MESES[m.mes - 1]}</span>
          </li>
        ))}
      </ol>
      <span className="rendimentos-ano__regua-leg">
        <span>
          Extratos cobrem o mês inteiro em <b>{completos} de 12</b> meses
        </span>
        <span className="rendimentos-ano__regua-chaves" aria-hidden="true">
          <span><i className="rendimentos-ano__regua-chave rendimentos-ano__regua-mes--completa" /> inteiro</span>
          <span><i className="rendimentos-ano__regua-chave rendimentos-ano__regua-mes--parcial" /> parcial</span>
          <span><i className="rendimentos-ano__regua-chave rendimentos-ano__regua-mes--nenhuma" /> sem extrato</span>
        </span>
      </span>
    </div>
  )
}

const rotuloDaNatureza = (natureza: string) => (natureza === 'JurosSobreCapital' ? 'JCP' : humanizarNaturezaRenda(natureza))

/** `recarga`: contador da tela de Patrimônio (competência declarada) — relê os rendimentos sem voltar a "carregando". */
export function RendimentosPorAno({ recarga = 0 }: { recarga?: number } = {}) {
  const { mascarar } = useValoresOcultos()
  const [estado, setEstado] = useState<Estado>({ tipo: 'carregando' })
  const [ano, setAno] = useState<number | null>(null)

  useEffect(() => {
    let cancelado = false
    setEstado((e) => (e.tipo === 'pronto' ? e : { tipo: 'carregando' }))
    Promise.resolve()
      .then(() => window.aureon.rendasAnuais.obter(ano))
      .then((dados) => !cancelado && setEstado({ tipo: 'pronto', dados }))
      .catch(() => !cancelado && setEstado({ tipo: 'erro' }))
    return () => {
      cancelado = true
    }
  }, [ano, recarga])

  const cab = (
    <div className="resultado-realizado__cab">
      <h2>Rendimentos por tipo e por ano</h2>
    </div>
  )

  if (estado.tipo === 'carregando') {
    return (
      <section className="card rendimentos-ano" data-testid="rendimentos-ano">
        {cab}
        <p data-testid="rendimentos-ano-carregando">Carregando rendimentos…</p>
      </section>
    )
  }
  if (estado.tipo === 'erro') {
    return (
      <section className="card rendimentos-ano" data-testid="rendimentos-ano">
        {cab}
        <p className="estado-vazio__texto" role="status" data-testid="rendimentos-ano-erro">
          Não foi possível carregar os rendimentos do ano. Isso não significa que não tenha havido rendimentos.
        </p>
      </section>
    )
  }

  const d = estado.dados
  const dinheiro = (v: string) => mascarar(formatarMoedaExibicao(v))
  const proventosDoAno = d.proventos.estado === 'disponivel' ? d.proventos : null
  const colunasDoMes = COLUNAS_DO_MES.filter((c) => c.sempre || proventosDoAno?.porGrupo.some((g) => g.grupo === c.grupo))
  // Total por grupo: o MESMO valor da tabela de tipos (vindo do backend); o renderer não soma.
  const totalDoTipo = (grupo: GrupoRendaIpc) => {
    const total = d.tipos.find((t) => t.tipo === grupo)?.total ?? null
    return total === null ? '—' : dinheiro(total)
  }

  return (
    <section className="card rendimentos-ano" data-testid="rendimentos-ano">
      {cab}
      <p className="patrimonio__nota-compacta" data-testid="rendimentos-ano-nota">
        Proventos recebidos e Resultado Realizado são leituras diferentes e <b>não se somam</b>.
      </p>
      {d.anosDisponiveis.length > 0 && (
        <div className="pat-pos__grupo" role="group" aria-label="Ano dos rendimentos">
          {d.anosDisponiveis.map((a) => (
            <button key={a} type="button" className="selecao-direta" aria-pressed={a === d.ano} data-testid={`rendimentos-ano-${a}`} onClick={() => setAno(a)}>
              {a}
            </button>
          ))}
        </div>
      )}
      {/* Régua do ano selecionado logo abaixo da escolha do ano. */}
      {d.proventos.estado === 'disponivel' && <ReguaMeses meses={d.proventos.meses} completos={d.proventos.mesesComCoberturaCompleta} />}
      {d.ano === null && (
        <p className="estado-vazio__texto" data-testid="rendimentos-ano-sem-ano">
          Nenhum provento ou operação encerrada com data foi importado ainda.
        </p>
      )}

      <AvisoSuspensaoBtg cobertura={d.coberturaBtg} />
      <table className="ver-detalhes__tabela" data-testid="rendimentos-ano-tipos">
        <caption className="patrimonio__nota-compacta">Os {d.tipos.length} tipos de renda{d.ano !== null ? ` em ${d.ano}` : ''}</caption>
        <thead>
          <tr>
            <th scope="col">Tipo</th>
            <th scope="col">Situação</th>
            <th scope="col">Total</th>
          </tr>
        </thead>
        <tbody>
          {d.tipos.map((t) => {
            const fraseCurta = FRASE_CURTA_ESTADO[t.estado]
            return (
              <tr key={t.tipo} data-testid={`rendimentos-ano-tipo-${t.tipo}`}>
                <td>
                  <b className="rendimentos-ano__tipo">{t.rotulo}</b>
                  {fraseCurta ? (
                    <span className="rendimentos-ano__motivo" data-testid={`rendimentos-ano-tipo-${t.tipo}-resumo`}>
                      {fraseCurta}
                    </span>
                  ) : (
                    t.motivo && (
                      <span className="rendimentos-ano__motivo" data-testid={`rendimentos-ano-tipo-${t.tipo}-motivo`}>
                        {t.motivo}
                      </span>
                    )
                  )}
                </td>
                <td data-testid={`rendimentos-ano-tipo-${t.tipo}-estado`}>
                  <span className={`selo-situacao${ESTADOS_COM_ATENCAO.has(t.estado) ? ' selo-situacao--atencao' : ''}`}>{ROTULO_ESTADO[t.estado]}</span>
                </td>
                <td data-testid={`rendimentos-ano-tipo-${t.tipo}-total`}>{t.total === null ? '—' : dinheiro(t.total)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>

      {d.tipos.some((t) => t.origem || (FRASE_CURTA_ESTADO[t.estado] && t.motivo)) && (
        <details className="pat-fontes__det rendimentos-ano__det" data-testid="rendimentos-ano-explicacao">
          <summary>Ver explicação de cada tipo</summary>
          <div className="rendimentos-ano__det-corpo">
            {d.tipos
              .filter((t) => t.origem || (FRASE_CURTA_ESTADO[t.estado] && t.motivo))
              .map((t) => (
                <p key={t.tipo} className="patrimonio__nota-compacta">
                  <b>{t.rotulo}</b>
                  {t.origem && <> · {t.origem}.</>}
                  {FRASE_CURTA_ESTADO[t.estado] && t.motivo && (
                    <>
                      {' '}
                      <span data-testid={`rendimentos-ano-tipo-${t.tipo}-motivo`}>{t.motivo}</span>
                    </>
                  )}
                </p>
              ))}
          </div>
        </details>
      )}

      <VerDetalhes testId="rendimentos-ano-detalhes">
        <h3>Proventos recebidos, mês a mês</h3>
        {d.proventos.estado === 'identidade-bloqueada' && <p data-testid="rendimentos-ano-proventos-bloqueado">A identidade da conta do extrato está bloqueada; os proventos não são exibidos.</p>}
        {d.proventos.estado === 'ausente' && (
          <p data-testid="rendimentos-ano-proventos-ausente">
            {d.proventos.conflitoVigencia
              ? 'Recebemos versões do extrato BTG deste ano que não batem (em conflito de versão): os proventos delas não são somados até você escolher qual usar, em Pendências.'
              : d.proventos.coberturaInsuficiente
                ? `Há extrato(s) da Conta Corrente BTG neste ano, mas nenhum mês está coberto para todas as ${d.proventos.coberturaInsuficiente.contasConhecidas} contas conhecidas. O Aureon não afirma nada sobre o ano: isso não significa que não houve proventos. Importe os extratos das contas que faltam.`
                : 'Nenhum extrato em uso da Conta Corrente BTG cobre este ano.'}
          </p>
        )}
        {d.proventos.estado === 'disponivel' && (
          <>
            <p className="patrimonio__nota-compacta" data-testid="rendimentos-ano-cobertura">
              Extratos cobrem o mês inteiro em {d.proventos.mesesComCoberturaCompleta} de 12 meses.{' '}
              {d.proventos.anoCompleto ? 'Ano completo.' : 'Ano incompleto: o total é a soma dos créditos identificados, não o total do ano.'}
              {d.proventos.meses.some((m) => m.cobertura.conflitoVigencia) && (
                <strong data-testid="rendimentos-ano-conflito-vigencia"> Há versões do extrato BTG deste ano em conflito de versão (não somadas): escolha qual usar em Pendências.</strong>
              )}
              {d.proventos.processamentoDesatualizado && ' Há documentos lidos por uma versão anterior do aplicativo; reapresente-os para atualizar.'}
            </p>
            <table className="ver-detalhes__tabela rendimentos-ano__meses" data-testid="rendimentos-ano-meses">
              <thead>
                <tr>
                  <th scope="col">Mês</th>
                  {colunasDoMes.map((c) => (
                    <th key={c.grupo} scope="col">{c.rotulo}</th>
                  ))}
                  <th scope="col">Total</th>
                  <th scope="col">Situação</th>
                </tr>
              </thead>
              <tbody>
                {d.proventos.meses.map((m) => {
                  const valor = (g: GrupoRendaIpc) =>
                    m.estado === 'sem-cobertura' || m.porGrupo.find(x => x.grupo === g)?.total === null ? '—' : dinheiro(m.porGrupo.find((x) => x.grupo === g)?.total ?? '0.00')
                  return (
                    <tr key={m.mes} data-testid={`rendimentos-ano-mes-${m.mes}`}>
                      <td>{MESES[m.mes - 1]}</td>
                      {colunasDoMes.map((c) => (
                        <td key={c.grupo} data-testid={`rendimentos-ano-mes-${m.mes}-${c.grupo}`}>{valor(c.grupo)}</td>
                      ))}
                      <td data-testid={`rendimentos-ano-mes-${m.mes}-total`}>{m.total === null ? '—' : dinheiro(m.total)}</td>
                      <td>{ROTULO_MES[m.estado]}</td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" data-testid="rendimentos-ano-meses-total-rotulo">{d.proventos.anoCompleto ? 'Total do ano' : 'Soma identificada'}</th>
                  {colunasDoMes.map((c) => (
                    <td key={c.grupo} data-testid={`rendimentos-ano-meses-total-${c.grupo}`}>{totalDoTipo(c.grupo)}</td>
                  ))}
                  <td data-testid="rendimentos-ano-meses-total">{dinheiro(d.proventos.total)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
            <table className="ver-detalhes__tabela" data-testid="rendimentos-ano-ativos">
              <caption className="patrimonio__nota-compacta">Por ativo no ano (ticker ou identificação textual da fonte)</caption>
              <thead>
                <tr>
                  <th scope="col">Ativo</th>
                  <th scope="col">Lançamentos</th>
                  <th scope="col">Total recebido</th>
                </tr>
              </thead>
              <tbody>
                {d.proventos.porAtivo.map((a, i) => (
                  <tr key={i}>
                    <td>{a.ativo.tipo === 'ticker' ? a.ativo.ticker : `${a.ativo.identificacao} (sem ticker informado)`}</td>
                    <td>{a.quantidade}</td>
                    <td>{dinheiro(a.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {d.proventos.porGrupo.map((g) => (
              <p key={g.grupo} className="patrimonio__nota-compacta" data-testid={`rendimentos-ano-natureza-${g.grupo}`}>
                {humanizarGrupoRenda(g.grupo)}: {g.porNatureza.map((n) => `${rotuloDaNatureza(n.natureza)} ${dinheiro(n.total)}`).join(' · ')}
              </p>
            ))}
          </>
        )}

        <h3>Resultado de operações encerradas (não é provento)</h3>
        {!d.resultadoRealizado.vigente ? (
          <p data-testid="rendimentos-ano-resultado-ausente">Nenhum documento de Operações Finalizadas em uso — sem resultado realizado para exibir.</p>
        ) : (
          <>
            <p className="patrimonio__nota-compacta" data-testid="rendimentos-ano-resultado-nota">
              Resultado como declarado pela fonte, pela data da operação (a fonte não traz data de crédito), por <b>tipo declarado</b> — ainda sem mapeamento para
              “Renda com Opções” ou “Renda com Ações Brasil”. Não soma com proventos.
            </p>
            {d.resultadoRealizado.quantidadeOperacoes === 0 ? (
              <p data-testid="rendimentos-ano-resultado-sem-operacoes">Nenhuma operação encerrada em {d.ano} no documento em uso.</p>
            ) : (
              <>
                <p data-testid="rendimentos-ano-resultado-liquido">
                  Resultado líquido realizado: <b>{dinheiro(d.resultadoRealizado.resultadoLiquido)}</b> (ganhos {dinheiro(d.resultadoRealizado.ganhosRealizados)}, perdas{' '}
                  {dinheiro(d.resultadoRealizado.perdasRealizadas)}) em {d.resultadoRealizado.quantidadeOperacoes} operações
                </p>
                <table className="ver-detalhes__tabela" data-testid="rendimentos-ano-resultado-tipos">
                  <thead>
                    <tr>
                      <th scope="col">Tipo declarado na fonte</th>
                      <th scope="col">Operações</th>
                      <th scope="col">Resultado líquido</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.resultadoRealizado.porTipo.map((t) => (
                      <tr key={t.tipo}>
                        <td>{t.tipo}</td>
                        <td>{t.quantidadeOperacoes}</td>
                        <td>{dinheiro(t.resultadoLiquido)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <table className="ver-detalhes__tabela" data-testid="rendimentos-ano-resultado-meses">
                  <thead>
                    <tr>
                      <th scope="col">Mês</th>
                      <th scope="col">Operações</th>
                      <th scope="col">Resultado líquido</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.resultadoRealizado.meses.map((m) => (
                      <tr key={m.mes}>
                        <td>{MESES[m.mes - 1]}</td>
                        <td>{m.quantidade}</td>
                        <td>{m.resultadoLiquido === null ? 'sem operações' : dinheiro(m.resultadoLiquido)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </>
        )}
      </VerDetalhes>
    </section>
  )
}
