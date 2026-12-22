import { useCallback, useEffect, useMemo, useState } from 'react'
import type { GrupoRevisaoLoteIpc, HistoricoContraparteIpc, LoteRecenteIpc, PreviaLoteIpc, ResultadoAprendizadoIpc, RevisaoLoteIpc, TaxonomiaEntradaIpc } from '../../../application/ipc-contract'
import { ROTULO_TIPO_ECONOMICO } from '../classificacao/ClassificacaoEditor'
import { formatarDataExibicao, formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { BotaoRevisarDepois, useAdiadas } from './RevisarDepois'
import { avisarClassificacaoMudou, EVENTO_CLASSIFICACAO_MUDOU } from '../home/useDecisoesPendentes'

/**
 * O que "Lembrar esta escolha" realmente faz (prévia, simulada pela mesma gravação) e fez (resultado). Tradução do enum do backend; nunca anuncia memorização
 * quando a regra fica suspensa, candidata ou protegida por uma regra financeira.
 */
const ATIVA_DEPOIS: ReadonlySet<ResultadoAprendizadoIpc> = new Set(['criada', 'ativada', 'atualizada', 'confirmada'])
function textoPreviaLembrar(situacao: ResultadoAprendizadoIpc): string {
  if (ATIVA_DEPOIS.has(situacao)) return 'O Aureon vai lembrar esta escolha: os próximos movimentos idênticos serão classificados sozinhos (você pode esquecer a regra depois).'
  if (situacao === 'reaprendida') return 'O Aureon vai voltar a lembrar este padrão, agora com esta escolha: os próximos movimentos idênticos serão classificados sozinhos.'
  if (situacao === 'candidata') return 'O Aureon vai guardar este padrão como sugestão; ele só classifica sozinho depois de uma segunda decisão sua compatível.'
  if (situacao === 'registrada-protegida') return 'O padrão será registrado, mas movimentos iguais ainda podem seguir uma regra financeira protegida: ele não classificará sozinho.'
  if (situacao === 'candidata-suspensa' || situacao === 'nao-memorizada-conflito' || situacao === 'suspensa' || situacao === 'suspensa-contradicao') return 'Esta escolha não será memorizada: há decisões suas diferentes para este padrão. Só os movimentos marcados serão classificados.'
  return 'Este padrão não pode ser lembrado com segurança: só os movimentos marcados serão classificados.'
}
function textoResultadoLembrar(r: ResultadoAprendizadoIpc): string {
  if (ATIVA_DEPOIS.has(r)) return 'O Aureon lembrará desta escolha em movimentos semelhantes.'
  if (r === 'reaprendida') return 'O Aureon voltou a lembrar este padrão, agora com esta escolha.'
  if (r === 'candidata') return 'O Aureon precisa de mais uma decisão compatível para memorizar este padrão.'
  if (r === 'registrada-protegida') return 'O padrão foi registrado, mas movimentos iguais ainda podem seguir uma regra financeira protegida.'
  if (r === 'candidata-suspensa' || r === 'nao-memorizada-conflito' || r === 'suspensa' || r === 'suspensa-contradicao') return 'Esta escolha não foi memorizada: há decisões suas diferentes para este padrão.'
  return 'Esta escolha não pôde ser memorizada.'
}

/**
 * Revisão em lote da classificação (Pacote 2B). O backend agrupa SOMENTE movimentos comprovadamente equivalentes, ordena por quantos
 * movimentos cada decisão resolve (nunca pelo valor) e valida tudo; aqui só se apresenta, se coleta UMA escolha por grupo e se devolve com a impressão do
 * estado visto. Toda decisão passa por prévia (com a quantidade afetada) e confirmação, é atômica e reversível e nunca sobrescreve decisão sua anterior.
 * O lote NÃO ensina regra automática por padrão: só se você marcar "Lembrar esta escolha" (uma única decisão, desfeita junto se você desfizer o lote).
 * Grupo não seguro (nome cortado pelo banco, conta-salário) e movimento que você já recusou antes começam DESMARCADOS. Falha de leitura aparece como erro.
 *
 * Escopo 'sem-finalidade' (acesso permanente): os PIX/TED cuja finalidade ninguém identificou e que estão abaixo da materialidade NÃO são pendência obrigatória, mas ficam todos aqui — por pessoa, com
 * filtros de contraparte, período e entrada/saída, histórico da contraparte e a MESMA decisão em lote (prévia, exceções, confirmação, desfazer). Nada some, nada é classificado sem você.
 */

const NATUREZAS = ['TransferenciaInterna', 'PagamentoFatura', 'AporteInvestimento', 'ResgateInvestimento', 'Estorno'] as const
const POR_PAGINA = 10
const reais = (decimal: string) => formatarMoedaExibicao(decimal)

function novaChave(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
}

type Dados = Extract<RevisaoLoteIpc, { estado: 'ok' }>
type Estado = { tipo: 'carregando' } | { tipo: 'erro' } | { tipo: 'pronto'; dados: Dados }

interface Rascunho {
  categoria: string
  subcategoria: string
  natureza: string
  excluidos: Set<string>
  /** "Lembrar esta escolha" (opt-in): o exemplo do grupo ensina o padrão. */
  lembrar: boolean
  previa: Extract<PreviaLoteIpc, { resultado: 'ok' }> | null
  chave: string
}
const rascunhoVazio = (): Rascunho => ({ categoria: '', subcategoria: '', natureza: '', excluidos: new Set(), lembrar: false, previa: null, chave: novaChave() })

const SENTIDO: Record<GrupoRevisaoLoteIpc['sentido'], string> = { saida: 'Saídas', entrada: 'Entradas', indefinido: 'Sentido indefinido' }
const pct = (a: number, b: number) => (b === 0 ? '0' : ((100 * a) / b).toFixed(1).replace('.', ','))

/** 'pix-material' = só os grupos de PIX/TED sem finalidade de valor material (decisão que precisa de você); 'obrigatorias' passa a mostrar os demais grupos. */
type EscopoRevisao = 'obrigatorias' | 'sem-finalidade' | 'pix-material'
type DirecaoFiltro = 'todas' | 'entrada' | 'saida'
const normalizarBusca = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()

export function RevisaoLoteCategorizacao({ escopo = 'obrigatorias' }: { escopo?: EscopoRevisao } = {}) {
  const semFinal = escopo === 'sem-finalidade'
  const material = escopo === 'pix-material'
  const { mascarar } = useValoresOcultos()
  const [estado, setEstado] = useState<Estado>({ tipo: 'carregando' })
  const [taxonomia, setTaxonomia] = useState<TaxonomiaEntradaIpc[]>([])
  const [aberto, setAberto] = useState<string | null>(null)
  const [rascunho, setRascunho] = useState<Rascunho>(rascunhoVazio)
  const [ocupado, setOcupado] = useState(false)
  const [mensagem, setMensagem] = useState('')
  const [aviso, setAviso] = useState('')
  const [visiveis, setVisiveis] = useState(POR_PAGINA)
  const [desfazendo, setDesfazendo] = useState<string | null>(null)
  const adiadas = useAdiadas()
  const [busca, setBusca] = useState('')
  const [direcao, setDirecao] = useState<DirecaoFiltro>('todas')
  const [de, setDe] = useState('')
  const [ate, setAte] = useState('')
  const [historico, setHistorico] = useState<{ ref: string; dados: HistoricoContraparteIpc | 'carregando' } | null>(null)

  const api = window.aureon?.revisaoLote

  const carregar = useCallback(async () => {
    if (!api?.obter) return
    try {
      const r = await api.obter()
      setEstado(r.estado === 'ok' ? { tipo: 'pronto', dados: r } : { tipo: 'erro' })
    } catch {
      setEstado({ tipo: 'erro' })
    }
  }, [api])

  useEffect(() => {
    const aoMudar = () => void carregar()
    window.addEventListener(EVENTO_CLASSIFICACAO_MUDOU, aoMudar)
    return () => window.removeEventListener(EVENTO_CLASSIFICACAO_MUDOU, aoMudar)
  }, [carregar])

  useEffect(() => {
    void carregar()
    Promise.resolve(window.aureon?.taxonomia?.listar?.())
      .then((t) => setTaxonomia(Array.isArray(t) ? t : []))
      .catch(() => setTaxonomia([]))
  }, [carregar])

  const categorias = useMemo(() => [...new Set(taxonomia.map((t) => t.categoria))].sort((a, b) => a.localeCompare(b, 'pt-BR')), [taxonomia])
  const subcategorias = useMemo(() => taxonomia.filter((t) => t.categoria === rascunho.categoria).map((t) => t.subcategoria).sort((a, b) => a.localeCompare(b, 'pt-BR')), [taxonomia, rascunho.categoria])

  if (!api?.obter) return null
  if (estado.tipo === 'carregando') return null
  if (estado.tipo === 'erro') {
    return (
      <section className="pend-secao" data-testid="revisao-lote-erro">
        <p className="alerta alerta--erro" role="alert">
          Não foi possível ler os movimentos sem classificação. Isso não significa que não haja nada a revisar.
        </p>
        <button type="button" className="botao-secundario" onClick={() => void carregar()}>
          Tentar de novo
        </button>
      </section>
    )
  }

  const d = estado.dados
  const todosOsGrupos = semFinal ? (d.semFinalidade ?? []) : material ? d.grupos.filter((g) => g.pixTedMaterial === true) : d.grupos.filter((g) => g.pixTedMaterial !== true)
  if (material && todosOsGrupos.length === 0) return null
  if (semFinal ? todosOsGrupos.length === 0 : todosOsGrupos.length === 0 && d.lotes.length === 0 && (d.resumo.semFinalidade ?? 0) === 0) return null
  const r = d.resumo
  // Filtros do escopo "sem finalidade": contraparte (texto), entrada/saída e período. O período também define quais movimentos do grupo começam marcados.
  const dentroDoPeriodo = (data: string) => (de === '' || data >= de) && (ate === '' || data <= ate)
  const termo = normalizarBusca(busca)
  const grupos = semFinal
    ? todosOsGrupos.filter((g) => (termo === '' || normalizarBusca(g.rotulo).includes(termo)) && (direcao === 'todas' || g.sentido === direcao) && g.membros.some((m) => dentroDoPeriodo(m.data)))
    : todosOsGrupos
  // Toda decisão aplicada ou desfeita avisa as outras seções, o selo do menu, o cabeçalho das pendências e o grupo Despesas (totais e contagens relêem na hora).
  const notificar = avisarClassificacaoMudou

  const alvoDoRascunho = () =>
    rascunho.natureza !== ''
      ? { categoria: null, subcategoria: null, tipoEconomico: rascunho.natureza }
      : { categoria: rascunho.categoria || null, subcategoria: rascunho.subcategoria || null, tipoEconomico: null }

  const pedido = (g: GrupoRevisaoLoteIpc) => ({ grupoRef: g.ref, impressao: g.impressao, alvo: alvoDoRascunho(), excluirMembros: [...rascunho.excluidos], lembrar: rascunho.lembrar && g.ensina !== null })

  const abrir = (g: GrupoRevisaoLoteIpc) => {
    setMensagem('')
    setAviso('')
    setAberto(g.ref)
    // Grupo NÃO seguro (nome cortado, conta-salário) começa sem nenhum movimento marcado; movimento que você já recusou antes também fica de fora.
    const fora = g.membros.filter((m) => !g.seguro || m.excecao || (semFinal && !dentroDoPeriodo(m.data))).map((m) => m.ref)
    setRascunho({ ...rascunhoVazio(), categoria: g.sugestao?.categoria ?? '', subcategoria: g.sugestao?.subcategoria ?? '', excluidos: new Set(fora) })
  }

  const fechar = () => {
    setAberto(null)
    setRascunho(rascunhoVazio())
  }

  const verPrevia = async (g: GrupoRevisaoLoteIpc) => {
    setOcupado(true)
    setMensagem('')
    try {
      const p = await api.previa(pedido(g))
      if (p.resultado === 'ok') setRascunho((x) => ({ ...x, previa: p }))
      else {
        setMensagem(p.mensagem)
        if (p.requerRevisao) await carregar()
      }
    } catch {
      setMensagem('Não foi possível falar com o aplicativo. Nada foi alterado.')
    } finally {
      setOcupado(false)
    }
  }

  const aplicar = async (g: GrupoRevisaoLoteIpc) => {
    setOcupado(true)
    setMensagem('')
    try {
      const res = await api.aplicar({ ...pedido(g), chaveSolicitacao: rascunho.chave })
      if (res.resultado === 'aplicado') {
        setAviso(`Decisão aplicada a ${res.aplicados} ${res.aplicados === 1 ? 'movimento' : 'movimentos'}.${res.aprendizado ? ` ${textoResultadoLembrar(res.aprendizado)}` : ''} Você pode desfazer em "Decisões em lote recentes" (em Pendências).`)
        fechar()
        notificar()
      } else if (res.resultado === 'recusado') setMensagem(res.mensagem)
    } catch {
      setMensagem('Não foi possível falar com o aplicativo. Nada foi alterado. Confira o estado atual e tente de novo.')
    } finally {
      try {
        await carregar()
      } finally {
        setOcupado(false)
      }
    }
  }

  /**
   * Aceita de uma vez só as sugestões que vêm de uma decisão SUA anterior que virou regra aprendida (fonte confiável) em grupos sem alerta de leitura.
   * Cada grupo passa pela MESMA prévia e aplicação de sempre (com impressão do estado visto), então nada muda sem validação do backend, e cada lote
   * continua reversível em "Decisões em lote recentes". Sugestão inferida só por semelhança nunca entra aqui.
   */
  const confiaveis = semFinal || material ? [] : todosOsGrupos.filter((g) => g.sugestao?.fonte === 'regra-aprendida' && !g.possivelmenteTruncado && !g.creditoContaSalario && !adiadas.adiada('lote', g.ref))
  const aceitarConfiaveis = async () => {
    setOcupado(true)
    setMensagem('')
    setAviso('')
    let grupos = 0
    let movimentos = 0
    let ignorados = 0
    try {
      for (const g of confiaveis) {
        const alvo = { categoria: g.sugestao!.categoria, subcategoria: g.sugestao!.subcategoria, tipoEconomico: null }
        const base = { grupoRef: g.ref, impressao: g.impressao, alvo, excluirMembros: g.membros.filter((m) => m.excecao).map((m) => m.ref) }
        const p = await api.previa(base)
        if (p.resultado !== 'ok') { ignorados++; continue }
        const res = await api.aplicar({ ...base, chaveSolicitacao: novaChave() })
        if (res.resultado === 'aplicado') { grupos++; movimentos += res.aplicados } else ignorados++
      }
      if (grupos > 0) notificar()
      setAviso(`${grupos} ${grupos === 1 ? 'grupo aceito' : 'grupos aceitos'} (${movimentos} ${movimentos === 1 ? 'movimento' : 'movimentos'}).${ignorados > 0 ? ` ${ignorados} ficaram para você decidir porque mudaram ou pedem conferência.` : ''} Você pode desfazer em "Decisões em lote recentes".`)
    } catch {
      if (grupos > 0) notificar()
      setMensagem('Não foi possível concluir tudo. O que já foi aplicado pode ser desfeito em "Decisões em lote recentes".')
    } finally {
      try {
        await carregar()
      } finally {
        setOcupado(false)
      }
    }
  }

  const desfazer = async (l: LoteRecenteIpc) => {
    setOcupado(true)
    setMensagem('')
    try {
      const res = await api.desfazer({ loteRef: l.ref, chaveSolicitacao: novaChave() })
      if (res.resultado === 'revertido') {
        notificar()
        setAviso(
          res.naoRevertidos > 0
            ? `${res.revertidos} desfeitos. ${res.naoRevertidos} não foram desfeitos porque você os alterou depois: a sua decisão mais recente foi mantida.`
            : `${res.revertidos} ${res.revertidos === 1 ? 'movimento voltou' : 'movimentos voltaram'} ao estado anterior.${res.regraDesativada ? ' O que o Aureon tinha lembrado desta escolha também foi desativado.' : ''}`
        )
      } else if (res.resultado === 'recusado') setMensagem(res.mensagem)
    } catch {
      setMensagem('Não foi possível falar com o aplicativo. Nada foi alterado.')
    } finally {
      setDesfazendo(null)
      try {
        await carregar()
      } finally {
        setOcupado(false)
      }
    }
  }

  const verHistorico = async (g: GrupoRevisaoLoteIpc) => {
    if (historico?.ref === g.ref) {
      setHistorico(null)
      return
    }
    setHistorico({ ref: g.ref, dados: 'carregando' })
    try {
      setHistorico({ ref: g.ref, dados: await api.historicoContraparte({ grupoRef: g.ref }) })
    } catch {
      setHistorico({ ref: g.ref, dados: { estado: 'recusado', mensagem: 'Não foi possível falar com o aplicativo. Nada foi alterado.' } })
    }
  }

  const rotuloAlvo = (l: LoteRecenteIpc) => (l.tipoEconomico && !l.categoria ? (ROTULO_TIPO_ECONOMICO[l.tipoEconomico] ?? l.tipoEconomico) : `${l.categoria} · ${l.subcategoria}`)

  const totalSemFinalidade = todosOsGrupos.reduce((s, g) => s + g.quantidade, 0)
  const Envoltorio = semFinal ? 'details' : 'div'

  return (
    <section className="pend-secao" data-testid={semFinal ? 'revisao-sem-finalidade' : material ? 'revisao-pix-material' : 'revisao-lote'} aria-label={semFinal ? 'PIX e TED sem finalidade identificada' : material ? 'PIX e TED de R$ 5 mil ou mais sem finalidade' : 'Classificar movimentos em lote'}>
      {material && (
        <>
          <header className="pend-secao__cab">
            <h2 data-testid="revisao-pix-material-cabecalho">
              {d.resumo.pixTedMateriais?.quantidade ?? todosOsGrupos.reduce((s, g) => s + g.quantidade, 0)} PIX/TED de R$ 5 mil ou mais sem finalidade
            </h2>
            <span className="pend-secao__origem">Precisa de você</span>
          </header>
          <p className="pend-decisao__resumo" data-testid="revisao-pix-material-explicacao">
            O documento não diz para que serviram estes PIX e TED{d.resumo.pixTedMateriais ? ` (${mascarar(reais(d.resumo.pixTedMateriais.valor))} no total)` : ''}. Pelo valor, o Aureon não decide sozinho: diga o que cada um foi (receita, despesa,
            transferência entre suas contas…). Eles já estão nos totais de entradas e saídas do mês, como movimento sem finalidade.
          </p>
        </>
      )}
      {!semFinal && !material && (
        <header className="pend-secao__cab">
          <h2 data-testid="revisao-lote-cabecalho">Classificar movimentos em lote</h2>
          <span className="pend-secao__origem">Categorização</span>
        </header>
      )}
      <Envoltorio {...(semFinal ? { 'data-testid': 'sem-finalidade-detalhes' } : {})}>
      {semFinal && (
        <>
          <summary data-testid="sem-finalidade-resumo">
            <b>PIX e TED sem finalidade identificada</b> — {totalSemFinalidade} {totalSemFinalidade === 1 ? 'movimento' : 'movimentos'} de {todosOsGrupos.length} {todosOsGrupos.length === 1 ? 'grupo' : 'grupos'} (não são pendências obrigatórias)
          </summary>
          <p className="pend-decisao__resumo" data-testid="sem-finalidade-explicacao">
            O documento não diz para que serviram estes PIX e TED, e cada um está abaixo de R$ 5.000,00, então o Aureon não pede decisão. Eles continuam nos totais de entradas e saídas, mas não contam como despesa de consumo
            nem como receita identificada. Reclassifique quando quiser: um a um, ou todos de uma pessoa de uma vez, tirando da decisão os que forem diferentes.
          </p>
          <div className="pend-linha__acao" data-testid="sem-finalidade-filtros">
            <label>
              Pessoa
              <input type="search" data-testid="sem-finalidade-busca" value={busca} placeholder="Nome da contraparte" onChange={(e) => setBusca(e.target.value)} />
            </label>{' '}
            <label>
              Sentido
              <select data-testid="sem-finalidade-direcao" value={direcao} onChange={(e) => setDirecao(e.target.value as DirecaoFiltro)}>
                <option value="todas">Entradas e saídas</option>
                <option value="entrada">Só entradas</option>
                <option value="saida">Só saídas</option>
              </select>
            </label>{' '}
            <label>
              De
              <input type="date" data-testid="sem-finalidade-de" value={de} onChange={(e) => setDe(e.target.value)} />
            </label>{' '}
            <label>
              Até
              <input type="date" data-testid="sem-finalidade-ate" value={ate} onChange={(e) => setAte(e.target.value)} />
            </label>
          </div>
          {grupos.length === 0 && (
            <p className="pend-dica" data-testid="sem-finalidade-nenhum">
              Nenhum grupo com estes filtros.
            </p>
          )}
        </>
      )}
      {!semFinal && !material && (
      <>
      <p className="pend-decisao__resumo" data-testid="revisao-lote-explicacao">
        Cada grupo reúne só movimentos <b>idênticos</b> (mesma conta ou cartão, mesmo sentido e mesmo texto, inclusive o nome da outra parte). Você decide uma vez e a escolha vale para o grupo, depois de uma prévia
        e da sua confirmação. Os grupos vêm ordenados pelo número de movimentos que uma decisão resolve, nunca pelo valor. Nada é classificado sem você, nada que você já decidiu é sobrescrito, e tudo pode ser desfeito. Por padrão esta decisão não cria regra automática para os próximos arquivos: só se você marcar "Lembrar esta escolha".
      </p>
      <p className="pend-dica" data-testid="revisao-lote-meta">
        <b data-testid="revisao-lote-resolvidas">
          {r.resolvidas} de {r.total} movimentos resolvidos ({pct(r.resolvidas, r.total)}%)
        </b>{' '}
        · com finalidade identificada: {r.comCategoria} ({pct(r.comCategoria, r.total)}%)
        {r.soPeloTipo > 0 && (
          <span data-testid="revisao-lote-so-tipo"> · só pelo tipo de movimentação (PIX, TED ou boleto, finalidade ainda desconhecida): {r.soPeloTipo}</span>
        )}
        {(r.semFinalidade ?? 0) > 0 && (
          <span data-testid="revisao-lote-sem-finalidade"> · PIX/TED sem finalidade identificada, fora das pendências obrigatórias (veja a seção própria): {r.semFinalidade}</span>
        )}{' '}
        · meta de 80%: {r.faltam === 0 ? 'atingida' : `faltam ${r.faltam} movimentos`}
        {r.faltam > 0 && r.decisoesEstimadas !== null ? ` — cerca de ${r.decisoesEstimadas} ${r.decisoesEstimadas === 1 ? 'decisão' : 'decisões'} nos maiores grupos` : ''}
        {r.faltam > 0 && r.decisoesEstimadas === null ? ' — os grupos atuais não bastam para chegar lá' : ''}
      </p>
      </>
      )}
      {r.foraDeGrupo > 0 && !semFinal && !material && (
        <p className="pend-dica" data-testid="revisao-lote-fora">
          {r.foraDeGrupo} {r.foraDeGrupo === 1 ? 'movimento sem classificação não entra' : 'movimentos sem classificação não entram'} em grupo (decisão anterior sua sem categoria, ou sem texto). Revise em Despesas.
        </p>
      )}
      {aviso ? (
        <p className="alerta" role="status" data-testid="revisao-lote-aviso">
          {aviso}
        </p>
      ) : null}
      {mensagem && aberto === null ? (
        <p className="alerta alerta--erro" role="alert" data-testid="revisao-lote-mensagem">
          {mensagem}
        </p>
      ) : null}

      {confiaveis.length > 0 && (
        <div className="pend-dica" data-testid="lote-confiaveis">
          <span>
            {confiaveis.length} {confiaveis.length === 1 ? 'grupo tem uma sugestão' : 'grupos têm sugestão'} que vem de uma decisão sua anterior (regra aprendida), sem nenhum alerta.
          </span>{' '}
          <button type="button" className="botao-secundario" data-testid="lote-aceitar-confiaveis" disabled={ocupado} onClick={() => void aceitarConfiaveis()}>
            Aceitar {confiaveis.length === 1 ? 'esta sugestão' : `estas ${confiaveis.length} sugestões`}
          </button>
        </div>
      )}

      <ul className="pend-decisoes">
        {grupos.slice(0, visiveis).map((g) => {
          const ativo = aberto === g.ref
          return (
            <li className="pend-decisao" key={g.ref} data-testid={`lote-grupo-${g.ref}`}>
              <div className="pend-decisao__topo">
                <h3 data-testid={`lote-grupo-${g.ref}-rotulo`}>{g.rotulo}</h3>
                <p className="pend-decisao__resumo">
                  {g.instituicao} · {SENTIDO[g.sentido]} · {g.quantidade} {g.quantidade === 1 ? 'movimento' : 'movimentos'} · {mascarar(reais(g.totalValor))} no total
                </p>
                <p className="pend-dica" data-testid={`lote-grupo-${g.ref}-motivo`}>
                  {semFinal
                    ? 'Sem finalidade identificada: o documento não diz para que serviu e o valor é baixo, então não é pendência obrigatória. Classifique só se quiser.'
                    : `Por que o Aureon pergunta: ${g.sugestao ? 'ele tem uma sugestão, mas só você pode confirmá-la' : 'este texto não bate com nenhuma categoria que você já usou nem com regra aprendida'}.`}
                </p>
                {g.possivelmenteTruncado ? (
                  <p className="pend-dica" data-testid={`lote-grupo-${g.ref}-truncado`}>
                    O banco corta o nome da outra parte nesta coluna: o mesmo texto pode ser de pessoas diferentes. Nenhum movimento vem marcado: marque só os que você tem certeza de serem desta pessoa ou empresa.
                  </p>
                ) : null}
                {!g.seguro && !g.possivelmenteTruncado ? (
                  <p className="pend-dica" data-testid={`lote-grupo-${g.ref}-nao-seguro`}>
                    Este grupo não é seguro para decidir de uma vez. Nenhum movimento vem marcado: confira e marque um a um.
                  </p>
                ) : null}
                {g.membros.some((m) => m.excecao) ? (
                  <p className="pend-dica" data-testid={`lote-grupo-${g.ref}-excecoes`}>
                    Alguns movimentos começam desmarcados porque você já recusou uma classificação automática para eles.
                  </p>
                ) : null}
                {g.creditoContaSalario ? (
                  <p className="pend-dica" data-testid={`lote-grupo-${g.ref}-conta-salario`}>
                    Crédito de conta-salário: uma conta-salário só transfere para outra conta do mesmo titular. Se a conta-salário de origem NÃO está no Aureon, este
                    crédito é o seu salário — escolha Receitas / Salário. Se ela também está no Aureon, o salário já entrou por lá: marque como transferência entre
                    contas para não contar duas vezes. Você decide.
                  </p>
                ) : null}
                {g.sugestao ? (
                  <p className="pend-dica" data-testid={`lote-grupo-${g.ref}-sugestao`}>
                    {g.sugestao.fonte === 'regra-aprendida'
                      ? 'Sugestão (de uma decisão sua anterior que virou regra para este texto)'
                      : g.sugestao.fonte === 'regra-candidata'
                        ? 'Sugestão (você decidiu este padrão uma vez; falta uma segunda decisão para o Aureon classificar sozinho)'
                        : g.sugestao.fonte === 'historico-do-cliente'
                          ? 'Sugestão (o seu histórico tem UMA compra assim, ou o comerciante é uma plataforma que vende de tudo — pouco para classificar sozinho)'
                          : g.sugestao.fonte === 'classe-do-comerciante'
                            ? 'Sugestão (estabelecimentos deste tipo costumam ter este destino no seu histórico, mas não sempre — não dá para classificar sozinho)'
                            : `Sugestão (a partir de ${g.sugestao.baseadaEm ?? 0} ${g.sugestao.baseadaEm === 1 ? 'movimento já classificado' : 'movimentos já classificados'} com o mesmo texto)`}
                    : {g.sugestao.categoria} · {g.sugestao.subcategoria}. Você ainda confirma.
                  </p>
                ) : null}
              </div>
              {!ativo ? (
                <div className="pend-linha__acao">
                  <button type="button" className="botao-secundario" data-testid={`lote-grupo-${g.ref}-decidir`} disabled={ocupado} onClick={() => abrir(g)}>
                    {semFinal ? 'Reclassificar' : 'Decidir para'} {g.quantidade === 1 ? 'este movimento' : `os ${g.quantidade} movimentos`}
                  </button>{' '}
                  {semFinal ? (
                    <button type="button" className="botao-secundario" data-testid={`lote-grupo-${g.ref}-historico`} disabled={ocupado} onClick={() => void verHistorico(g)}>
                      {historico?.ref === g.ref ? 'Ocultar histórico' : 'Histórico desta pessoa'}
                    </button>
                  ) : (
                    <BotaoRevisarDepois tipo="lote" refPendencia={g.ref} adiada={adiadas.adiada('lote', g.ref)} alternar={adiadas.alternar} testId={`lote-grupo-${g.ref}-depois`} desabilitado={ocupado} />
                  )}
                </div>
              ) : (
                <div className="pend-decisao__acao" data-testid={`lote-grupo-${g.ref}-painel`}>
                  {rascunho.previa === null ? (
                    <>
                      <label>
                        Tipo da movimentação (opcional)
                        <select
                          data-testid={`lote-grupo-${g.ref}-natureza`}
                          value={rascunho.natureza}
                          disabled={ocupado}
                          onChange={(e) => setRascunho((x) => ({ ...x, natureza: e.target.value, categoria: e.target.value ? '' : x.categoria, subcategoria: e.target.value ? '' : x.subcategoria }))}
                        >
                          <option value="">É um gasto ou entrada com categoria</option>
                          {NATUREZAS.map((n) => (
                            <option key={n} value={n}>
                              {ROTULO_TIPO_ECONOMICO[n] ?? n}
                            </option>
                          ))}
                        </select>
                      </label>
                      {rascunho.natureza === '' && (
                        <>
                          <label>
                            Categoria
                            <select data-testid={`lote-grupo-${g.ref}-categoria`} value={rascunho.categoria} disabled={ocupado} onChange={(e) => setRascunho((x) => ({ ...x, categoria: e.target.value, subcategoria: '' }))}>
                              <option value="">Escolha…</option>
                              {categorias.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            Subcategoria
                            <select data-testid={`lote-grupo-${g.ref}-subcategoria`} value={rascunho.subcategoria} disabled={ocupado || rascunho.categoria === ''} onChange={(e) => setRascunho((x) => ({ ...x, subcategoria: e.target.value }))}>
                              <option value="">Escolha…</option>
                              {subcategorias.map((s) => (
                                <option key={s} value={s}>
                                  {s}
                                </option>
                              ))}
                            </select>
                          </label>
                        </>
                      )}
                      {g.ensina !== null ? (
                        <label className="pend-dica" data-testid={`lote-grupo-${g.ref}-lembrar`}>
                          <input type="checkbox" data-testid={`lote-grupo-${g.ref}-lembrar-caixa`} checked={rascunho.lembrar} disabled={ocupado} onChange={(e) => setRascunho((x) => ({ ...x, lembrar: e.target.checked, previa: null }))} />{' '}
                          Lembrar esta escolha para os próximos movimentos iguais
                          <span>
                            {' '}
                            —{' '}
                            {g.ensina.regraExistente === 'suspensa'
                              ? 'há decisões suas diferentes para este padrão: aqui ele não volta a ser lembrado'
                              : g.ensina.regraExistente === 'desativada'
                                ? 'você tinha pedido para esquecer este padrão: marcar aqui faz o Aureon voltar a lembrar'
                                : g.ensina.ativaNaHora
                                  ? 'eles serão classificados sozinhos'
                                  : 'ela vira sugestão e só classifica sozinho depois de uma segunda decisão sua compatível'}
                            . É uma única decisão.
                          </span>
                        </label>
                      ) : null}
                      <details data-testid={`lote-grupo-${g.ref}-membros`}>
                        <summary>
                          Conferir os movimentos ({g.quantidade - rascunho.excluidos.size} de {g.quantidade} marcados)
                        </summary>
                        <ul>
                          {g.membros.map((m) => (
                            <li key={m.ref}>
                              <label>
                                <input
                                  type="checkbox"
                                  data-testid={`lote-grupo-${g.ref}-membro-${m.ref}`}
                                  checked={!rascunho.excluidos.has(m.ref)}
                                  disabled={ocupado}
                                  onChange={(e) =>
                                    setRascunho((x) => {
                                      const n = new Set(x.excluidos)
                                      if (e.target.checked) n.delete(m.ref)
                                      else n.add(m.ref)
                                      return { ...x, excluidos: n }
                                    })
                                  }
                                />{' '}
                                {formatarDataExibicao(m.data)} · {mascarar(reais(m.valor))}
                                {m.instituicao ? ` · ${m.instituicao}` : ''}
                                {m.documentoNome ? ` · ${m.documentoNome}` : ''}
                                {m.excecao ? ' · você recusou antes' : ''}
                              </label>
                            </li>
                          ))}
                        </ul>
                      </details>
                      <div className="pend-linha__acao">
                        <button
                          type="button"
                          className="botao-primario"
                          data-testid={`lote-grupo-${g.ref}-previa`}
                          disabled={ocupado || (rascunho.natureza === '' && (rascunho.categoria === '' || rascunho.subcategoria === '')) || rascunho.excluidos.size >= g.quantidade}
                          onClick={() => void verPrevia(g)}
                        >
                          Ver prévia
                        </button>
                        <button type="button" className="botao-secundario" disabled={ocupado} onClick={fechar}>
                          Cancelar
                        </button>
                      </div>
                    </>
                  ) : (
                    <div data-testid={`lote-grupo-${g.ref}-confirmacao`}>
                      <p>
                        Vou classificar <b>{rascunho.previa.quantidade}</b> {rascunho.previa.quantidade === 1 ? 'movimento' : 'movimentos'} ({mascarar(reais(rascunho.previa.totalValor))}) como{' '}
                        <b>{rascunho.natureza !== '' ? (ROTULO_TIPO_ECONOMICO[rascunho.natureza] ?? rascunho.natureza) : `${rascunho.categoria} · ${rascunho.subcategoria}`}</b>. Os outros movimentos não mudam.
                      </p>
                      {rascunho.previa.mudaFluxo ? (
                        <p className="alerta" role="status" data-testid={`lote-grupo-${g.ref}-fluxo`}>
                          Atenção: isto MUDA os totais. Saídas de {mascarar(reais(rascunho.previa.saidasAntes))} para {mascarar(reais(rascunho.previa.saidasDepois))}; Entradas de {mascarar(reais(rascunho.previa.entradasAntes))} para{' '}
                          {mascarar(reais(rascunho.previa.entradasDepois))} (nestes movimentos).
                        </p>
                      ) : (
                        <p className="pend-dica" data-testid={`lote-grupo-${g.ref}-fluxo`}>
                          Entradas, Saídas e Resultado não mudam; só a categoria destes movimentos.
                        </p>
                      )}
                      {rascunho.previa.ensinaDepois !== null ? (
                        <p className="pend-dica" data-testid={`lote-grupo-${g.ref}-ensina`}>
                          {rascunho.previa.ensinaDepois.situacao !== undefined
                            ? textoPreviaLembrar(rascunho.previa.ensinaDepois.situacao)
                            : rascunho.previa.ensinaDepois.ativaNaHora
                              ? 'O Aureon vai lembrar esta escolha: os próximos movimentos idênticos serão classificados sozinhos (você pode esquecer a regra depois).'
                              : 'O Aureon vai guardar este padrão como sugestão; ele só classifica sozinho depois de uma segunda decisão sua compatível.'}
                        </p>
                      ) : rascunho.lembrar ? (
                        <p className="pend-dica" data-testid={`lote-grupo-${g.ref}-ensina`}>Este padrão não pode ser lembrado com segurança: só os movimentos marcados serão classificados.</p>
                      ) : null}
                      <p className="pend-dica">
                        Depois: {rascunho.previa.resolvidasDepois} de {rascunho.previa.total} resolvidos ({pct(rascunho.previa.resolvidasDepois, rascunho.previa.total)}%). Dá para desfazer depois.
                      </p>
                      <div className="pend-linha__acao">
                        <button type="button" className="botao-primario" data-testid={`lote-grupo-${g.ref}-confirmar`} disabled={ocupado} onClick={() => void aplicar(g)}>
                          Confirmar e aplicar
                        </button>
                        <button type="button" className="botao-secundario" data-testid={`lote-grupo-${g.ref}-voltar`} disabled={ocupado} onClick={() => setRascunho((x) => ({ ...x, previa: null, chave: novaChave() }))}>
                          Voltar
                        </button>
                      </div>
                    </div>
                  )}
                  {mensagem ? (
                    <p className="alerta alerta--erro" role="alert" data-testid={`lote-grupo-${g.ref}-mensagem`}>
                      {mensagem}
                    </p>
                  ) : null}
                </div>
              )}
              {semFinal && historico?.ref === g.ref && (
                <div className="pend-dica" data-testid={`lote-grupo-${g.ref}-historico-lista`}>
                  {historico.dados === 'carregando' ? (
                    <p>Carregando o histórico…</p>
                  ) : historico.dados.estado === 'recusado' ? (
                    <p role="alert">{historico.dados.mensagem}</p>
                  ) : (
                    <>
                      <p>
                        PIX e TED desta pessoa em todos os bancos: entradas {mascarar(reais(historico.dados.totalEntradas))} · saídas {mascarar(reais(historico.dados.totalSaidas))}
                        {historico.dados.possivelmenteTruncado ? ' · o banco corta o nome: confira se todos são da mesma pessoa' : ''}
                      </p>
                      <ul>
                        {historico.dados.movimentos.map((m, i) => (
                          <li key={i}>
                            {formatarDataExibicao(m.data)} · {m.sentido === 'entrada' ? 'Entrada' : m.sentido === 'saida' ? 'Saída' : 'Sentido indefinido'} · {mascarar(reais(m.valor))} · {m.instituicao}
                            {m.documentoNome ? ` · ${m.documentoNome}` : ''} ·{' '}
                            {m.situacao.tipo === 'sem-finalidade'
                              ? 'Sem finalidade'
                              : m.situacao.tipo === 'obrigatoria'
                                ? 'Decisão pendente'
                                : m.situacao.categoria
                                  ? `${m.situacao.categoria} · ${m.situacao.subcategoria}`
                                  : (ROTULO_TIPO_ECONOMICO[m.situacao.tipoEconomico ?? ''] ?? m.situacao.tipoEconomico ?? 'Classificado')}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {grupos.length > visiveis && (
        <button type="button" className="botao-secundario" data-testid="revisao-lote-mais" onClick={() => setVisiveis((v) => v + POR_PAGINA)}>
          Mostrar mais ({grupos.length - visiveis} grupos)
        </button>
      )}

      {!semFinal && !material && d.lotes.length > 0 && (
        <div data-testid="revisao-lote-recentes">
          <h3>Decisões em lote recentes</h3>
          <ul className="pend-decisoes">
            {d.lotes.map((l) => (
              <li className="pend-decisao" key={l.ref} data-testid={`lote-recente-${l.ref}`} data-estado={l.estado}>
                <div className="pend-decisao__topo">
                  <p className="pend-decisao__resumo">
                    {l.rotulo} → {rotuloAlvo(l)} · {l.quantidade} {l.quantidade === 1 ? 'movimento' : 'movimentos'} · {l.estado === 'revertido' ? 'desfeita' : 'aplicada'}
                    {l.itensNaoRevertidos > 0 ? ` (${l.itensNaoRevertidos} mantidos porque você os alterou depois)` : ''}
                  </p>
                </div>
                {l.estado === 'aplicado' &&
                  (desfazendo === l.ref ? (
                    <div className="pend-linha__acao" data-testid={`lote-recente-${l.ref}-confirmacao`}>
                      <p>Desfazer esta decisão? Os movimentos voltam ao estado anterior, exceto os que você alterou depois.</p>
                      <button type="button" className="botao-primario" data-testid={`lote-recente-${l.ref}-confirmar`} disabled={ocupado} onClick={() => void desfazer(l)}>
                        Confirmar
                      </button>
                      <button type="button" className="botao-secundario" disabled={ocupado} onClick={() => setDesfazendo(null)}>
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <div className="pend-linha__acao">
                      <button type="button" className="botao-secundario" data-testid={`lote-recente-${l.ref}-desfazer`} disabled={ocupado} onClick={() => setDesfazendo(l.ref)}>
                        Desfazer
                      </button>
                    </div>
                  ))}
              </li>
            ))}
          </ul>
        </div>
      )}
      </Envoltorio>
    </section>
  )
}

/** PIX/TED sem finalidade de valor material — decisão que precisa de você (some sozinha quando não há nenhum). */
export function RevisaoPixTedMaterial() {
  return <RevisaoLoteCategorizacao escopo="pix-material" />
}

/** Acesso permanente aos PIX/TED sem finalidade identificada (some sozinho quando não há nenhum). */
export function RevisaoPixSemFinalidade() {
  return <RevisaoLoteCategorizacao escopo="sem-finalidade" />
}
