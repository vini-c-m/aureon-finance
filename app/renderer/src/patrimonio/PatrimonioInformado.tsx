import { ValorContagemInteiro } from '../animacoes/ValorContagem'
import { useMemo, type ReactNode } from 'react'
import type { CategoriaResumoCarteiraIpc, DocumentoSemCompetenciaIpc, ResumoCarteiraMensalIpc } from '../../../application/ipc-contract'
import { COR_NEUTRA_COMPOSICAO, DonutComposicao, PALETA_COMPOSICAO, type ItemDonut } from '../charts/DonutComposicao'
import { formatarMesAno, formatarMoedaExibicao } from '../format'
import { DeclararCompetenciaInline } from './DeclararCompetencia'
import { VerDetalhes } from './VerDetalhes'
import { Selo } from '../comunicacao/Selo'
import { Explicacao } from '../comunicacao/Explicacao'
import { LeituraIndisponivel } from '../comunicacao/LeituraIndisponivel'
import type { EstadoResumoCarteira } from './useResumoCarteira'

/** Rótulo de posição/categoria sem classificação patrimonial comprovada (texto fixo aprovado — mesmo de Patrimonio.tsx). */
const SEM_CLASSIFICACAO = 'Sem classificação identificada'
const ROTULO_ORIGEM_MES = {
  'identificada-pelo-xp': 'mês identificado pela posição XP do mesmo titular',
  'declarada-por-voce': 'mês informado por você',
  misto: 'mês identificado pelo Aureon ou informado por você, conforme o documento'
} as const
const listaDeNomes = (nomes: string[]) => (nomes.length <= 1 ? (nomes[0] ?? '') : `${nomes.slice(0, -1).join(', ')} e ${nomes[nomes.length - 1]}`)

/**
 * Patrimônio informado (contexto principal da tela). O número é SÓ `resumo.patrimonioTotal` — a leitura autorizada pelo
 * contrato (fonte "Ativos", sem data-base mensal) — nunca uma soma de fontes. A composição é a de `fontes[Ativos]`:
 * categoria, valor e `percentualDentroDaFonte` vêm do backend e o percentual NUNCA é recalculado. O percentual é a parte
 * de cada categoria no total da fonte COM sinal: com uma categoria negativa, outra pode passar de 100% (ex.: 100,5% e
 * −0,5%) — aritmética correta, não um arredondamento nem um bug. Categoria negativa não vira arco: fica na legenda,
 * marcada "fora do gráfico". A explicação detalhada de escopo vive no disclosure; o que muda a interpretação do número
 * (sem data-base, cobertura por titular não verificável) fica sempre visível, em frase curta.
 *
 * No grupo Patrimônio o hero e a Composição são dois blocos (`HeroPatrimonio` e `ComposicaoPatrimonio`), lado a lado com a Evolução; `PatrimonioInformado` continua
 * sendo os dois juntos, como sempre, para a tela sem provedor. Os três usam exatamente o mesmo conteúdo.
 */
interface PropsLado {
  estado: EstadoResumoCarteira
  resumo: ResumoCarteiraMensalIpc | null
  mascarar: (t: string) => string
  /** Nome do titular quando a visão está recortada por titular (`null` = Consolidado). */
  visaoTitular: string | null
  periodoRotulo: string | null
  /** `true` quando não há nenhuma posição confirmada na tela (o estado vazio geral já cobre isso). */
  semPosicoes: boolean
}

interface PropsComposicao {
  mascarar: (t: string) => string
  /** Categoria fixada na Composição (filtra no lugar, sem mudar de aba). Sem `aoAlternarRotulo`, a Composição mantém o comportamento de sempre. */
  fixaRotulo?: string | null
  aoAlternarRotulo?: (rotulo: string) => void
  /** Painel mostrado sob a pizza quando há categoria fixada. */
  renderPainel?: (item: ItemDonut) => ReactNode
}

