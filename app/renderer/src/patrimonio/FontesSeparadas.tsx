import { useState } from 'react'
import type { FonteResumoCarteiraIpc, ResumoCarteiraMensalIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'
import { Explicacao } from '../comunicacao/Explicacao'
import { Selo } from '../comunicacao/Selo'
import { usePatrimonio } from './PatrimonioContexto'

/**
 * Fontes patrimoniais SEPARADAS (BTG, XP e "Ativos"). Cada fonte tem escopo próprio, com seu total e sua composição
 * dentro da própria fonte: nada aqui é somado, cruzado ou eleito "vencedor". O patrimônio informado (contexto principal
 * da tela) é a fonte "Ativos"; as demais existem, mas não fazem parte automaticamente dele. Fonte sem posição confirmada
 * diz isso — nunca R$ 0,00. O detalhe (composição por categoria e por ativo) vive em um disclosure por fonte.
 */
const ORDEM_ORIGENS: ReadonlyArray<FonteResumoCarteiraIpc['origem']> = ['Ativos', 'BTG', 'XP']
const SEM_CLASSIFICACAO = 'Sem classificação identificada'

/**
 * BTG mistura capacidades com e sem data-base por posição (Ações/Renda Fixa nunca têm; Fundos tem) — nunca escondido.: a regra curta fica
 * visível (muda o que entra em cada mês); a regra completa vai para o "i".
 */
function notaCoberturaTemporal(origem: FonteResumoCarteiraIpc['origem']): { curta: string; completa: string } | null {
  if (origem === 'BTG')
    return {
      curta: 'Por mês quando a Capa prova o mês · Fundos filtra pelo mês',
      completa: 'Documentos cuja Capa prova um mês fechado são datados por ele; documentos sem essa prova (Ações e Renda Fixa) aparecem sempre até o mês ser declarado. Fundos filtra pelo mês selecionado.'
    }
  if (origem === 'Ativos')
    return { curta: 'Sem data por posição: aparece sempre', completa: 'Este formato não tem data de referência por posição — aparece sempre, independente do mês selecionado.' }
  return null
}

/** Barra da parte de cada categoria DENTRO da fonte (percentual do contrato, nunca recalculado). Categoria negativa não ganha barra. */
function BarraParte({ percentual }: { percentual: number }) {
  if (!(percentual > 0)) return <span className="pat-fontes__barra pat-fontes__barra--vazia" aria-hidden="true" />
  return (
    <span className="pat-fontes__barra" aria-hidden="true">
      <span style={{ width: `${Math.min(100, percentual)}%` }} />
    </span>
  )
}

export function FontesSeparadas({ resumo, mascarar, patrimonioBaseadoEmAtivos }: { resumo: ResumoCarteiraMensalIpc; mascarar: (t: string) => string; patrimonioBaseadoEmAtivos: boolean }) {
  const [fonteExpandida, setFonteExpandida] = useState<FonteResumoCarteiraIpc['origem'] | null>(null)
  const ctx = usePatrimonio()

  return (
    <section className="modulo pat-fontes" data-testid="resumo-carteira" aria-label="Fontes patrimoniais separadas">
      <div className="modulo__cab">
        <h2>Fontes separadas</h2>
        <span className="modulo__leg">cada fonte com a própria cobertura</span>
      </div>
      <p className="modulo__nota" data-testid="resumo-carteira-nota-fontes">
        Nunca somadas: elas não fazem parte automaticamente do patrimônio informado; cada fonte mostra só o próprio total e a própria composição.
      </p>
      <ul className="pat-fontes__lista" data-testid="resumo-carteira-fontes">
        {ORDEM_ORIGENS.map((origem) => {
          const fonte = resumo.fontes.find((f) => f.origem === origem)
          if (!fonte) return null
          const expandida = fonteExpandida === origem
          const nota = notaCoberturaTemporal(origem)
          const papel = origem === 'Ativos' ? (patrimonioBaseadoEmAtivos ? 'Base do patrimônio informado' : 'Não consolidado') : 'Fonte separada'
          const tipoPapel = origem === 'Ativos' ? (patrimonioBaseadoEmAtivos ? 'base' : 'atencao') : 'conferencia'
          return (
            <li className="pat-fontes__fonte" key={origem} data-testid={`resumo-carteira-fonte-${origem}`}>
              <div className="pat-fontes__linha">
                <div className="pat-fontes__nome">
                  <b>{origem}</b>
                  <Selo tipo={tipoPapel}>{papel}</Selo>
                </div>
                {fonte.temCobertura && (fonte.sobreposicaoDocumental || fonte.snapshotsRepetidos) ? (
                  <span className="pat-fontes__total pat-fontes__total--sem" data-testid={`resumo-carteira-fonte-${origem}-total-indisponivel`}>
                    Total indisponível
                  </span>
                ) : fonte.temCobertura ? (
                  <span className="pat-fontes__total" data-testid={`resumo-carteira-fonte-${origem}-total`}>
                    {mascarar(formatarMoedaExibicao(fonte.totalDentroDaFonte!))}
                  </span>
                ) : (
                  <span className="pat-fontes__total pat-fontes__total--sem" data-testid={`resumo-carteira-fonte-${origem}-sem-cobertura`}>
                    Sem posições confirmadas
                  </span>
                )}
                <span className="pat-fontes__qtd">
                  {fonte.temCobertura
                    ? `${fonte.quantidadePosicoes} ${fonte.quantidadePosicoes === 1 ? 'posição' : 'posições'}${fonte.quantidadeSemClassificacao > 0 ? ` • ${fonte.quantidadeSemClassificacao} ${SEM_CLASSIFICACAO.toLowerCase()}` : ''}`
                    : ''}
                </span>
              </div>

              {nota && (
                <p className="pat-fontes__nota pat-fontes__nota--tempo" data-testid={`resumo-carteira-fonte-${origem}-nota-temporal`}>
                  <span className="pat-fontes__marca" aria-hidden="true">◷</span>
                  {nota.curta}
                  <Explicacao rotulo={`Como o mês se aplica à fonte ${origem}`}>
                    <p>{nota.completa}</p>
                  </Explicacao>
                </p>
              )}
              {/* Muda a leitura do total desta fonte: fica visível, em âmbar. */}
              {fonte.ambiguidadeTemporal && (
                <p className="pat-fontes__nota pat-fontes__nota--atencao" data-testid={`resumo-carteira-fonte-${origem}-ambiguidade-temporal`}>
                  <span className="pat-fontes__marca pat-fontes__marca--atencao" aria-hidden="true">◐</span>
                  O total acima soma versões sobrepostas do documento.
                  <Explicacao rotulo="Por que o total soma versões sobrepostas">
                    <p>Mais de um documento sem data de referência foi confirmado nesta fonte, sem forma segura de isolar qual pertence a qual mês.</p>
                  </Explicacao>
                </p>
              )}

              {/* Problema e consequência visíveis; o porquê no "i". */}
              {fonte.sobreposicaoDocumental && (
                <div className="pat-fontes__problema" data-testid={`resumo-carteira-fonte-${origem}-sobreposicao`}>
                  <p>
                    <b>A mesma posição aparece em mais de um documento desta fonte.</b> O Aureon não soma nem escolhe uma emissão; nenhuma posição foi apagada — todas seguem na
                    lista de Posições.
                    <Explicacao rotulo="Por que não há total desta fonte">
                      <p>Não há prova de que sejam contas diferentes (pode ser uma reemissão com saldos divergentes). Por isso não há total nem composição desta fonte.</p>
                    </Explicacao>
                  </p>
                </div>
              )}

              {fonte.snapshotsRepetidos && (
                <div className="pat-fontes__problema" data-testid={`resumo-carteira-fonte-${origem}-snapshots-repetidos`}>
                  <p>
                    <b>Mais de um documento desta fonte foi declarado para o mesmo mês.</b> O Aureon não soma nem escolhe um deles; nada foi apagado.
                    <Explicacao rotulo="Por que não há total desta fonte">
                      <p>Não há titular comprovado para distinguir os documentos. Por isso não há total nem composição desta fonte.</p>
                    </Explicacao>
                  </p>
                  <p className="pat-fontes__acao">
                    Vincule cada documento a um titular ou corrija o mês
                    {ctx && (
                      <>
                        {' '}
                        <button type="button" className="botao-link" data-testid={`resumo-carteira-fonte-${origem}-abrir-documentos`} onClick={() => ctx.abrirGaveta('fontes')}>
                          em Fontes e documentos →
                        </button>
                      </>
                    )}
                    {!ctx && '.'}
                  </p>
                </div>
              )}

              {fonte.temCobertura && !fonte.sobreposicaoDocumental && !fonte.snapshotsRepetidos && (
                <details className="pat-fontes__det">
                  <summary>Composição desta fonte</summary>
                  <ul className="resumo-carteira__composicao" data-testid={`resumo-carteira-fonte-${origem}-composicao-categoria`}>
                    {fonte.composicaoPorCategoria.map((c, indice) => (
                      <li key={`${c.categoria}::${c.subcategoria}::${indice}`} data-testid={`resumo-carteira-fonte-${origem}-categoria-${indice}`}>
                        <span className="resumo-carteira__composicao-nome">{c.categoria === null ? SEM_CLASSIFICACAO : `${c.categoria} / ${c.subcategoria}`}</span>
                        <BarraParte percentual={c.percentualDentroDaFonte} />
                        <span className="resumo-carteira__composicao-pct">{c.percentualDentroDaFonte.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%</span>
                        <span className="resumo-carteira__composicao-valor">{mascarar(formatarMoedaExibicao(c.valor))}</span>
                      </li>
                    ))}
                  </ul>
                  <button type="button" className="botao-link" data-testid={`resumo-carteira-fonte-${origem}-ver-detalhes`} onClick={() => setFonteExpandida(expandida ? null : origem)}>
                    {expandida ? 'Ocultar ativos' : 'Ver ativos desta fonte'} →
                  </button>
                  {expandida && (
                    <ul className="resumo-carteira__ativos" data-testid={`resumo-carteira-fonte-${origem}-ativos`}>
                      {fonte.composicaoPorAtivo.map((a) => (
                        <li key={a.id} data-testid={`resumo-carteira-ativo-${a.id}`}>
                          <span className="resumo-carteira__composicao-nome">{a.ativo}</span>
                          <span className="resumo-carteira__composicao-pct">
                            {a.percentualDentroDaFonte.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}% desta fonte
                          </span>
                          <span className="resumo-carteira__composicao-valor">{mascarar(formatarMoedaExibicao(a.valor))}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </details>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
