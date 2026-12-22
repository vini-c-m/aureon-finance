import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { MotionConfig, motion } from 'motion/react'
import CountUp from '../animacoes/CountUp'
import type { ExperienceDefinition, NavegacaoPayload } from '../experiences'
import { GavetaLateral } from '../grupo/GavetaLateral'
import { DOMINIO_DA_FONTE, type DominioDecisao } from '../home/useDecisoesPendentes'
import { useLarguraConteudo } from '../painel/useLarguraConteudo'
import { FilaAtivosSemClassificacao } from '../patrimonio/FilaAtivosSemClassificacao'
import { CartoesNovosSantander } from './CartoesNovosSantander'
import { ConciliacaoPagamentosCartao } from './ConciliacaoPagamentosCartao'
import { ItensADecidir } from './ItensADecidir'
import { MesDosDocumentos } from './MesDosDocumentos'
import { OcrInterrompidos } from './OcrInterrompidos'
import { DocumentosRecusados } from './DocumentosRecusados'
import { ExtratosSobrepostos } from './ExtratosSobrepostos'
import { AtivosDivergentes } from './AtivosDivergentes'
import { NaturezasPagamento } from './NaturezasPagamento'
import { CreditosFaturaAmbiguos } from './CreditosFaturaAmbiguos'
import { AtivosSemTitular } from './AtivosSemTitular'
import { VersoesDocumento } from './VersoesDocumento'
import { PendenciasFaturaC6 } from './PendenciasFaturaC6'
import { PendenciasFaturasItau } from './PendenciasFaturasItau'
import { PendenciasOcr } from './PendenciasOcr'
import { PendenciasRevisaoSantander } from './PendenciasRevisaoSantander'
import { PendenciasVigenciaBtg } from './PendenciasVigenciaBtg'
import { PendenciasVigenciaSantander } from './PendenciasVigenciaSantander'
import { RendaPendenteQualificacao } from './RendaPendenteQualificacao'
import { RevisaoFluxosContaBtg } from './RevisaoFluxosContaBtg'
import { RevisaoLoteCategorizacao, RevisaoPixSemFinalidade, RevisaoPixTedMaterial } from './RevisaoLoteCategorizacao'
import {
  ABAS_CENTRAL, DESCRICAO_ABA, FILTROS_PADRAO, NATUREZA_DA_FONTE, ROTULO_ABA, ROTULO_NATUREZA, SUBMODULOS, SUBMODULO_DA_FONTE,
  cartoesSemMes, estadoDasFontes, filtrosAtivos, mesesDisponiveis, montarCartoes, passaFiltros, totaisPor, totalDe,
  type AbaCentral, type CartaoPendencia, type FiltroModulo, type FiltroSituacao, type FiltrosCentral, type IdCartao, type NaturezaPendencia, type Submodulo
} from './submodulos'
import { usePendenciasDados, type DadosPendencias } from './usePendenciasDados'
import './central.css'
import { Explicacao } from '../comunicacao/Explicacao'

/**
 * Central de Pendências (rota): quatro submódulos, cartões, filtros e painel de detalhes. Só APRESENTAÇÃO: as decisões acontecem nos MESMOS componentes de sempre,
 * hospedados na gaveta (`GavetaLateral`) ou no painel fixo (largura de conteúdo >= 1600 px). Contagens = `comporDecisoes` (a mesma do selo e da Home); as seções fora
 * da contagem não recebem número; falha de leitura nunca vira "nenhuma pendência". As gavetas de Despesas e de Patrimônio continuam usando a lista completa (`Pendencias`).
 */
export const BREAKPOINT_PAINEL_FIXO = 1600
const MES_ROTULO = (m: string) => `${m.slice(5)}/${m.slice(0, 4)}`

const ROTULO_DOMINIO: Record<DominioDecisao, string> = { despesas: 'Despesas', patrimonio: 'Patrimônio' }
const SITUACOES: Array<[FiltroSituacao, string]> = [['abertas', 'Abertas'], ['precisa', 'Precisa de você'], ['conferir', 'Para conferir'], ['registradas', 'Registradas']]
const CORES_SUB: Record<Submodulo, string> = { 'despesas-receitas': 'var(--cor-grafico-1)', patrimonio: 'var(--cor-info)', documentos: 'var(--cor-atencao-texto)' }
const unidade = (n: number) => (n === 1 ? 'decisão' : 'decisões')

function ChipNivel({ c }: { c: CartaoPendencia }) {
  if (c.estado === 'registrada') return <span className="pc-chip pc-chip--ok">✓ Decisão registrada</span>
  if (c.estado === 'erro') return <span className="pc-chip pc-chip--erro">! Não lida</span>
  return c.nivel === 'precisa-de-voce' ? <span className="pc-chip pc-chip--p">◆ Precisa de você</span> : <span className="pc-chip pc-chip--c">◇ Para conferir</span>
}