function useItensComposicao(resumo: ResumoCarteiraMensalIpc | null) {
  const ativos = resumo?.fontes.find((f) => f.origem === 'Ativos') ?? null
  const total = resumo && resumo.patrimonioTotal.disponivel ? resumo.patrimonioTotal : null
  const itens = useMemo<ItemDonut[]>(() => {
    if (!total || !ativos || !ativos.temCobertura) return []
    const base = ativos.composicaoPorCategoria.map((c: CategoriaResumoCarteiraIpc) => {
      const naoIdentificada = c.categoria === null
      const rotulo = naoIdentificada ? SEM_CLASSIFICACAO : c.subcategoria ? `${c.categoria} · ${c.subcategoria}` : c.categoria!
      return { rotulo, valor: c.valor, percentual: c.percentualDentroDaFonte, naoIdentificada, positivo: Number(c.valor) > 0 }
    })
    const ordenados = [...base.filter((b) => !b.naoIdentificada), ...base.filter((b) => b.naoIdentificada)]
    let i = 0
    return ordenados.map((b, k) => ({
      chave: `${k}:${b.rotulo}`,
      rotulo: b.rotulo,
      valor: b.valor,
      percentual: b.percentual,
      cor: b.naoIdentificada ? COR_NEUTRA_COMPOSICAO : PALETA_COMPOSICAO[i++ % PALETA_COMPOSICAO.length]!,
      arco: b.positivo,
      etiqueta: b.positivo ? undefined : 'fora do gráfico',
      etiquetaAria: b.positivo ? undefined : 'fora do gráfico proporcional'
    }))
  }, [total, ativos])
  return { ativos, total, itens }
}

