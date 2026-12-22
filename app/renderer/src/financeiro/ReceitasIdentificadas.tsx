import { AvisoSuspensaoBtg } from '../AvisoSuspensaoBtg'
import type { GrupoReceitaIdentificadaIpc, MotivoGrupoReceitaIpc, ReceitasIdentificadasIpc, SituacaoGrupoReceitaIpc, TipoReceitaNaoContempladoIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'

/**
 * Receitas identificadas do mês — PARCIAL. O renderer só APRESENTA o DTO: nenhum cálculo de
 * dinheiro, nenhuma regra financeira e nenhuma interpretação de texto — só o enum de situação/motivo do backend é
 * traduzido. Grupo indisponível mostra a situação e nunca "R$ 0,00"; a soma se chama "Receitas identificadas — parcial"
 * e os tipos ainda não contemplados são sempre declarados.
 */
const ROTULO_GRUPO: Record<GrupoReceitaIdentificadaIpc['grupo'], string> = {
  Salario: 'Salário identificado',
  Dividendos: 'Dividendos e JCP',
  RendimentosFii: 'Rendimentos de FIIs',
  RendimentosAcoes: 'Rendimentos de ações',
  ReceitasManuais: 'Outras receitas (cadastro manual)'
}

const ROTULO_SITUACAO: Record<SituacaoGrupoReceitaIpc, string> = {
  disponivel: 'Disponível',
  'cobertura-parcial': 'Cobertura parcial',
  'ausencia-nao-confirmada': 'Ausência não confirmada',
  'identidade-bloqueada': 'Identidade de conta bloqueada',
  'processamento-desatualizado': 'Processamento desatualizado'
}

const TEXTO_MOTIVO: Record<MotivoGrupoReceitaIpc, string> = {
  'sem-extrato-vigente': 'Nenhum extrato BTG em uso foi importado.',
  'periodo-fora-da-cobertura': 'O mês está fora do período coberto pelos extratos BTG importados.',
  'sem-renda-com-cobertura-parcial': 'O extrato cobre só parte do mês e não trouxe crédito deste tipo — não é possível afirmar que não houve.',
  'conflito-de-vigencia': 'Há extrato BTG em conflito de versão neste mês: ele não é somado e pode conter proventos. Resolva em Pendências.',
  'identidade-bloqueada': 'A identidade das contas BTG não permite ler os proventos. Não é zero.',
  'vigencia-santander-nao-confirmada': 'Ainda não está definido qual extrato Santander vale neste mês: nenhum crédito Santander entra aqui.',
  'sem-movimentacoes-no-mes': 'Não há movimentações organizadas neste mês.',
  'nenhum-credito-classificado-como-salario': 'Nenhum crédito do mês está classificado como Receitas / Salário.',
  'processamento-pendente': 'Há itens já extraídos aguardando processamento: o valor pode estar incompleto.',
  'leitura-falhou': 'Não foi possível ler esta fonte agora. Não é zero.',
  'cobertura-parcial-do-mes': 'O extrato cobre só parte do mês: podem existir outros créditos.',
  'receitas-manuais-pendentes': 'Há receita manual que não entra na soma (coincidência pendente de decisão, vinculada a um crédito documental ou fonte indisponível): decida em "Outras receitas", abaixo.'
}

const ROTULO_NAO_CONTEMPLADO: Record<TipoReceitaNaoContempladoIpc, string> = {
  'aluguel-acoes': 'Aluguel de ações',
  'renda-opcoes': 'Renda com Opções',
  'renda-acoes-brasil': 'Renda com Ações Brasil',
  'renda-acoes-internacionais': 'Renda com Ações Internacionais',
  'renda-cripto': 'Renda com Cripto',
  'outras-receitas': 'outras receitas'
}

function LinhaGrupo({ grupo, mascarar }: { grupo: GrupoReceitaIdentificadaIpc; mascarar: (t: string) => string }) {
  return (
    <li data-testid={`financeiro-receitas-grupo-${grupo.grupo}`} data-situacao={grupo.situacao}>
      <div className="distribuicao-categorias__cabecalho">
        <span>{ROTULO_GRUPO[grupo.grupo]}</span>
        <span className={grupo.total === null ? 'selo-situacao' : undefined} data-testid={`financeiro-receitas-grupo-${grupo.grupo}-valor`}>
          {grupo.total === null ? 'Indisponível' : `${mascarar(formatarMoedaExibicao(grupo.total))} • ${grupo.quantidade} ${grupo.quantidade === 1 ? 'crédito' : 'créditos'}`}
        </span>
      </div>
      <p className="movimentacoes__nota-compacta" data-testid={`financeiro-receitas-grupo-${grupo.grupo}-situacao`}>
        <b>{ROTULO_SITUACAO[grupo.situacao]}.</b>
        {grupo.motivo !== null && <> {TEXTO_MOTIVO[grupo.motivo]}</>}
        {grupo.processamentoDesatualizado && grupo.situacao !== 'processamento-desatualizado' && ' O processamento deste documento está desatualizado.'}
        {grupo.situacao === 'processamento-desatualizado' && ' O valor vem de uma versão anterior do processamento; enviar o documento de novo o atualiza.'}
      </p>
    </li>
  )
}

export function ReceitasIdentificadas({ receitas, mascarar }: { receitas: ReceitasIdentificadasIpc; mascarar: (t: string) => string }) {
  if (receitas.grupos.length === 0) return null
  return (
    <section className="card" data-testid="financeiro-receitas">
      <h2>Receitas identificadas — parcial</h2>
      <AvisoSuspensaoBtg cobertura={receitas.coberturaBtg} />
      <p className="card__numero" data-testid="financeiro-receitas-total">
        {receitas.totalParcial === null ? 'Sem valor confirmado' : mascarar(formatarMoedaExibicao(receitas.totalParcial))}
      </p>
      <p className="movimentacoes__nota-compacta" data-testid="financeiro-receitas-resumo">
        {receitas.gruposComValor === 0 ? (
          <>
            Nenhum grupo com valor confirmado.
            {receitas.gruposIndisponiveis > 0 && ` ${receitas.gruposIndisponiveis} ${receitas.gruposIndisponiveis === 1 ? 'grupo indisponível' : 'grupos indisponíveis'} — isso não é zero.`}
          </>
        ) : (
          <>
            {receitas.gruposComValor} {receitas.gruposComValor === 1 ? 'grupo com valor' : 'grupos com valor'}
            {receitas.gruposIndisponiveis > 0 && ` · ${receitas.gruposIndisponiveis} ${receitas.gruposIndisponiveis === 1 ? 'grupo indisponível' : 'grupos indisponíveis'} (não somado como zero)`}
            . Soma parcial — não é toda a receita do mês.
          </>
        )}
      </p>
      <ul className="distribuicao-categorias movimentacoes__lista-outras">
        {receitas.grupos.map((g) => (
          <LinhaGrupo key={g.grupo} grupo={g} mascarar={mascarar} />
        ))}
      </ul>
      <p className="movimentacoes__nota-compacta" data-testid="financeiro-receitas-nao-contemplados">
        Ainda não contemplados: {receitas.tiposNaoContemplados.map((t) => ROTULO_NAO_CONTEMPLADO[t]).join(', ')}.
      </p>
    </section>
  )
}
