import type { CoberturaBtgDocumentoIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'
import { Explicacao } from '../comunicacao/Explicacao'

/**
 * Cobertura do BTG: o que o Aureon leu de cada documento × o total que o Sumário do próprio documento declara. Nunca soma documentos nem
 * estima o que falta: mercado sem leitura aparece como "não lido" com o valor declarado, e o total do documento é dito indisponível enquanto algo
 * declarado não foi lido. Documentos são identificados só pela data do Sumário (BTG não prova titularidade por conteúdo).
 */
/** O que cada coisa É (dito pelo documento/regra estrutural): só posição compõe patrimônio de custódia; fluxo a liquidar, saldo e resultado acumulado são conferência. */
const NATUREZA: Record<'posicao' | 'fluxo-a-liquidar' | 'saldo' | 'resultado-acumulado', string> = {
  posicao: 'posição',
  'fluxo-a-liquidar': 'fluxo a liquidar',
  saldo: 'saldo da conta',
  'resultado-acumulado': 'resultado acumulado'
}

const SITUACAO_COLUNA: Record<NonNullable<CoberturaBtgDocumentoIpc['colunaAnterior']>['situacao'], string> = {
  confere: 'confere com o documento anterior da mesma conta',
  diverge: 'diverge do documento anterior da mesma conta',
  'sem-documento-anterior': 'mês só pelo Sumário: não há documento anterior desta conta (totais por mercado, sem posições)',
  'conta-nao-comprovada': 'não foi possível comprovar a conta do documento anterior'
}

const ROTULO: Record<CoberturaBtgDocumentoIpc['itens'][number]['situacao'], string> = {
  'lido-completo': 'lido',
  'lido-parcial': 'lido em parte',
  'nao-lido': 'não lido'
}

/** Marca visual da situação (o texto continua ao lado; a marca é decorativa). */
const MARCA: Record<CoberturaBtgDocumentoIpc['itens'][number]['situacao'], string> = { 'lido-completo': '●', 'lido-parcial': '◐', 'nao-lido': '◌' }

/** Barra do percentual lido que o contrato traz (nunca recalculado). Sem percentual calculável, não há barra. */
function BarraLeitura({ percentual }: { percentual: number | null }) {
  if (percentual === null) return null
  const completo = percentual >= 100
  return (
    <span className={`pat-cobertura-btg__barra${completo ? ' pat-cobertura-btg__barra--completa' : ''}`} aria-hidden="true">
      <span style={{ width: `${Math.max(0, Math.min(100, percentual))}%` }} />
    </span>
  )
}

function dataBr(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso
}

export function CoberturaBtg({ cobertura, mascarar }: { cobertura: CoberturaBtgDocumentoIpc[] | undefined; mascarar: (t: string) => string }) {
  if (!cobertura || cobertura.length === 0) return null
  return (
    <section className="modulo pat-cobertura-btg" data-testid="cobertura-btg" aria-label="Cobertura dos documentos BTG">
      <div className="modulo__cab">
        <h2>Cobertura BTG</h2>
        <span className="modulo__leg">o que foi lido × o que o Sumário do documento declara</span>
      </div>
      <p className="modulo__nota" data-testid="cobertura-btg-nota">
        Só para conferir o Sumário: nada entra no patrimônio informado. Mercado ainda não lido aparece como <b>não lido</b>, nunca como zero.
        <Explicacao rotulo="Como ler a cobertura BTG">
          <p>Cada documento BTG declara seu total no Sumário; a barra mostra quanto desse total o Aureon já lê. O total do documento não é apresentado como patrimônio.</p>
          <p>
            Cada linha diz o que ela é: <b>posição</b>, <b>fluxo a liquidar</b> (valores em trânsito), <b>saldo da conta</b> ou <b>resultado acumulado</b> (aluguel de ações). Só posição é
            patrimônio de custódia; o resto serve para conferir o Sumário.
          </p>
        </Explicacao>
      </p>
      {cobertura.map((c, indice) => (
        <details className="pat-cobertura-btg__doc" key={c.documentoFisicoId} open={indice === 0} data-testid={`cobertura-btg-doc-${indice}`}>
          <summary>
            <span className="pat-cobertura-btg__doc-nome">Documento BTG com Sumário em {dataBr(c.dataFim)}</span>
            <BarraLeitura percentual={c.percentualLido} />
            <span data-testid={`cobertura-btg-doc-${indice}-percentual`}>
              {c.percentualLido === null ? 'cobertura não calculável' : `${c.percentualLido.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}% do declarado lido`}
            </span>
          </summary>
          <table className="ver-detalhes__tabela">
            <thead>
              <tr>
                <th>Mercado</th>
                <th>Natureza</th>
                <th>Declarado no Sumário</th>
                <th>Lido pelo Aureon</th>
                <th>Situação</th>
              </tr>
            </thead>
            <tbody>
              {c.itens.map((i) => (
                <tr key={i.mercado} data-testid={`cobertura-btg-doc-${indice}-${i.mercado}`}>
                  <td>{i.mercado}</td>
                  <td data-testid={`cobertura-btg-doc-${indice}-${i.mercado}-natureza`}>{i.natureza ? NATUREZA[i.natureza] : '—'}</td>
                  <td>{mascarar(formatarMoedaExibicao(i.declarado))}</td>
                  <td>{i.lido === null ? '—' : mascarar(formatarMoedaExibicao(i.lido))}</td>
                  <td>
                    <span className={`pat-cobertura-btg__marca pat-cobertura-btg__marca--${i.situacao}`} aria-hidden="true">{MARCA[i.situacao]}</span>
                    {ROTULO[i.situacao]}
                    {i.situacao === 'lido-parcial' && i.diferenca !== null ? ` (faltam ${mascarar(formatarMoedaExibicao(i.diferenca))})` : ''}
                    {i.componentes && (
                      <ul className="pat-cobertura-btg__componentes" data-testid={`cobertura-btg-doc-${indice}-${i.mercado}-componentes`}>
                        {i.componentes.map((k) => (
                          <li key={k.rotulo}>
                            {k.rotulo} ({NATUREZA[k.natureza]}): <span className="valor-inteiro">{mascarar(formatarMoedaExibicao(k.valor))}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
              <tr>
                <td>
                  <b>Total declarado</b>
                </td>
                <td />
                <td>{mascarar(formatarMoedaExibicao(c.totalDeclarado))}</td>
                <td>{mascarar(formatarMoedaExibicao(c.totalLido))}</td>
                <td data-testid={`cobertura-btg-doc-${indice}-total`}>{c.consolidavel ? 'completo' : 'total indisponível — há parte declarada não lida'}</td>
              </tr>
            </tbody>
          </table>
          {/*  (D4 mantida): a Previdência do BTG é lida só para conferência — o patrimônio informado vem da fonte Ativos (evita contar o mesmo plano duas vezes). */}
          {c.itens.some((i) => i.mercado === 'Previdência') && (
            <p className="modulo__nota" data-testid={`cobertura-btg-doc-${indice}-nota-previdencia`}>
              Previdência BTG: lida para conferência. O patrimônio informado vem da fonte Ativos.
              <Explicacao rotulo="Por que a Previdência BTG não soma">
                <p>A fonte Ativos já reúne seus planos; somar a Previdência deste extrato contaria o mesmo plano duas vezes.</p>
              </Explicacao>
            </p>
          )}
          {/* A diferença de alguns reais entre a soma das posições e o Sumário é o resultado acumulado do aluguel de ações. */}
          {c.itens.some((i) => i.mercado === 'Renda Variável') && (
            <p className="modulo__nota" data-testid={`cobertura-btg-doc-${indice}-nota-aluguel`}>
              Renda Variável do Sumário inclui o resultado acumulado do aluguel de ações, que não é posição. O patrimônio informado vem da fonte Ativos e não é afetado.
              <Explicacao rotulo="Por que a Renda Variável pode diferir do Sumário">
                <p>A soma só das posições pode diferir do Sumário em alguns reais. Quando o documento traz essa parcela, ela aparece separada na tabela acima.</p>
              </Explicacao>
            </p>
          )}
          {c.colunaAnterior && (
            <p className="modulo__nota" data-testid={`cobertura-btg-doc-${indice}-coluna-anterior`}>
              Coluna do mês anterior do Sumário ({dataBr(c.colunaAnterior.data)}), total {mascarar(formatarMoedaExibicao(c.colunaAnterior.totalBruto))}: {SITUACAO_COLUNA[c.colunaAnterior.situacao]}.
              {c.colunaAnterior.diferencas && c.colunaAnterior.diferencas.length > 0 && (
                <> Diferenças: {c.colunaAnterior.diferencas.map((d) => `${d.mercado} ${mascarar(formatarMoedaExibicao(d.diferenca))}`).join('; ')}.</>
              )}
            </p>
          )}
        </details>
      ))}
    </section>
  )
}