/** Conteúdo do lado do número: carregando, erro, indisponível ou o patrimônio informado com as ressalvas curtas. */
function LadoNumero({ estado, resumo, mascarar, visaoTitular, periodoRotulo, semPosicoes, compacto = false }: PropsLado & { compacto?: boolean }) {
  const { ativos, total } = useItensComposicao(resumo)
  const referencia = total?.referencia
  const oculto = mascarar('__sonda__') !== '__sonda__'
  if (estado === 'carregando') {
    return <p className="modulo__nota" data-testid="patrimonio-principal-carregando">Carregando patrimônio informado…</p>
  }
  if (estado === 'erro') {
    // Na Visão geral, mesma forma de toda leitura indisponível, com o significado desta mensagem.
    if (compacto) {
      return (
        <LeituraIndisponivel
          testId="resumo-carteira-erro"
          papel="status"
          titulo="Não foi possível carregar o patrimônio informado."
          naoSignifica="Isso não significa ausência de patrimônio"
          consequencia="As posições seguem na Carteira."
        />
      )
    }
    return (
      <p className="estado-vazio__texto" data-testid="resumo-carteira-erro">
        Não foi possível carregar o patrimônio informado. Isso não significa ausência de patrimônio — as posições seguem listadas abaixo.
      </p>
    )
  }
  if (estado === 'sem-periodo' || !resumo) {
    return (
      <>
        <span className="gf__rot">Patrimônio informado</span>
        <div className="pat-principal__indisp" data-testid="resumo-carteira-vazio">
          <b>Indisponível — nenhuma posição com data de referência identificada ainda.</b>
          {compacto && !semPosicoes ? (
            <span className="selos-ui">
              <Selo tipo="lacuna">Isso não significa ausência de patrimônio</Selo>
              <span>Exige um mês declarado (posição XP, Fundos do BTG ou o mês do documento "Ativos"). As posições seguem na Carteira.</span>
            </span>
          ) : <span>
            {semPosicoes
              ? 'Adicione uma posição para ver o patrimônio informado.'
              : 'O patrimônio informado exige um mês declarado (ex.: posição XP, Fundos do BTG ou o mês do documento "Ativos"). Isso não significa ausência de patrimônio — as posições seguem listadas abaixo.'}
          </span>}
        </div>
      </>
    )
  }
  const formatado = total ? formatarMoedaExibicao(total.total) : null
  const negativo = formatado?.startsWith('- ') ?? false
  const corpo = formatado?.replace(/^- /, '').replace('R$ ', '') ?? ''
  const [inteiro = '', centavos = ''] = corpo.split(',')
  return (
    <>
      <span className="gf__rot">
        Patrimônio informado{visaoTitular ? ` · ${visaoTitular}` : ''}
        {/* Na Visão geral, "Como ler este valor" é um ⓘ ao lado do rótulo; o texto é o mesmo de sempre. */}
        {compacto && total && (
          <Explicacao rotulo="Como ler este valor" testId="patrimonio-como-composto">
            <p data-testid="patrimonio-como-fontes-separadas">Outras fontes (BTG e XP) permanecem separadas, em Fontes e cobertura: nunca são somadas a este valor.</p>
            <p>
              O total é exatamente o informado pela fonte "Ativos" (confirmado pelo usuário — nunca "total auditado"). BTG Ações já está incluído
              nele e nunca é somado de novo; BTG Renda Fixa/Fundos e XP não têm correspondência comprovada e ficam como fontes separadas, nunca somadas.
            </p>
            <p>
              Se mais de uma pessoa tem posições em "Ativos" e o arquivo de alguma delas não foi aceito ou ainda não foi importado, este total reflete só
              quem está confirmado — nunca o compare como se fosse, por definição, o patrimônio de todos.
            </p>
          </Explicacao>
        )}
      </span>
      {total ? (
        <>
          <div className="pat-principal__valor" data-testid="resumo-carteira-patrimonio-total">
            <span data-testid="resumo-carteira-patrimonio-total-valor">
              {oculto ? (
                mascarar('')
              ) : (
                <>
                  {negativo && '−'}
                  <span className="pat-principal__moeda">R$</span> <ValorContagemInteiro inteiro={inteiro} animar={!oculto} />
                  <span className="pat-principal__cent">,{centavos}</span>
                </>
              )}
            </span>
          </div>
          {compacto ? (
            <dl className="pat-origens">
              <div className="pat-origens__linha">
                <dt>Origem do saldo</dt>
                <dd data-testid="patrimonio-principal-origem">
                  Informado pela fonte Ativos{ativos ? ` · ${ativos.quantidadePosicoes} ${ativos.quantidadePosicoes === 1 ? 'posição' : 'posições'}` : ''}
                </dd>
              </div>
              {referencia?.tipo === 'mes-do-documento' && (
                <div className="pat-origens__linha pat-origens__linha--data">
                  <dt>Origem da data-base</dt>
                  <dd data-testid="resumo-carteira-patrimonio-total-nota">
                    Posição de {formatarMesAno(referencia.periodo).toLowerCase()} · {ROTULO_ORIGEM_MES[referencia.origem]}
                  </dd>
                </div>
              )}
            </dl>
          ) : (
          <p className="pat-principal__origem" data-testid="patrimonio-principal-origem">
            Informado pela fonte <b>Ativos</b>
            {ativos ? ` · ${ativos.quantidadePosicoes} ${ativos.quantidadePosicoes === 1 ? 'posição' : 'posições'}` : ''}
          </p>
          )}
          {/* Com o mês identificado, a nota afirma o mês e os titulares; sem ele, vale o texto histórico. */}
          {referencia?.tipo === 'mes-do-documento' ? (compacto ? null :
            <p className="pat-principal__ressalva" data-testid="resumo-carteira-patrimonio-total-nota">
              Posição de <strong>{formatarMesAno(referencia.periodo).toLowerCase()}</strong> — {ROTULO_ORIGEM_MES[referencia.origem]}.
            </p>
          ) : (
            <p className={`pat-principal__ressalva${compacto ? ' pat-principal__ressalva--atencao' : ''}`} data-testid="resumo-carteira-patrimonio-total-nota">
              {compacto && <span className="pat-principal__marca" aria-hidden="true">◐ </span>}
              Última posição consolidada conhecida, <strong>não necessariamente do mês selecionado</strong>
              {periodoRotulo ? ` (${periodoRotulo})` : ''}: este formato não tem data de referência no documento.
            </p>
          )}
          {/* Achado de auditori: "Ativos" nunca prova titularidade em conteúdo — o sistema não detecta o arquivo que falta.
              A ressalva curta é SEMPRE exibida junto do total; o texto completo está no disclosure. */}
          <p className="pat-principal__ressalva" data-testid="resumo-carteira-patrimonio-total-cobertura-nao-verificada">
            {referencia?.tipo === 'mes-do-documento' && referencia.titulares.length > 0 ? (
              <>Titulares neste total: <strong>{listaDeNomes(referencia.titulares)}</strong>. Um titular sem arquivo Ativos no mês não aparece aqui.</>
            ) : (
              <>Cobertura por titular <strong>não é verificável</strong> nesta fonte.</>
            )}
          </p>
          {!compacto && <p className="pat-principal__ressalva">Outras fontes permanecem separadas, mais abaixo.</p>}
          {!compacto && <details className="pat-principal__como" data-testid="patrimonio-como-composto">
            <summary>Como este valor é composto</summary>
            <p>
              O total é exatamente o informado pela fonte "Ativos" (confirmado pelo usuário — nunca "total auditado"). BTG Ações já está incluído
              nele e nunca é somado de novo; BTG Renda Fixa/Fundos e XP não têm correspondência comprovada e ficam como fontes separadas, nunca somadas.
            </p>
            <p>
              Se mais de uma pessoa tem posições em "Ativos" e o arquivo de alguma delas não foi aceito ou ainda não foi importado, este total reflete só
              quem está confirmado — nunca o compare como se fosse, por definição, o patrimônio de todos.
            </p>
          </details>}
        </>
      ) : (
        <div className="pat-principal__indisp" data-testid="resumo-carteira-nota-consolidacao">
          <b>Consolidação pendente</b>
          {resumo.patrimonioTotal.disponivel ? null : resumo.patrimonioTotal.motivo === 'multiplos_snapshots_ativos_sem_data' ? (
            <span>
              Mais de um documento "Ativos" sem data de referência foi confirmado — não é possível determinar qual representa o patrimônio atual.
              Consolidação pendente até essa ambiguidade ser resolvida.
            </span>
          ) : resumo.patrimonioTotal.motivo === 'snapshots_ativos_repetidos' ? (
            <span data-testid="resumo-carteira-snapshots-repetidos">
              Há mais de um documento "Ativos" no mesmo mês para o mesmo titular (ou sem titular comprovado) — somá-los contaria a carteira
              duas vezes, então nenhum total é apresentado. Corrija o mês de um deles ou vincule cada documento ao seu titular, abaixo.
            </span>
          ) : resumo.patrimonioTotal.motivo === 'sem_titularidade_comprovada_nesta_visao' ? (
            <span>
              Nenhuma fonte com evidência de titularidade suficiente para um total consolidado nesta visão — Consolidação pendente aqui; veja o total na
              visão Todos os titulares.
            </span>
          ) : (
            <span>
              Ativos, BTG e XP são exibidos separadamente até existir um consolidado "Ativos" com cobertura para este contexto. Consolidação pendente.
            </span>
          )}
        </div>
      )}
    </>
  )
}

