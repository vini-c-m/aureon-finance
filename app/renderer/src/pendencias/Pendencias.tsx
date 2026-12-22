import type { ReactNode } from 'react'
import type { ExperienceDefinition, NavegacaoPayload } from '../experiences'
import { DOMINIO_DA_FONTE, type FonteDecisao, type NivelDecisao } from '../home/useDecisoesPendentes'
import { PendenciasVigenciaSantander } from './PendenciasVigenciaSantander'
import { PendenciasVigenciaBtg } from './PendenciasVigenciaBtg'
import { RevisaoFluxosContaBtg } from './RevisaoFluxosContaBtg'
import { FilaAtivosSemClassificacao } from '../patrimonio/FilaAtivosSemClassificacao'
import { ConciliacaoPagamentosCartao } from './ConciliacaoPagamentosCartao'
import { RendaPendenteQualificacao } from './RendaPendenteQualificacao'
import { RevisaoLoteCategorizacao, RevisaoPixSemFinalidade, RevisaoPixTedMaterial } from './RevisaoLoteCategorizacao'
import { PendenciasFaturasItau } from './PendenciasFaturasItau'
import { PendenciasFaturaC6 } from './PendenciasFaturaC6'
import { PendenciasOcr } from './PendenciasOcr'
import { OcrInterrompidos } from './OcrInterrompidos'
import { DocumentosRecusados } from './DocumentosRecusados'
import { ExtratosSobrepostos } from './ExtratosSobrepostos'
import { AtivosDivergentes } from './AtivosDivergentes'
import { NaturezasPagamento } from './NaturezasPagamento'
import { CreditosFaturaAmbiguos } from './CreditosFaturaAmbiguos'
import { AtivosSemTitular } from './AtivosSemTitular'
import { VersoesDocumento } from './VersoesDocumento'
import { PendenciasRevisaoSantander } from './PendenciasRevisaoSantander'
import { CartoesNovosSantander } from './CartoesNovosSantander'
import { ItensADecidir } from './ItensADecidir'
import { MesDosDocumentos } from './MesDosDocumentos'
import { usePendenciasDados } from './usePendenciasDados'
import { descricaoTipo } from './descricao-tipo'

export { descricaoTipo }

/**
 * Pendências — uma FILA DE DECISÕES. Representa SÓ exceção real: o que o Aureon genuinamente não consegue resolver
 * sozinho. Item estruturalmente válido sem decisão pendente nunca aparece aqui — é promovido automaticamente a
 * `entidade_definitiva` logo após o processamento (`app/application/promover-pendentes.ts`), sem clique humano.
 *
 * Esta é a LISTA COMPLETA em coluna única: continua sendo o que as gavetas de Despesas e de Patrimônio mostram (`escopo`/`embutida`). A rota
 * Pendências usa a `PendenciasCentral` (submódulos, cartões, filtros e painel), que hospeda os MESMOS componentes de decisão.
 *
 * Quatro tipos de decisão, cada um com a SUA regra e o SEU contrato (itens, vigência Santander, faturas Itaú, fatura C6): a
 * unificação é só visual — todos seguem a mesma gramática: problema → evidência → decisão/ação. O total do cabeçalho vem de
 * `comporDecisoes`, a mesma composição do selo da sidebar e da Home; "A classificar" NUNCA é decisão e aparece à parte.
 * Falha ao ler qualquer fonte nunca vira "Tudo certo".
 */