function Cartao({ c, indice, selecionado, onAbrir }: { c: CartaoPendencia; indice: number; selecionado: boolean; onAbrir: (id: IdCartao) => void }) {
  const acao = c.estado === 'registrada' ? 'Rever' : c.nivel === 'precisa-de-voce' ? 'Resolver' : 'Conferir'
  return (
    <motion.li initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, delay: Math.min(indice, 8) * 0.04, ease: [0.33, 1, 0.68, 1] }}>
      <button
        type="button"
        className={`pc-card${c.nivel === 'para-conferir' ? ' pc-card--c' : ''}${c.estado === 'registrada' ? ' pc-card--reg' : ''}${c.estado === 'erro' ? ' pc-card--erro' : ''}`}
        data-testid={`pc-cartao-${c.id}`}
        data-cartao={c.id}
        aria-current={selecionado ? 'true' : undefined}
        aria-label={`${c.titulo}. ${c.estado === 'registrada' ? 'Decisão registrada' : c.estado === 'erro' ? 'Fonte não lida' : c.nivel === 'precisa-de-voce' ? 'Precisa de você' : 'Para conferir'}${c.foraDaContagem ? '. Fora da contagem' : ''}. ${acao}`}
        onClick={() => onAbrir(c.id)}
      >
        <span className="pc-card__chips">
          <ChipNivel c={c} />
          <span className="pc-chip">{ROTULO_DOMINIO[c.dominio]}</span>
          <span className="pc-chip">{ROTULO_NATUREZA[c.natureza]}</span>
          {c.foraDaContagem && <span className="pc-chip pc-chip--x">fora da contagem</span>}
        </span>
        <span className="pc-card__t">{c.titulo}</span>
        <span className="pc-card__r">{c.resumo}</span>
        <span className="pc-card__rod">
          {c.quantidade !== null ? <span className="pc-card__q">{c.quantidade}<small>{unidade(c.quantidade)}</small></span> : <span />}
          <span className="pc-card__go">{acao} →</span>
        </span>
      </button>
    </motion.li>
  )
}

function Linha({ c, onAbrir }: { c: CartaoPendencia; onAbrir: (id: IdCartao) => void }) {
  const acao = c.estado === 'registrada' ? 'Rever' : c.nivel === 'precisa-de-voce' ? 'Resolver' : 'Conferir'
  return (
    <li className={`pc-lin${c.nivel === 'para-conferir' ? ' pc-lin--c' : ''}`}>
      <ChipNivel c={c} />
      <div className="pc-lin__t">
        <b>{c.titulo}</b>
        <span>{ROTULO_ABA[c.submodulo]} · {ROTULO_DOMINIO[c.dominio]}{c.foraDaContagem ? ' · fora da contagem' : ''}</span>
      </div>
      {c.quantidade !== null ? <span className="pc-lin__q" aria-label={`${c.quantidade} ${unidade(c.quantidade)}`}>{c.quantidade}</span> : <span />}
      <button type="button" className={c.nivel === 'precisa-de-voce' && c.estado === 'aberta' ? 'botao-primario' : 'botao-secundario'} data-testid={`pc-abrir-${c.id}`} onClick={() => onAbrir(c.id)} aria-label={`${acao}: ${c.titulo}`}>
        {acao}
      </button>
    </li>
  )
}