/** Conteúdo da Composição (pizza, legenda, painel opcional e tabela de detalhes). `null` quando não há composição a mostrar. */
function ConteudoComposicao({ resumo, mascarar, fixaRotulo, aoAlternarRotulo, renderPainel }: PropsComposicao & { resumo: ResumoCarteiraMensalIpc | null }) {
  const { ativos, total, itens } = useItensComposicao(resumo)
  if (!total || itens.length === 0) return null
  const negativas = itens.filter((i) => !i.arco && Number(i.valor) < 0)
  const percentualExcepcional = itens.some((i) => i.percentual !== null && (i.percentual > 100 || i.percentual < 0))
  return (
    <>
      <div className="modulo__cab">
        <h2>Composição</h2>
        <span className="modulo__leg">por categoria · fonte Ativos</span>
      </div>
      {negativas.length > 0 && (
        <p className="pat-negativas" data-testid="patrimonio-composicao-nota-negativas">
          <strong>{negativas.map((n) => n.rotulo).join(', ')}</strong> {negativas.length === 1 ? 'tem' : 'têm'} saldo líquido negativo (posição vendida):{' '}
          <strong className="valor-inteiro">{negativas.map((n) => (n.valor === null ? '—' : mascarar(formatarMoedaExibicao(n.valor)))).join(' · ')}</strong>.{' '}
          Entra no total do centro, mas não vira fatia.
          <Explicacao rotulo="Por que fica fora do gráfico">
            <p>Saldo líquido negativo é uma posição vendida a descoberto: uma obrigação a pagar, não uma parte do patrimônio. Por isso não vira fatia do gráfico proporcional; o valor continua na legenda e em Posições.</p>
          </Explicacao>
        </p>
      )}
      {percentualExcepcional && (
        <p className="modulo__nota" data-testid="patrimonio-composicao-nota-percentual">
          Com categoria negativa, outra pode passar de 100%.
          <Explicacao rotulo="Por que passa de 100%">
            <p>O percentual é a parte de cada categoria no total da fonte, com sinal: havendo categoria negativa, outra pode passar de 100% (a soma continua sendo 100%).</p>
          </Explicacao>
        </p>
      )}
      <DonutComposicao modo3d
        itens={itens}
        centroPadrao={{ rotulo: negativas.length > 0 ? 'Líquido da fonte' : 'Total da fonte', valor: total.total, detalhe: `${itens.length} ${itens.length === 1 ? 'categoria' : 'categorias'}` }}
        mascarar={mascarar}
        fixa={aoAlternarRotulo ? (itens.find((i) => i.rotulo === fixaRotulo)?.chave ?? null) : undefined}
        aoAlternar={aoAlternarRotulo ? (chave) => { const it = itens.find((i) => i.chave === chave); if (it) aoAlternarRotulo(it.rotulo) } : undefined}
        testIds={{ legenda: 'patrimonio-composicao-legenda', centro: 'patrimonio-composicao-centro', item: (i) => `patrimonio-composicao-item-${i.rotulo}` }}
      />
      {renderPainel && fixaRotulo ? (() => { const it = itens.find((i) => i.rotulo === fixaRotulo); return it ? renderPainel(it) : null })() : aoAlternarRotulo ? <p className="modulo__nota">Clique numa categoria para ver as maiores posições aqui mesmo.</p> : null}
      <VerDetalhes testId="resumo-carteira-detalhes">
        <table className="ver-detalhes__tabela" data-testid="resumo-carteira-detalhes-tabela">
          <caption className="patrimonio__nota-compacta">
            Fonte Ativos · {ativos ? `${ativos.quantidadePosicoes} ${ativos.quantidadePosicoes === 1 ? 'posição' : 'posições'}` : 'sem posições'} · valores e percentuais como informados pela fonte
          </caption>
          <thead>
            <tr>
              <th scope="col">Categoria</th>
              <th scope="col">Valor</th>
              <th scope="col">% da fonte</th>
            </tr>
          </thead>
          <tbody>
            {itens.map((i) => (
              <tr key={i.chave}>
                <td>{i.rotulo}</td>
                <td>{i.valor === null ? '—' : mascarar(formatarMoedaExibicao(i.valor))}</td>
                <td>{i.percentual === null ? '—' : `${i.percentual.toFixed(1).replace('.', ',')}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </VerDetalhes>
    </>
  )
}

export function PatrimonioInformado(props: PropsLado & PropsComposicao) {
  const { resumo, mascarar, fixaRotulo, aoAlternarRotulo, renderPainel } = props
  const { total, itens } = useItensComposicao(resumo)
  const comComposicao = props.estado !== 'carregando' && props.estado !== 'erro' && props.estado !== 'sem-periodo' && !!resumo && !!total && itens.length > 0
  return (
    <section className="modulo pat-principal" data-testid="patrimonio-principal" aria-label="Patrimônio informado">
      <div className="pat-principal__lado">
        <LadoNumero {...props} />
      </div>
      {comComposicao && (
        <div className="pat-principal__comp" data-testid="patrimonio-composicao">
          <ConteudoComposicao resumo={resumo} mascarar={mascarar} fixaRotulo={fixaRotulo} aoAlternarRotulo={aoAlternarRotulo} renderPainel={renderPainel} />
        </div>
      )}
    </section>
  )
}

/** Hero compacto do grupo: o número e as ressalvas à esquerda; titular e leituras de contagem (sem somas) à direita. */
export function HeroPatrimonio({ titulares, lateral, ...props }: PropsLado & { titulares?: ReactNode; lateral?: ReactNode }) {
  return (
    <section className="modulo pat-hero" data-testid="patrimonio-principal" aria-label="Patrimônio informado">
      <div className="pat-principal__lado">
        {titulares}
        <LadoNumero {...props} compacto />
      </div>
      {lateral && <aside className="pat-hero__lado" aria-label="Leituras de apoio">{lateral}</aside>}
    </section>
  )
}

/** Composição como bloco próprio (ao lado da Evolução). Não renderiza nada quando não há composição (o hero já explica o porquê). */
export function ComposicaoPatrimonio({ resumo, ...resto }: PropsComposicao & { resumo: ResumoCarteiraMensalIpc | null }) {
  const { total, itens } = useItensComposicao(resumo)
  if (!total || itens.length === 0) return null
  return (
    <section className="modulo pat-composicao" data-testid="patrimonio-composicao" data-insight-alvo="patrimonio-composicao" aria-label="Composição">
      <ConteudoComposicao resumo={resumo} {...resto} />
    </section>
  )
}

function DocumentoComCompetenciaPendente({ documento, onDeclarado }: { documento: DocumentoSemCompetenciaIpc; onDeclarado: () => void }) {
  return (
    <li className="resumo-carteira__competencia-pendente-item" data-testid={`resumo-carteira-competencia-pendente-${documento.documentoFisicoId}`}>
      <DeclararCompetenciaInline
        documentoFisicoId={documento.documentoFisicoId}
        versaoEsperada={0}
        sugestao={documento.sugestao}
        contexto={documento.nomeArquivoOriginal ? `Arquivo: "${documento.nomeArquivoOriginal}"` : 'Documento sem nome registrado'}
        onDeclarado={onDeclarado}
      />
    </li>
  )
}

/** Documentos sem mês declarado: ação humana real (declarar a competência) — fica visível sempre que existir algum. */
export function CompetenciaPendente({ documentos, onDeclarado }: { documentos: DocumentoSemCompetenciaIpc[]; onDeclarado: () => void }) {
  if (documentos.length === 0) return null
  return (
    <section className="modulo resumo-carteira__competencia-pendente" data-testid="resumo-carteira-competencia-pendente">
      <div className="modulo__cab">
        <h2>Mês não informado</h2>
      </div>
      <p className="modulo__nota">
        {documentos.length} {documentos.length === 1 ? 'documento' : 'documentos'} sem mês declarado — não aparecem em nenhum mês específico até você informar o
        mês.
      </p>
      <ul>
        {documentos.map((documento) => (
          <DocumentoComCompetenciaPendente key={documento.documentoFisicoId} documento={documento} onDeclarado={onDeclarado} />
        ))}
      </ul>
    </section>
  )
}