export const ROTULO_FONTE: Record<FonteDecisao, (n: number) => string> = {
  itens: (n) => `${n} ${n === 1 ? 'item' : 'itens'}`,
  btg: (n) => `${n} ${n === 1 ? 'extrato BTG em conflito' : 'extratos BTG em conflito'}`,
  santander: (n) => `${n} ${n === 1 ? 'mês de extratos Santander' : 'meses de extratos Santander'}`,
  itau: (n) => `${n} ${n === 1 ? 'grupo de faturas Itaú' : 'grupos de faturas Itaú'}`,
  c6: (n) => `${n} ${n === 1 ? 'fatura C6' : 'faturas C6'}`,
  competencia: (n) => `${n} ${n === 1 ? 'mês do documento' : 'meses dos documentos'}`,
  ocr: (n) => `${n} ${n === 1 ? 'fatura com linha de leitura incerta (OCR)' : 'faturas com linhas de leitura incerta (OCR)'}`,
  ocrConferir: (n) => `${n} ${n === 1 ? 'fatura (OCR) com linhas para conferir' : 'faturas (OCR) com linhas para conferir'}`,
  ocrInterrompido: (n) => `${n} ${n === 1 ? 'fatura com leitura OCR interrompida' : 'faturas com leitura OCR interrompida'}`,
  revisaoSantander: (n) => `${n} ${n === 1 ? 'fatura Santander com linhas incertas' : 'faturas Santander com linhas incertas'}`,
  rendaPendenteQualificacao: (n) => `${n} JCP BTG a confirmar`,
  ativosSemClassificacao: (n) => `${n} ${n === 1 ? 'ativo sem classificação' : 'ativos sem classificação'}`,
  fluxosContaBtg: (n) => `${n} ${n === 1 ? 'movimento da Conta BTG' : 'movimentos da Conta BTG'}`,
  pixTedMaterial: (n) => `${n} PIX/TED de R$ 5 mil ou mais sem finalidade`,
  documentosRecusados: (n) => `${n} ${n === 1 ? 'documento recusado' : 'documentos recusados'}`,
  extratosSobrepostos: (n) => `${n} ${n === 1 ? 'extrato sobreposto' : 'extratos sobrepostos'}`,
  ativosDivergentes: (n) => `${n} ${n === 1 ? 'carteira divergente' : 'carteiras divergentes'}`,
  naturezasPagamento: (n) => `${n} ${n === 1 ? 'boleto a esclarecer' : 'boletos a esclarecer'}`,
  creditosFaturaAmbiguos: (n) => `${n} ${n === 1 ? 'crédito de fatura a decidir' : 'créditos de fatura a decidir'}`,
  ativosSemTitular: (n) => `${n} ${n === 1 ? 'carteira sem titular' : 'carteiras sem titular'}`,
  versoesDocumento: (n) => `${n} ${n === 1 ? 'documento com versões repetidas' : 'documentos com versões repetidas'}`
}

/**
 * As MESMAS seções e fontes, vistas por domínio: Despesas (cartões, faturas, vigência e revisão Santander, OCR, classificação em lote
 * conciliação) e Patrimônio (investimentos, vigência/fluxos BTG, JCP, competência e liquidação). `todas` é a visão transversal (rota Pendências).
 * Nenhuma regra nova: só quais seções aparecem e quais decisões entram na contagem do recorte.
 */
export type EscopoPendencias = 'todas' | 'despesas' | 'patrimonio'
const TITULO_ESCOPO: Record<Exclude<EscopoPendencias, 'todas'>, string> = { despesas: 'Despesas', patrimonio: 'Patrimônio' }

/**
 * Segundo nível: revisões opcionais. Cada seção se esconde sozinha quando não há o que revisar; se NENHUMA aparecer, o título também some (CSS `:has`).
 * Nada aqui bloqueia o uso nem entra na contagem de "precisam de você".
 */
function NivelParaConferir({ children }: { children: ReactNode }) {
  return (
    <section id="pendencias-para-conferir" className="pend-nivel pend-nivel--conferir" data-testid="pendencias-nivel-conferir" aria-label="Para conferir quando quiser">
      <h2 className="pend-nivel__titulo">Para conferir quando quiser</h2>
      {children}
    </section>
  )
}