/** O componente de decisão REAL da fonte, sem alteração — a mesma ação, a mesma evidência e a mesma salvaguarda de sempre. */
function Hospedado({ id, d, onNavigate, onDecisaoBtgAplicada }: { id: IdCartao; d: DadosPendencias; onNavigate?: (id: ExperienceDefinition['id'], payload?: NavegacaoPayload) => void; onDecisaoBtgAplicada?: () => void }) {
  let conteudo: ReactNode = null
  switch (id) {
    case 'itens':
      conteudo = (
        <>
          {d.itensErro && (
            <section className="pend-secao" data-testid="pendencias-itens-erro">
              <p className="alerta alerta--erro" role="alert">Não foi possível carregar os itens a decidir. Isso não significa que não haja nenhum.</p>
              <button type="button" className="botao-secundario" data-testid="pendencias-itens-tentar-de-novo" onClick={() => void d.carregar()}>Tentar de novo</button>
            </section>
          )}
          {d.resumo && <ItensADecidir resumo={d.resumo} onAplicado={d.carregar} />}
        </>
      )
      break
    case 'documentosRecusados': conteudo = <DocumentosRecusados dados={d.documentosRecusados} onAtualizar={d.aposAcao} onNavigate={onNavigate} />; break
    case 'extratosSobrepostos': conteudo = <ExtratosSobrepostos dados={d.extratosSobrepostos} onAtualizar={d.aposAcao} />; break
    case 'ativosDivergentes': conteudo = <AtivosDivergentes dados={d.ativosDivergentes} onAtualizar={d.aposAcao} />; break
    case 'naturezasPagamento': conteudo = <NaturezasPagamento dados={d.naturezasPagamento} onAtualizar={d.aposAcao} />; break
    case 'creditosFaturaAmbiguos': conteudo = <CreditosFaturaAmbiguos dados={d.creditosFaturaAmbiguos} onNavigate={onNavigate} />; break
    case 'ativosSemTitular': conteudo = <AtivosSemTitular dados={d.ativosSemTitular} onAtualizar={d.aposAcao} />; break
    case 'versoesDocumento': conteudo = <VersoesDocumento dados={d.versoesDocumento} onAtualizar={d.aposAcao} />; break
    case 'competencia': conteudo = <MesDosDocumentos competencias={d.competencias} onNavigate={onNavigate} onTentarDeNovo={() => void d.carregar()} />; break
    case 'santander': conteudo = <PendenciasVigenciaSantander dados={d.vigencia} onAtualizar={d.aposAcao} />; break
    case 'btg': conteudo = d.btg !== undefined ? <PendenciasVigenciaBtg dados={d.btg} onAtualizar={d.aposAcao} onDecidido={onDecisaoBtgAplicada} /> : null; break
    case 'itau': conteudo = <PendenciasFaturasItau dados={d.faturas} onAtualizar={d.aposAcao} />; break
    case 'c6': conteudo = <PendenciasFaturaC6 dados={d.faturaC6} onAtualizar={d.aposAcao} />; break
    case 'pixTedMaterial': conteudo = <RevisaoPixTedMaterial />; break
    case 'ocrInterrompido': conteudo = <OcrInterrompidos onAtualizar={d.aposAcao} />; break
    case 'ocr':
    case 'ocrConferir': conteudo = d.ocr !== undefined ? <PendenciasOcr dados={d.ocr} onAtualizar={d.aposAcao} /> : null; break
    case 'revisaoSantander': conteudo = d.revisaoSantander !== undefined ? <PendenciasRevisaoSantander dados={d.revisaoSantander} onAtualizar={d.aposAcao} controle={d.controleRevisaoSantander} /> : null; break
    case 'rendaPendenteQualificacao': conteudo = d.rendaPendenteQualificacao !== undefined ? <RendaPendenteQualificacao dados={d.rendaPendenteQualificacao} onAtualizar={d.aposAcao} /> : null; break
    case 'ativosSemClassificacao': conteudo = <FilaAtivosSemClassificacao />; break
    case 'fluxosContaBtg': conteudo = <RevisaoFluxosContaBtg />; break
    case 'conciliacaoCartao': conteudo = <ConciliacaoPagamentosCartao />; break
    case 'cartoesNovos': conteudo = <CartoesNovosSantander />; break
    case 'loteCategorizacao': conteudo = <RevisaoLoteCategorizacao />; break
    case 'pixSemFinalidade': conteudo = <RevisaoPixSemFinalidade />; break
    default: {
      // exaustivo: um cartão novo sem componente hospedado não compila
      const semComponente: never = id
      void semComponente
    }
  }
  return (
    <div className="pendencias pend pend--embutida pc-hospedado" data-testid={`pc-hospedado-${id}`}>
      {conteudo}
    </div>
  )
}

