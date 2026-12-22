import { formatarMoedaExibicao } from '../format'

/**
 * Patrimônio + Evolução (contexto 1 da Home V3-C.1). O valor é SÓ o patrimônio identificado autorizado pelo contrato
 * (`resumoCarteira.patrimonioTotal`, fonte "Ativos", `competenciaMensal: false`): por isso nenhum mês é associado a
 * ele — o mês de `patrimonio.mesesDisponiveis` não prova a data-base do "Ativos".
 * Quando o backend prova o mês do documento (`patrimonioTotal.referencia = mes-do-documento`), a legenda rotula a posição com o mês; a série mês a mês segue
 * em Patrimônio (exibi-la na Home é decisão pendente do usuário) e o texto diz isso, sem afirmar que o mês não existe.
 *
 * A evolução por competência NÃO existe como contrato seguro (nenhum histórico patrimonial temporal comprovado):
 * o espaço existe, mas declara a indisponibilidade — nunca repete o mesmo total, interpola ou fabrica snapshots.
 */
export function HomePatrimonio({
  total,
  quantidadePosicoes,
  textoIndisponivel,
  periodoRotulo = null,
  aoVerEvolucao,
  mascarar
}: {
  /** `null` = patrimônio indisponível (nunca R$ 0,00). */
  total: string | null
  quantidadePosicoes: number
  textoIndisponivel: string
  /** Mês (já formatado) da posição exibida, SÓ quando o backend o provou; `null` mantém o texto histórico. */
  periodoRotulo?: string | null
  /** Leva ao gráfico de evolução em Patrimônio › Visão geral. Só há atalho quando o mês da posição está provado. */
  aoVerEvolucao?: () => void
  mascarar: (t: string) => string
}) {
  const formatado = total === null ? null : formatarMoedaExibicao(total)
  const negativo = formatado?.startsWith('- ') ?? false
  const corpo = formatado?.replace(/^- /, '').replace('R$ ', '') ?? ''
  const [inteiro = '', centavos = ''] = corpo.split(',')
  const oculto = mascarar('__sonda__') !== '__sonda__'

  return (
    <section className="home3__bl home3-pat" aria-label="Patrimônio" data-testid="home-hero-patrimonio">
      <div className="home3-pat__lado">
        <span className="home3__rot">Patrimônio identificado</span>
        {total !== null ? (
          <>
            <div className="home3-pat__valor" data-testid="home-hero-patrimonio-valor">
              {oculto ? (
                mascarar('')
              ) : (
                <>
                  {negativo && '−'}
                  <span className="home3-pat__moeda">R$</span>{' '}
                  {inteiro}
                  <span className="home3-pat__cent">,{centavos}</span>
                </>
              )}
            </div>
            <p className="home3-pat__ctx" data-testid="home-hero-patrimonio-legenda">
              Informado pela fonte <b>Ativos</b>{periodoRotulo ? ` · posição de ${periodoRotulo}` : ''} · {quantidadePosicoes} {quantidadePosicoes === 1 ? 'posição' : 'posições'}
            </p>
            <p className="home3-pat__ctx2" data-testid="home-hero-patrimonio-ressalva">Outras fontes permanecem separadas em Patrimônio.</p>
          </>
        ) : (
          <p className="home3-pat__indisp" data-testid="home-hero-patrimonio-indisponivel">
            {textoIndisponivel}
          </p>
        )}
      </div>

      <div className="home3-pat__graf">
        <div className="home3__gh home3__gh--graf">
          <h3>Evolução por mês</h3>
        </div>
        <div className="home3-pat__evol" data-testid="home-evolucao-indisponivel">
          {periodoRotulo && aoVerEvolucao ? (
            <button type="button" className="botao-secundario" data-testid="home-ver-evolucao" onClick={aoVerEvolucao}>
              Ver evolução mensal em Patrimônio →
            </button>
          ) : (
            <>
              <b>Evolução indisponível</b>
              <span>Ainda não há mês comprovado suficiente para formar a série. O valor ao lado não pertence a um mês específico.</span>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