export function Pendencias({ onNavigate, onDecisaoBtgAplicada, escopo = 'todas', embutida = false }: { onNavigate?: (id: ExperienceDefinition['id'], payload?: NavegacaoPayload) => void; onDecisaoBtgAplicada?: () => void; escopo?: EscopoPendencias; embutida?: boolean } = {}) {
  const verDespesas = escopo !== 'patrimonio'
  const verPatrimonio = escopo !== 'despesas'
  const { resumo, itensErro, vigencia, btg, faturas, faturaC6, ocr, ocrInterrompido, revisaoSantander, rendaPendenteQualificacao, controleRevisaoSantander, competencias, aClassificar, carregando, carregar, aposAcao, todas, documentosRecusados, extratosSobrepostos, ativosDivergentes, naturezasPagamento, creditosFaturaAmbiguos, ativosSemTitular, versoesDocumento } = usePendenciasDados()

  // Recorte por domínio: só as decisões do domínio entram na contagem. `incompleto` segue o conjunto inteiro (conservador: nunca "Tudo certo" por engano).
  const doEscopo = escopo === 'todas' ? todas.decisoes : todas.decisoes.filter((d) => DOMINIO_DA_FONTE[d.fonte] === escopo)
  const soma = (nivel: NivelDecisao) => doEscopo.filter((d) => d.nivel === nivel).reduce((s, d) => s + d.quantidade, 0)
  const decisoes = escopo === 'todas' ? todas : { ...todas, decisoes: doEscopo, total: soma('precisa-de-voce'), paraConferir: soma('para-conferir') }

  if (carregando && !resumo && !itensErro) {
    return <p data-testid="pendencias-carregando">Carregando decisões…</p>
  }

  // Fatura OCR com linha de classe C (não lida com segurança) precisa de você; só classe B é conferência opcional.
  const ocrTemLinhaC = ocr !== undefined && ocr.estado === 'ok' && ocr.documentos.some((d) => d.resumo.classificacoes.C > 0)
  const incompleto = decisoes.incompleto
  // "Tudo certo" só com TODAS as fontes lidas e sem nenhuma decisão — nem pendente nem já registrada (decisões registradas
  // continuam visíveis: podem ser revisadas ou revogadas).
  const vigenciaVazia = vigencia.estado === 'ok' && vigencia.grupos.length === 0
  const faturasVazia = faturas.estado === 'ok' && faturas.grupos.length === 0 && faturas.semResolucao.length === 0 && faturas.correspondenciasOcr.length === 0
  const faturaC6Vazia = faturaC6.estado === 'ok' && faturaC6.pendentes.length === 0 && faturaC6.decisoesAtivas.length === 0
  const btgVazia = btg === undefined || (btg.estado === 'ok' && btg.conflitos.length === 0)
  const ocrVazia = ocr === undefined || (ocr.estado === 'ok' && ocr.documentos.length === 0)
  const ocrInterrompidoVazio = ocrInterrompido === undefined || (ocrInterrompido.estado === 'ok' && ocrInterrompido.documentos.length === 0)
  const revisaoSantanderVazia = revisaoSantander === undefined || (revisaoSantander.estado === 'ok' && revisaoSantander.documentos.length === 0)
  const rendaPendenteQualificacaoVazia = rendaPendenteQualificacao === undefined || (rendaPendenteQualificacao.estado === 'ok' && rendaPendenteQualificacao.pendentes.length === 0)
  const despesasVazia = vigenciaVazia && faturasVazia && faturaC6Vazia && ocrVazia && ocrInterrompidoVazio && revisaoSantanderVazia && controleRevisaoSantander.aberta === null
  // Versão escolhida pela regra ou por você não é decisão pendente, mas precisa continuar à mão para trocar ou desfazer.
  const versoesVazia = versoesDocumento === undefined || (versoesDocumento.estado === 'ok' && versoesDocumento.decididos.length === 0)
  const patrimonioVazio = btgVazia && rendaPendenteQualificacaoVazia && versoesVazia
  const tudoCerto = decisoes.total === 0 && !incompleto && (!verDespesas || despesasVazia) && (!verPatrimonio || patrimonioVazio)
  const linkClassificar = !embutida && verDespesas && aClassificar !== null && aClassificar > 0 && onNavigate && (
    <p className="pend-topo__classificar" data-testid="pendencias-a-classificar">
      <b>{aClassificar}</b> {aClassificar === 1 ? 'movimentação' : 'movimentações'} a classificar — não é uma decisão, é só organização.{' '}
      <button type="button" className="botao-link" onClick={() => onNavigate('movimentacoes')}>
        Ver em Despesas →
      </button>
    </p>
  )

  const secoesConferirSemDecisao = (
    <NivelParaConferir>
      {verDespesas && <ConciliacaoPagamentosCartao />}
      {verDespesas && <CartoesNovosSantander />}
      {verDespesas && <RevisaoLoteCategorizacao />}
      {verDespesas && <RevisaoPixSemFinalidade />}
      {verPatrimonio && <FilaAtivosSemClassificacao />}
      {verPatrimonio && <RevisaoFluxosContaBtg />}
    </NivelParaConferir>
  )

  if (tudoCerto && embutida) {
    // Sem decisão bloqueante, as revisões NÃO bloqueantes do domínio continuam acessíveis (cada uma some sozinha quando não há nada a revisar).
    return (
      <div className="pendencias pend pend--embutida" data-testid={`decisoes-${escopo}`}>
        <p className="home__nota" data-testid={`decisoes-${escopo}-vazio`}>
          Nenhuma decisão pendente em {TITULO_ESCOPO[escopo as Exclude<EscopoPendencias, 'todas'>]}.
        </p>
        {secoesConferirSemDecisao}
      </div>
    )
  }

  if (tudoCerto) {
    return (
      <div className="pendencias pend">
        <div className="estado-vazio estado-vazio--ok pendencias__vazio" data-testid="pendencias-vazio">
          <p className="estado-vazio__titulo">Tudo certo</p>
          <p className="estado-vazio__texto">Nenhuma decisão precisa de você agora.</p>
          <p className="estado-vazio__texto" data-testid="pendencias-verificadas">
            Verificadas: itens a decidir, versão em uso dos extratos Santander, versão em uso dos extratos BTG, faturas Itaú, faturas C6, revisões de fatura (OCR) e
            juros sobre capital próprio BTG a confirmar.
          </p>
        </div>
        {linkClassificar}
        {/* As revisões NÃO bloqueantes seguem acessíveis mesmo sem decisão obrigatória (cada uma some sozinha quando não há nada a revisar). */}
        {secoesConferirSemDecisao}
      </div>
    )
  }

  const nomeEscopo = embutida ? ` em ${TITULO_ESCOPO[escopo as Exclude<EscopoPendencias, 'todas'>]}` : ''
  return (
    <div className={embutida ? 'pendencias pend pend--embutida' : 'pendencias pend'} data-testid={embutida ? `decisoes-${escopo}` : undefined}>
      {/* ===== topo: quantas decisões exigem ação, de que tipo, e o que não é decisão ===== */}
      <header className="pend-topo" data-testid="pendencias-topo">
        <h2 className="pend-topo__titulo" data-testid="pendencias-cabecalho">
          {decisoes.total > 0
            ? `${decisoes.total} ${decisoes.total === 1 ? 'decisão precisa' : 'decisões precisam'} de você${nomeEscopo}`
            : incompleto
              ? 'Nenhuma decisão confirmada agora'
              : `Nenhuma decisão precisa de você agora${nomeEscopo}`}
        </h2>
        {decisoes.decisoes.some((d) => d.nivel === 'precisa-de-voce') && (
          <p className="pend-topo__tipos" data-testid="pendencias-tipos">
            {decisoes.decisoes.filter((d) => d.nivel === 'precisa-de-voce').map((d) => ROTULO_FONTE[d.fonte](d.quantidade)).join(' · ')}
          </p>
        )}
        {decisoes.paraConferir > 0 && (
          <p className="pend-topo__tipos" data-testid="pendencias-para-conferir-link">
            Há também {decisoes.paraConferir} {decisoes.paraConferir === 1 ? 'coisa' : 'coisas'} para conferir quando quiser — nada disso bloqueia seu uso.{' '}
            <a className="botao-link" href="#pendencias-para-conferir" onClick={(e) => { e.preventDefault(); document.getElementById('pendencias-para-conferir')?.scrollIntoView({ behavior: 'smooth' }) }}>
              Ver abaixo ↓
            </a>
          </p>
        )}
        {incompleto && (
          <p className="pend-topo__aviso" role="status" data-testid="pendencias-incompleto">
            Alguma fonte de decisão não pôde ser verificada agora — o total pode estar incompleto. Isso não significa que não haja decisões.
          </p>
        )}
        {linkClassificar}
        <details className="pend-ajuda" data-testid="pendencias-explicacao">
          <summary>Como funcionam estas decisões</summary>
          <p>
            Cada tipo de decisão tem a sua própria regra e é independente das outras: itens a decidir, versão em uso dos extratos Santander, faturas Itaú e faturas C6.
            O Aureon nunca escolhe por você quando o documento não prova a resposta, e nenhuma decisão apaga dados — confirmar apenas registra a sua escolha.
          </p>
        </details>
      </header>

      {verPatrimonio && itensErro && (
        <section className="pend-secao" data-testid="pendencias-itens-erro">
          <p className="alerta alerta--erro" role="alert">
            Não foi possível carregar os itens a decidir. Isso não significa que não haja nenhum.
          </p>
          <button type="button" className="botao-secundario" data-testid="pendencias-itens-tentar-de-novo" onClick={() => void carregar()}>
            Tentar de novo
          </button>
        </section>
      )}

      {verDespesas && <DocumentosRecusados dados={documentosRecusados} onAtualizar={aposAcao} onNavigate={onNavigate} />}
      {verDespesas && <ExtratosSobrepostos dados={extratosSobrepostos} onAtualizar={aposAcao} />}
      {verPatrimonio && <AtivosDivergentes dados={ativosDivergentes} onAtualizar={aposAcao} />}
      {verDespesas && <NaturezasPagamento dados={naturezasPagamento} onAtualizar={aposAcao} />}
      {verDespesas && <CreditosFaturaAmbiguos dados={creditosFaturaAmbiguos} onNavigate={onNavigate} />}
      {verPatrimonio && <AtivosSemTitular dados={ativosSemTitular} onAtualizar={aposAcao} />}
      {verPatrimonio && <VersoesDocumento dados={versoesDocumento} onAtualizar={aposAcao} />}

      {verPatrimonio && <MesDosDocumentos competencias={competencias} onNavigate={onNavigate} onTentarDeNovo={() => void carregar()} />}

      {/* ===== itens a decidir ===== */}
      {verPatrimonio && resumo && <ItensADecidir resumo={resumo} onAplicado={carregar} />}

      {verDespesas && <PendenciasVigenciaSantander dados={vigencia} onAtualizar={aposAcao} />}
      {verPatrimonio && btg !== undefined && <PendenciasVigenciaBtg dados={btg} onAtualizar={aposAcao} onDecidido={onDecisaoBtgAplicada} />}
      {verDespesas && <PendenciasFaturasItau dados={faturas} onAtualizar={aposAcao} />}
      {verDespesas && <PendenciasFaturaC6 dados={faturaC6} onAtualizar={aposAcao} />}
      {/* PIX/TED sem finalidade de valor material — primeiro nível (mesma contagem do selo) */}
      {verDespesas && <RevisaoPixTedMaterial />}
      {verDespesas && <OcrInterrompidos onAtualizar={aposAcao} />}
      {verDespesas && ocr !== undefined && ocrTemLinhaC && <PendenciasOcr dados={ocr} onAtualizar={aposAcao} />}

      {/* ===== segundo nível: nunca bloqueia nada, não entra no selo da sidebar nem no "precisam de você" da Home ===== */}
      <NivelParaConferir>
        {verDespesas && ocr !== undefined && !ocrTemLinhaC && <PendenciasOcr dados={ocr} onAtualizar={aposAcao} />}
        {verDespesas && revisaoSantander !== undefined && <PendenciasRevisaoSantander dados={revisaoSantander} onAtualizar={aposAcao} controle={controleRevisaoSantander} />}
        {verPatrimonio && rendaPendenteQualificacao !== undefined && <RendaPendenteQualificacao dados={rendaPendenteQualificacao} onAtualizar={aposAcao} />}
        {verDespesas && <ConciliacaoPagamentosCartao />}
        {verDespesas && <CartoesNovosSantander />}
        {verDespesas && <RevisaoLoteCategorizacao />}
        {verDespesas && <RevisaoPixSemFinalidade />}
        {verPatrimonio && <FilaAtivosSemClassificacao />}
        {verPatrimonio && <RevisaoFluxosContaBtg />}
      </NivelParaConferir>
    </div>
  )
}