function Filtros({ f, onMudar, abaCartoes, meses }: { f: FiltrosCentral; onMudar: (p: Partial<FiltrosCentral>) => void; abaCartoes: CartaoPendencia[]; meses: string[] }) {
  const visiveis = abaCartoes.filter((c) => passaFiltros(c, f)).length
  const foraMes = cartoesSemMes(abaCartoes, f)
  const naturezas = Object.keys(ROTULO_NATUREZA) as NaturezaPendencia[]
  return (
    <section className="pc-filtros" aria-label="Filtros" data-testid="pc-filtros">
      <fieldset className="pc-filtros__g">
        <legend className="pc-filtros__r">Módulo</legend>
        <div className="pc-seg">
          {([['todos', 'Todos'], ['despesas', 'Despesas'], ['patrimonio', 'Patrimônio']] as Array<[FiltroModulo, string]>).map(([v, r]) => (
            <button key={v} type="button" aria-pressed={f.modulo === v} data-testid={`pc-f-modulo-${v}`} onClick={() => onMudar({ modulo: v })}>{r}</button>
          ))}
        </div>
      </fieldset>
      <fieldset className="pc-filtros__g">
        <legend className="pc-filtros__r">Situação</legend>
        <div className="pc-seg">
          {SITUACOES.map(([v, r]) => (
            <button key={v} type="button" aria-pressed={f.situacao === v} data-testid={`pc-f-situacao-${v}`} onClick={() => onMudar({ situacao: v })}>{r}</button>
          ))}
        </div>
      </fieldset>
      <div className="pc-filtros__g">
        <label className="pc-filtros__r" htmlFor="pc-f-natureza">Natureza</label>
        <select id="pc-f-natureza" value={f.natureza} onChange={(e) => onMudar({ natureza: e.target.value as FiltrosCentral['natureza'] })}>
          <option value="todas">Todas</option>
          {naturezas.map((n) => <option key={n} value={n}>{ROTULO_NATUREZA[n]}</option>)}
        </select>
      </div>
      {meses.length > 0 && (
        <div className="pc-filtros__g">
          <label className="pc-filtros__r" htmlFor="pc-f-mes">Mês</label>
          <select id="pc-f-mes" value={f.mes} onChange={(e) => onMudar({ mes: e.target.value })}>
            <option value="todos">Todos</option>
            {meses.map((m) => <option key={m} value={m}>{MES_ROTULO(m)}</option>)}
          </select>
        </div>
      )}
      {filtrosAtivos(f) && <button type="button" className="botao-link" data-testid="pc-f-limpar" onClick={() => onMudar({ ...FILTROS_PADRAO })}>Limpar filtros</button>}
      <span className="pc-filtros__res" aria-live="polite" data-testid="pc-filtros-resultado">
        Mostrando {visiveis} de {abaCartoes.length}{foraMes > 0 ? ` · ${foraMes} sem mês ficam de fora` : ''}
      </span>
    </section>
  )
}

export function PendenciasCentral({ onNavigate, onDecisaoBtgAplicada }: { onNavigate?: (id: ExperienceDefinition['id'], payload?: NavegacaoPayload) => void; onDecisaoBtgAplicada?: () => void } = {}) {
  const d = usePendenciasDados()
  const [aba, setAba] = useState<AbaCentral>('visao-geral')
  const [filtros, setFiltros] = useState<FiltrosCentral>(FILTROS_PADRAO)
  const [aberto, setAberto] = useState<IdCartao | null>(null)
  const { largura } = useLarguraConteudo()
  const largo = largura !== null && largura >= BREAKPOINT_PAINEL_FIXO
  const tituloPainel = useRef<HTMLHeadingElement>(null)
  const origemFoco = useRef<string | null>(null)
  const vistos = useRef(new Map<IdCartao, CartaoPendencia>())

  // painel fixo: o foco vai para o título ao abrir (a gaveta cuida do foco por conta própria)
  useEffect(() => {
    if (largo && aberto) tituloPainel.current?.focus()
  }, [largo, aberto])

  if (d.carregando && !d.resumo && !d.itensErro) return <p data-testid="pendencias-carregando">Carregando decisões…</p>

  const decisoes = d.todas
  const cartoes = montarCartoes({ ...d, revisaoSantanderAberta: d.controleRevisaoSantander.aberta !== null })
  const meses = mesesDisponiveis(cartoes)
  const naAba = (a: AbaCentral) => (a === 'visao-geral' ? cartoes : cartoes.filter((c) => c.submodulo === a))
  const porSub = totaisPor(decisoes.decisoes, (f) => SUBMODULO_DA_FONTE[f])
  const porDominio = totaisPor(decisoes.decisoes, (f) => DOMINIO_DA_FONTE[f])
  const porNatureza = totaisPor(decisoes.decisoes, (f) => NATUREZA_DA_FONTE[f])
  const incompleto = decisoes.incompleto
  const tudoCerto = decisoes.total === 0 && !incompleto
  const fontes = estadoDasFontes(d)
  for (const c of cartoes) vistos.current.set(c.id, c)
  // Depois de uma decisão o cartão pode sair da lista: o detalhe aberto continua mostrando o resultado até a pessoa fechar.
  const aberta = aberto === null ? null : (cartoes.find((c) => c.id === aberto) ?? vistos.current.get(aberto) ?? null)

  const abrir = (id: IdCartao) => {
    origemFoco.current = id
    setAberto(id)
  }
  const fechar = () => {
    const id = origemFoco.current
    setAberto(null)
    void d.aposAcao()
    if (id) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-cartao="${id}"], [data-testid="pc-abrir-${id}"]`)?.focus())
  }
  const mudarFiltros = (p: Partial<FiltrosCentral>) => setFiltros((f) => ({ ...f, ...p }))
  const alternar = <K extends 'modulo' | 'natureza'>(k: K, v: FiltrosCentral[K]) => setFiltros((f) => ({ ...f, [k]: f[k] === v ? FILTROS_PADRAO[k] : v }))

  const teclasAbas = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = ABAS_CENTRAL.indexOf(aba)
    let n = i
    if (e.key === 'ArrowRight') n = (i + 1) % ABAS_CENTRAL.length
    else if (e.key === 'ArrowLeft') n = (i + ABAS_CENTRAL.length - 1) % ABAS_CENTRAL.length
    else if (e.key === 'Home') n = 0
    else if (e.key === 'End') n = ABAS_CENTRAL.length - 1
    else return
    e.preventDefault()
    setAba(ABAS_CENTRAL[n]!)
    requestAnimationFrame(() => document.getElementById(`pc-aba-${ABAS_CENTRAL[n]}`)?.focus())
  }

  const cabecalho =
    decisoes.total > 0 ? `${decisoes.total} ${decisoes.total === 1 ? 'decisão precisa' : 'decisões precisam'} de você` : incompleto ? 'Nenhuma decisão confirmada agora' : 'Nenhuma decisão precisa de você agora'

  const primeiraAberta = cartoes.find((c) => c.nivel === 'precisa-de-voce' && c.estado === 'aberta')

  const detalhe = aberta && (
    <div className="pc-det" data-testid="pc-detalhe" data-navegacao-rapida-bloqueada="true">
      <div className="pc-det__cab">
        <div>
          <ChipNivel c={aberta} /> <span className="pc-chip">{ROTULO_DOMINIO[aberta.dominio]}</span>
          <h3 ref={tituloPainel} tabIndex={-1}>{aberta.titulo}</h3>
          <p className="pc-det__sub">{ROTULO_ABA[aberta.submodulo]} · {ROTULO_NATUREZA[aberta.natureza]}{aberta.foraDaContagem ? ' · fora da contagem' : ''}</p>
        </div>
        {largo && <button type="button" className="botao-secundario" onClick={fechar} aria-label="Fechar detalhes" data-testid="pc-detalhe-fechar">×</button>}
      </div>
      <Hospedado id={aberta.id} d={d} onNavigate={onNavigate} onDecisaoBtgAplicada={onDecisaoBtgAplicada} />
    </div>
  )

  const visaoGeral = (
    <div className="pc-bento" data-testid="pc-visao-geral">
      <section className="pc-tile pc-tile--hero h5" aria-labelledby="pc-t-precisa">
        <h3 id="pc-t-precisa">Precisa de você</h3>
        {tudoCerto ? (
          <div className="pc-tudo" data-testid="pendencias-vazio">
            <h3>Tudo certo</h3>
            <p>Nenhuma decisão precisa de você agora.</p>
            <p className="pc-leg" data-testid="pendencias-verificadas">Todas as fontes de decisão foram verificadas.</p>
          </div>
        ) : (
          <>
            <div className="pc-grande" data-testid="pc-total">
              <CountUp para={decisoes.total} texto={String(decisoes.total)} formatador={(n) => String(Math.round(n))} />
              <small>{unidade(decisoes.total)}</small>
            </div>
            <div className="pc-pilha" role="img" aria-label={`Distribuição por submódulo: ${SUBMODULOS.map((s) => `${ROTULO_ABA[s]} ${totalDe(porSub[s]).precisa}`).join(', ')}`}>
              {SUBMODULOS.map((s) => <i key={s} style={{ flexGrow: totalDe(porSub[s]).precisa || 0.0001, background: CORES_SUB[s] }} />)}
            </div>
            <ul className="pc-leglist">
              {SUBMODULOS.map((s) => (
                <li key={s}><span className="k"><i style={{ background: CORES_SUB[s] }} />{ROTULO_ABA[s]}</span><b>{totalDe(porSub[s]).precisa}</b></li>
              ))}
            </ul>
            {primeiraAberta && <div><button type="button" className="botao-primario" data-testid="pc-resolver-primeira" onClick={() => abrir(primeiraAberta.id)}>Resolver a primeira</button></div>}
          </>
        )}
        <p className="pc-leg">Unidade: decisões humanas distintas. Não soma valores entre domínios.</p>
      </section>

      <section className="pc-tile h7" aria-labelledby="pc-t-fila">
        <h3 id="pc-t-fila">Fila de prioridades <span className="pc-leg">mesma ordem da lista completa · “Precisa de você”</span></h3>
        {(() => {
          const fila = cartoes.filter((c) => c.nivel === 'precisa-de-voce' && c.estado !== 'registrada' && passaFiltros(c, filtros)).slice(0, 5)
          return fila.length > 0 ? <ul className="pc-fila" data-testid="pc-fila">{fila.map((c) => <Linha key={c.id} c={c} onAbrir={abrir} />)}</ul> : <p className="pc-vazio">Nenhuma decisão obrigatória aberta com estes filtros.</p>
        })()}
      </section>

      <section className="pc-tile s12" aria-labelledby="pc-t-sub">
        <h3 id="pc-t-sub">Submódulos</h3>
        <div className="pc-sub3">
          {SUBMODULOS.map((s) => {
            const t = totalDe(porSub[s])
            const fora = cartoes.filter((c) => c.submodulo === s && c.foraDaContagem).length
            return (
              <button key={s} type="button" data-testid={`pc-ir-${s}`} onClick={() => setAba(s)} aria-label={`Abrir ${ROTULO_ABA[s]}: ${t.precisa} precisam de você, ${t.conferir} para conferir${fora ? `, mais ${fora} seções fora da contagem` : ''}`}>
                <b>{ROTULO_ABA[s]}</b>
                <span className="pc-leg">{DESCRICAO_ABA[s]}</span>
                <span className="n">
                  <span className="pc-chip pc-chip--p">◆ {t.precisa}</span>
                  <span className="pc-chip pc-chip--c">◇ {t.conferir}</span>
                  {fora > 0 && <span className="pc-chip pc-chip--x">+{fora} fora da contagem</span>}
                </span>
              </button>
            )
          })}
        </div>
      </section>

      <section className="pc-tile s4" aria-labelledby="pc-t-origem">
        <h3 id="pc-t-origem">Por origem</h3>
        <ul className="pc-rank">
          {(['despesas', 'patrimonio'] as DominioDecisao[]).map((dom) => {
            const t = totalDe(porDominio[dom])
            const max = Math.max(1, ...(['despesas', 'patrimonio'] as DominioDecisao[]).map((x) => totalDe(porDominio[x]).precisa + totalDe(porDominio[x]).conferir))
            return (
              <li key={dom}>
                <button type="button" aria-pressed={filtros.modulo === dom} data-testid={`pc-origem-${dom}`} onClick={() => alternar('modulo', dom)}>
                  <span>{ROTULO_DOMINIO[dom]}</span><span className="b"><i style={{ width: `${((t.precisa + t.conferir) / max) * 100}%` }} /></span><b>{t.precisa}+{t.conferir}</b>
                </button>
              </li>
            )
          })}
        </ul>
        <p className="pc-leg">◆ precisa de você + ◇ para conferir · clique para filtrar</p>
      </section>

      <section className="pc-tile s4" aria-labelledby="pc-t-natureza">
        <h3 id="pc-t-natureza">Por natureza</h3>
        <ul className="pc-rank">
          {(Object.keys(ROTULO_NATUREZA) as NaturezaPendencia[]).filter((n) => porNatureza[n] !== undefined).map((n) => {
            const t = totalDe(porNatureza[n])
            const max = Math.max(1, ...Object.values(porNatureza).map((x) => (x ? x.precisa + x.conferir : 0)))
            return (
              <li key={n}>
                <button type="button" aria-pressed={filtros.natureza === n} data-testid={`pc-natureza-${n}`} onClick={() => alternar('natureza', n)}>
                  <span>{ROTULO_NATUREZA[n]}</span><span className="b"><i style={{ width: `${((t.precisa + t.conferir) / max) * 100}%` }} /></span><b>{t.precisa + t.conferir}</b>
                </button>
              </li>
            )
          })}
        </ul>
        <p className="pc-leg">Contagem oficial; seções fora da contagem não entram.</p>
      </section>

      <section className="pc-tile s4" aria-labelledby="pc-t-fontes">
        <h3 id="pc-t-fontes">Consultas de pendências</h3>
        {(() => {
          // "itens a decidir" não é mais produzido pelo motor; a consulta só é citada se falhar (nunca some em silêncio).
          const consultas = (Object.keys(fontes) as Array<keyof typeof fontes>).filter((f) => f !== 'ocrConferir' && !(f === 'itens' && fontes[f] === 'ok'))
          const falhas = consultas.filter((f) => fontes[f] !== 'ok')
          const item = (f: keyof typeof fontes) => (
            <li key={f} data-estado={fontes[f]}>{NOMES_FONTE_CURTO[f]}{fontes[f] === 'erro' ? ' · não lida' : fontes[f] === 'ausente' ? ' · indisponível' : ''}</li>
          )
          return (
            <>
              <p className="pc-consultas__resumo" data-testid="pc-fontes-resumo">
                <b>{falhas.length === 0 && !incompleto ? `Todas as ${consultas.length} consultas responderam.` : `${consultas.length - falhas.length} de ${consultas.length} consultas responderam.`}</b>{' '}
                <Explicacao rotulo="O que estas consultas confirmam" testId="pc-fontes-explicacao">
                  <p>Isto diz se o Aureon conseguiu procurar pendências de cada tipo, não se os documentos do mês foram importados.</p>
                </Explicacao>
              </p>
              {falhas.length > 0 && <ul className="pc-status" data-testid="pc-fontes-falhas" aria-label="Consultas sem resposta">{falhas.map(item)}</ul>}
              {incompleto && <p className="pc-leg">Consulta com erro nunca vira “nenhuma pendência”.</p>}
              <details className="pc-consultas__det">
                <summary data-testid="pc-fontes-ver">Ver consultas</summary>
                <ul className="pc-status" data-testid="pc-fontes">{consultas.map(item)}</ul>
              </details>
            </>
          )
        })()}
      </section>

      <section className="pc-tile s8" aria-labelledby="pc-t-conferir">
        <h3 id="pc-t-conferir">Para conferir quando quiser <span className="pc-leg">{decisoes.paraConferir} na contagem · nunca bloqueia nada</span></h3>
        {(() => {
          const lista = cartoes.filter((c) => c.nivel === 'para-conferir' && c.estado !== 'registrada' && passaFiltros(c, filtros))
          return lista.length > 0 ? (
            <ul className="pc-fila" data-testid="pc-conferir">
              {lista.slice(0, 6).map((c) => <Linha key={c.id} c={c} onAbrir={abrir} />)}
              {lista.length > 6 && <li className="pc-leg">+ {lista.length - 6} nos submódulos.</li>}
            </ul>
          ) : <p className="pc-vazio">Nada para conferir com estes filtros.</p>
        })()}
      </section>

      {onNavigate && d.aClassificar !== null && d.aClassificar > 0 && (
        <section className="pc-tile s4" aria-labelledby="pc-t-classificar">
          <h3 id="pc-t-classificar">A classificar</h3>
          <p className="pc-nota" data-testid="pendencias-a-classificar">
            <b>{d.aClassificar}</b> {d.aClassificar === 1 ? 'movimentação' : 'movimentações'} a classificar — não é uma decisão, é só organização.{' '}
            <button type="button" className="botao-link" onClick={() => onNavigate('movimentacoes')}>Ver em Despesas →</button>
          </p>
        </section>
      )}
    </div>
  )

  const subModulo = (s: Submodulo) => {
    const todas = cartoes.filter((c) => c.submodulo === s)
    const lista = todas.filter((c) => passaFiltros(c, filtros))
    const precisa = lista.filter((c) => c.nivel === 'precisa-de-voce' && c.estado !== 'registrada')
    const conferir = lista.filter((c) => c.nivel === 'para-conferir' && c.estado !== 'registrada')
    const registradas = lista.filter((c) => c.estado === 'registrada')
    const t = totalDe(porSub[s])
    const fora = todas.filter((c) => c.foraDaContagem).length
    let i = 0
    const grade = (itens: CartaoPendencia[]) => (
      <ul className="pc-cards">{itens.map((c) => <Cartao key={c.id} c={c} indice={i++} selecionado={aberto === c.id} onAbrir={abrir} />)}</ul>
    )
    const mostraPrecisa = filtros.situacao !== 'conferir' && filtros.situacao !== 'registradas'
    const mostraConferir = filtros.situacao !== 'precisa' && filtros.situacao !== 'registradas'
    const mostraReg = filtros.situacao === 'abertas' || filtros.situacao === 'registradas'
    return (
      <div className="pc-sub" data-testid={`pc-sub-${s}`}>
        <p className="pc-leg" style={{ margin: 0 }}>{DESCRICAO_ABA[s]}</p>
        {mostraPrecisa && (
          <>
            <div className="pc-secao-h"><h3>Precisa de você</h3><span className="pc-leg">{t.precisa} na contagem · bloqueia o uso real até você decidir</span></div>
            {precisa.length > 0 ? grade(precisa) : <p className="pc-vazio">{incompleto ? 'Nenhuma decisão confirmada agora — alguma fonte não pôde ser lida.' : t.precisa === 0 ? 'Nada obrigatório aqui.' : 'Nenhuma decisão obrigatória com estes filtros.'}</p>}
          </>
        )}
        {mostraConferir && (
          <>
            <div className="pc-secao-h"><h3>Para conferir quando quiser</h3><span className="pc-leg">{t.conferir} na contagem{fora > 0 ? ` · +${fora} seções fora da contagem` : ''} · nunca bloqueia nada</span></div>
            {conferir.length > 0 ? grade(conferir) : <p className="pc-vazio">Nada para conferir com estes filtros.</p>}
          </>
        )}
        {mostraReg && (registradas.length > 0 || filtros.situacao === 'registradas') && (
          <>
            <div className="pc-secao-h"><h3>Decisões registradas</h3><span className="pc-leg">continuam visíveis para revisão ou revogação</span></div>
            {registradas.length > 0 ? grade(registradas) : <p className="pc-vazio">Nenhuma decisão registrada com estes filtros.</p>}
          </>
        )}
      </div>
    )
  }

  const corpo = (
    <div className="pc__principal">
      <header className="pc-cab" data-testid="pendencias-topo">
        <h2 data-testid="pendencias-cabecalho">{cabecalho}</h2>
        <p>{incompleto ? 'Alguma fonte de decisão não pôde ser verificada agora — o total pode estar incompleto. Isso não significa que não haja decisões.' : decisoes.total > 0 ? 'O Aureon já resolveu o que pôde determinar com segurança. Nenhuma decisão apaga dados — confirmar apenas registra a sua escolha.' : 'O Aureon nunca escolhe por você quando o documento não prova a resposta.'}</p>
      </header>
      {incompleto && (
        <p className="pc-aviso" role="status" data-testid="pendencias-incompleto">
          Alguma fonte de decisão não pôde ser verificada agora — o total pode estar incompleto. <button type="button" className="botao-link" onClick={() => void d.carregar()}>Tentar de novo</button>
        </p>
      )}
      <div className="pc-abas" role="tablist" aria-label="Submódulos de Pendências" onKeyDown={teclasAbas}>
        {ABAS_CENTRAL.map((a) => {
          const n = a === 'visao-geral' ? { p: decisoes.total, c: decisoes.paraConferir } : { p: totalDe(porSub[a]).precisa, c: totalDe(porSub[a]).conferir }
          return (
            <button key={a} type="button" role="tab" id={`pc-aba-${a}`} className="pc-aba" aria-selected={aba === a} aria-controls={`pc-painel-${a}`} tabIndex={aba === a ? 0 : -1} data-testid={`pc-aba-${a}`} onClick={() => setAba(a)}>
              {ROTULO_ABA[a]}
              <span className={`pc-aba__n${n.p > 0 ? ' pc-aba__n--p' : ''}`} aria-label={n.p > 0 ? `${n.p} precisam de você` : `${n.c} para conferir`}>{n.p > 0 ? n.p : n.c}</span>
            </button>
          )
        })}
      </div>
      <Filtros f={filtros} onMudar={mudarFiltros} abaCartoes={naAba(aba)} meses={meses} />
      <div role="tabpanel" id={`pc-painel-${aba}`} aria-labelledby={`pc-aba-${aba}`} tabIndex={-1} data-testid={`pc-painel-${aba}`}>
        {aba === 'visao-geral' ? visaoGeral : subModulo(aba)}
      </div>
    </div>
  )

  return (
    <MotionConfig reducedMotion="user">
      <div className={`pc${largo ? ' pc--largo' : ''}`} data-testid="pendencias-central" data-layout={largo ? 'largo' : 'vertical'}>
        {corpo}
        {largo && (
          <aside className="pc__painel" aria-label="Detalhes da decisão" data-testid="pc-painel">
            {detalhe ?? (
              <div className="pc-painel-vazio">
                <h3>Detalhes da decisão</h3>
                <p>Escolha uma decisão para ver a pergunta, a evidência, as alternativas e a ação — sem sair desta tela.</p>
              </div>
            )}
          </aside>
        )}
      </div>
      {!largo && aberta && (
        <GavetaLateral id="pendencias-central" titulo={aberta.titulo} subtitulo={`${ROTULO_ABA[aberta.submodulo]} · ${ROTULO_NATUREZA[aberta.natureza]}${aberta.foraDaContagem ? ' · fora da contagem' : ''}`} rodape={<span />} dica="Esc fecha · decisões só são registradas quando você confirma" onFechar={fechar}>
          <Hospedado id={aberta.id} d={d} onNavigate={onNavigate} onDecisaoBtgAplicada={onDecisaoBtgAplicada} />
        </GavetaLateral>
      )}
    </MotionConfig>
  )
}

const NOMES_FONTE_CURTO: Record<string, string> = {
  itens: 'Itens a decidir', santander: 'Extratos Santander', btg: 'Extratos BTG', itau: 'Faturas Itaú', c6: 'Faturas C6', ocr: 'OCR (leitura)', ocrInterrompido: 'OCR interrompido',
  revisaoSantander: 'Revisão Santander', rendaPendenteQualificacao: 'JCP BTG', ativosSemClassificacao: 'Ativos sem classificação', fluxosContaBtg: 'Conta BTG', pixTedMaterial: 'PIX/TED material', competencia: 'Mês dos documentos',
  documentosRecusados: 'Documentos recusados',
  extratosSobrepostos: 'Extratos sobrepostos',
  ativosDivergentes: 'Carteiras divergentes',
  naturezasPagamento: 'Boletos a esclarecer',
  creditosFaturaAmbiguos: 'Créditos de fatura',
  ativosSemTitular: 'Carteiras sem titular',
  versoesDocumento: 'Versões repetidas'
}
