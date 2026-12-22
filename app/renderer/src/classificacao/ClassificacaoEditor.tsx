import { useEffect, useRef, useState } from 'react'
import type {
  AcaoCampoIpc,
  ClassificacaoIpc,
  CorrigirClassificacaoInput,
  ResultadoAprendizadoIpc,
  ResultadoEnsinoTerceirosIpc,
  TaxonomiaEntradaIpc,
  MotivoBloqueioLoteSantanderIpc,
  HistoricoClassificacaoEntradaIpc
} from '../../../application/ipc-contract'
import { formatarMomentoExibicao } from '../format'

type NomeCampo = 'tipoEconomico' | 'categoria' | 'subcategoria' | 'carteira'

const TIPOS_ECONOMICOS = [
  'Despesa',
  'Receita',
  'PagamentoFatura',
  'TransferenciaInterna',
  'AporteInvestimento',
  'ResgateInvestimento',
  'Estorno'
] as const

/**
 * Copy humana derivada na aplicação — nunca persistida (mesmo princípio de
 * `FORMATO_EXIBICAO`/`ROTULO_MEIO`). Vocabulário fechado de Tipo
 * Econômico, nunca texto técnico interno exposto ao usuário. Compartilhado
 * com Movimentações (mesmo rótulo em qualquer lugar que exiba Tipo
 * Econômico — nunca dois textos diferentes para o mesmo valor).
 */
export const ROTULO_TIPO_ECONOMICO: Record<string, string> = {
  Despesa: 'Despesa',
  Receita: 'Receita',
  PagamentoFatura: 'Pagamento de fatura',
  TransferenciaInterna: 'Transferência entre contas',
  AporteInvestimento: 'Aporte em investimento',
  ResgateInvestimento: 'Resgate de investimento',
  Estorno: 'Estorno',
  CompraTerceiros: 'Compra para terceiros',
  RepasseTerceiro: 'Repasse de terceiro'
}

/** Despesas (com aprendizado) oferece também o tratamento "Compra para terceiros" — vale só para compras de fatura de cartão; o backend recusa o resto. */
const TIPOS_COM_TERCEIROS = [...TIPOS_ECONOMICOS, 'CompraTerceiros'] as const

/** Tradução do resultado de "ensinar compras de terceiros" (enum do backend) — nunca interpreta texto de mensagem. */
const AVISO_TERCEIROS: Record<ResultadoEnsinoTerceirosIpc, string> = {
  ensinou: 'O Aureon aprendeu: as próximas compras iguais, neste mesmo cartão, serão marcadas como deste terceiro.',
  atualizou: 'A regra de compras deste terceiro foi atualizada com a sua decisão.',
  candidata: 'Anotado. Mesma loja e mesmo cartão, só com esta decisão, não bastam: o Aureon passa a marcar sozinho quando você confirmar uma segunda compra igual (e se não houver decisão sua em sentido contrário).',
  'sem-identidade-segura': 'Esta compra não traz cartão nem parcelas suficientes para um padrão seguro. Valeu só para esta compra.',
  'regra-suspensa': 'Você corrigiu uma compra que a regra de terceiros tinha marcado: o Aureon deixou de aplicá-la automaticamente.'
}

const ROTULO_CAMPO: Record<NomeCampo, string> = {
  tipoEconomico: 'Tipo de movimentação',
  categoria: 'Categoria',
  subcategoria: 'Subcategoria',
  carteira: 'Carteira'
}

type AcaoLocal = 'preservar' | 'definir' | 'limpar'
interface EstadoCampo {
  acao: AcaoLocal
  valor: string
}

/**
 * Tradução do resultado do aprendizado (enum do backend) — nunca interpreta texto de mensagem.: o texto descreve o estado REAL da regra depois de salvar
 * (o backend só devolve "lembrará" quando a regra decidiria uma movimentação nova igual); "não memorizada" e "precisa de mais uma decisão" nunca viram sucesso.
 */
export const AVISO_APRENDIZADO: Partial<Record<ResultadoAprendizadoIpc, string>> = {
  criada: 'Classificação salva. O Aureon lembrará desta escolha em movimentações semelhantes.',
  ativada: 'Classificação salva. O Aureon lembrará desta escolha em movimentações semelhantes.',
  atualizada: 'Classificação salva. A regra aprendida foi atualizada: o Aureon lembrará desta escolha em movimentações semelhantes.',
  confirmada: 'Classificação salva. O Aureon já lembra desta escolha em movimentações semelhantes.',
  reaprendida: 'Classificação salva. O Aureon voltou a lembrar, agora com esta escolha.',
  candidata: 'Classificação salva. O Aureon precisa de mais uma decisão compatível para memorizar este padrão.',
  suspensa: 'Classificação salva. Suas correções voltaram a uma classificação anterior: o Aureon deixou de aplicar esta regra automaticamente.',
  'suspensa-contradicao': 'Classificação salva. Esta correção contradiz a regra aprendida: o Aureon deixou de aplicá-la automaticamente.',
  'candidata-suspensa': 'Classificação salva, mas não memorizada: as decisões para este padrão foram diferentes.',
  'nao-memorizada-conflito': 'Classificação salva, mas não memorizada: há decisões suas diferentes para este padrão.',
  'nao-memorizada-esquecida': 'Classificação salva, mas não memorizada: você pediu para o Aureon esquecer este padrão.',
  'nao-memorizada-restricao': 'Classificação salva, mas esta decisão não pôde ser memorizada.',
  'registrada-protegida': 'Classificação salva. Movimentações iguais ainda podem seguir uma regra financeira protegida, por isso esta escolha não será aplicada sozinha.',
  'so-desta-vez': 'Classificação salva somente para esta movimentação.'
}

/** Só a regra esquecida ou suspensa por conflito oferece o pedido explícito de reaprender. */
const OFERECE_VOLTAR_A_LEMBRAR: ReadonlySet<ResultadoAprendizadoIpc> = new Set(['nao-memorizada-esquecida', 'nao-memorizada-conflito'])

/** Ação do aviso de aprendizado ("Voltar a lembrar esta escolha"): a tela que conserva o aviso também a mostra. */
export interface AcaoAvisoAprendizado {
  rotulo: string
  executar: () => void
}

/** Texto do resultado: com mudança efetiva e nada aprendível, a classificação valeu só para esta movimentação. */
function textoAvisoAprendizado(resultado: ResultadoAprendizadoIpc | undefined, alterado: boolean): string | null {
  if (resultado === undefined || resultado === 'nenhum') return alterado ? 'Classificação salva somente para esta movimentação.' : null
  return AVISO_APRENDIZADO[resultado] ?? null
}

/** Tradução do motivo (enum do backend) — nunca interpreta texto de mensagem. */
function textoAvisoLote(bloqueio: MotivoBloqueioLoteSantanderIpc | null | undefined, foraDoLote: number | undefined): string | null {
  if (bloqueio === 'nao-vigente') return 'Esta movimentação é de um extrato Santander que não é o que está em uso: ela não entra em ações em lote.'
  if (bloqueio === 'vigencia-nao-definida') {
    return 'Os extratos Santander deste mês estão em conflito ou sem versão em uso definida: o Aureon não aplica ações em lote a movimentações Santander até isso ser resolvido em Pendências.'
  }
  if (bloqueio === 'indeterminado') return 'Não foi possível verificar a versão em uso dos extratos Santander: ações em lote em movimentações Santander estão bloqueadas.'
  if (foraDoLote && foraDoLote > 0) {
    return `${foraDoLote} ${foraDoLote === 1 ? 'movimentação equivalente do Santander ficou' : 'movimentações equivalentes do Santander ficaram'} fora do lote: o extrato dela não é o que está em uso ou a versão em uso não está definida.`
  }
  return null
}

function estadoInicial(valor: ClassificacaoIpc, campos: readonly NomeCampo[]): Record<NomeCampo, EstadoCampo> {
  const base: Record<NomeCampo, EstadoCampo> = {
    tipoEconomico: { acao: 'preservar', valor: '' },
    categoria: { acao: 'preservar', valor: '' },
    subcategoria: { acao: 'preservar', valor: '' },
    carteira: { acao: 'preservar', valor: '' }
  }
  for (const campo of campos) {
    base[campo] = { acao: 'preservar', valor: valor[campo] ?? '' }
  }
  return base
}

/**
 * Edição mínima de classificação — não é UX final. Cada campo é
 * "Manter" | "Definir" | "Limpar" de forma independente (nunca um só
 * infere o outro); campo com "Manter" é OMITIDO do payload de IPC —
 * ausência de campo é o próprio sinal de "preservar" (nunca `null`).
 */
export function ClassificacaoEditor(props: {
  entidadeDefinitivaId: number
  valor: ClassificacaoIpc
  campos: readonly NomeCampo[]
  onAtualizado: (novo: ClassificacaoIpc) => void
  /** Rótulo do botão que abre o editor — permite a cada tela usar linguagem própria (ex.: "Classificar" vs "Editar") sem duplicar o editor. */
  rotuloAbrir?: string
  /**
   * Classificação em lote (correção pós-demo, item 10) — chamado só depois
   * que o usuário CONFIRMA explicitamente aplicar a mesma correção a outras
   * movimentações com a mesma descrição. O pai (ex.: Movimentações) decide
   * como refletir isso na lista (recarregar). Omitir desativa a sugestão de
   * lote inteira (ex.: Patrimônio, onde a descrição não é comparável assim).
   */
  onLoteAplicado?: () => void
  /**
   * Aprendizado conservador de Despesas (S3): habilita "Só desta vez", o aviso do que o Aureon aprendeu, a lista de categorias válidas e
   * "Esquecer regra". Omitir (Patrimônio) mantém o editor exatamente como era.
   */
  aprendizado?: boolean
  /** Despesas: edição direta; as ações financeiras continuam independentes por campo. */
  simplificado?: boolean
  /** A tela conserva o feedback mesmo quando a atualização do recorte remonta este editor (com a ação "Voltar a lembrar", quando houver). */
  onAvisoAprendizado?: (aviso: string | null, acao?: AcaoAvisoAprendizado) => void
  /** Geração compartilhada da tela: também protege respostas de instâncias anteriores do editor. */
  iniciarOperacao?: () => () => boolean
}) {
  const { entidadeDefinitivaId, valor, campos, onAtualizado, rotuloAbrir = 'Editar classificação', onLoteAplicado, aprendizado = false, simplificado = false, onAvisoAprendizado } = props
  const [baseEdicao, setBaseEdicao] = useState(valor)
  const [aberto, setAberto] = useState(false)
  const [campoEstados, setCampoEstados] = useState<Record<NomeCampo, EstadoCampo>>(() => estadoInicial(valor, campos))
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [historicoAberto, setHistoricoAberto] = useState(false)
  const [historico, setHistorico] = useState<HistoricoClassificacaoEntradaIpc[]>([])
  const [sugestaoLote, setSugestaoLote] = useState<{ ids: number[]; acoes: Omit<CorrigirClassificacaoInput, 'entidadeDefinitivaId' | 'versaoEsperada'> } | null>(
    null
  )
  const [aplicandoLote, setAplicandoLote] = useState(false)
  // Aviso do lote no regime de vigência Santander (motivo vem do backend; o texto é só tradução do enum).
  const [avisoLote, setAvisoLote] = useState<string | null>(null)
  const [soDestaVez, setSoDestaVez] = useState(false)
  const [aplicandoSugestao, setAplicandoSugestao] = useState(false)
  const [avisoAprendizado, setAvisoAprendizado] = useState<string | null>(null)
  const [acaoAviso, setAcaoAviso] = useState<AcaoAvisoAprendizado | null>(null)
  const [taxonomia, setTaxonomia] = useState<TaxonomiaEntradaIpc[]>([])
  // Compra para terceiros: nome (obrigatório) e escolha entre "só esta compra" e "ensinar o padrão".
  const [terceiroNome, setTerceiroNome] = useState('')
  const [ensinarTerceiros, setEnsinarTerceiros] = useState(false)
  const [nomesTerceiros, setNomesTerceiros] = useState<string[]>([])
  const geracaoLocal = useRef(0)
  useEffect(() => () => { geracaoLocal.current++ }, [])

  function iniciarOperacao(compartilhar = true) {
    const geracao = ++geracaoLocal.current
    const atualNaTela = compartilhar ? props.iniciarOperacao?.() : undefined
    const local = () => geracaoLocal.current === geracao
    // Só libera o busy da própria operação; uma geração local mais nova nunca é alterada.
    return Object.assign(() => local() && (atualNaTela?.() ?? true), { local })
  }

  function avisarAprendizado(aviso: string | null, acao: AcaoAvisoAprendizado | null = null) {
    setAvisoAprendizado(aviso)
    setAcaoAviso(acao)
    if (acao) onAvisoAprendizado?.(aviso, acao)
    else onAvisoAprendizado?.(aviso)
  }

  /** Aviso honesto do resultado; esquecida/suspensa oferecem "Voltar a lembrar esta escolha" (pedido explícito, nunca automático). */
  function avisarResultadoAprendizado(resultado: ResultadoAprendizadoIpc | undefined, alterado: boolean, versao: number) {
    const texto = textoAvisoAprendizado(resultado, alterado)
    const acao = resultado !== undefined && OFERECE_VOLTAR_A_LEMBRAR.has(resultado) ? { rotulo: 'Voltar a lembrar esta escolha', executar: () => void voltarALembrar(versao) } : null
    avisarAprendizado(texto, acao)
  }

  async function voltarALembrar(versao: number) {
    const atual = iniciarOperacao()
    try {
      const resultado = await window.aureon.classificacao.corrigir({ entidadeDefinitivaId, versaoEsperada: versao, confirmarReaprendizado: true })
      if (!atual()) return
      if (!resultado.sucesso) {
        avisarAprendizado(resultado.mensagem)
        return
      }
      avisarAprendizado(textoAvisoAprendizado(resultado.aprendizado, false) ?? 'Nada mudou: esta escolha não pôde ser memorizada.')
    } catch {
      if (atual()) avisarAprendizado('Não foi possível registrar o pedido. A classificação salva continua valendo.')
    }
  }

  function sincronizarConfirmacao(novo: ClassificacaoIpc, atual: () => boolean) {
    // Despesas usa este callback para reler o backend, não para aplicar o snapshot da resposta.
    // Uma confirmação persistida continua relevante mesmo quando seu feedback foi substituído.
    if (simplificado || atual()) onAtualizado(novo)
  }

  const subcategoriaFinal = campoEstados.subcategoria.acao === 'limpar' ? null
    : campoEstados.subcategoria.acao === 'definir' ? campoEstados.subcategoria.valor : baseEdicao.subcategoria
  const tipoFinal = !campos.includes('tipoEconomico') ? baseEdicao.tipoEconomico
    : campoEstados.tipoEconomico.acao === 'limpar' ? null
      : campoEstados.tipoEconomico.acao === 'definir' ? campoEstados.tipoEconomico.valor : baseEdicao.tipoEconomico
  const compraTerceiros = aprendizado && tipoFinal === 'CompraTerceiros'
  const terceiroMudou = compraTerceiros && (terceiroNome.trim() !== (baseEdicao.terceiro ?? '') || ensinarTerceiros)
  const removerCategoriaComSubcategoria = simplificado && campoEstados.categoria.acao === 'limpar' && subcategoriaFinal !== null
  const orientacaoRemocao = 'Para remover a categoria, remova também a classificação da subcategoria antes de salvar.'

  function abrir() {
    const atual = iniciarOperacao()
    setBaseEdicao(valor)
    setCampoEstados(estadoInicial(valor, campos))
    setErro(null)
    setSoDestaVez(false)
    setTerceiroNome(valor.terceiro ?? '')
    setEnsinarTerceiros(false)
    avisarAprendizado(null)
    setAberto(true)
    if (aprendizado) {
      void Promise.resolve(window.aureon.terceiros?.nomes())
        .then((nomes) => { if (atual() && Array.isArray(nomes)) setNomesTerceiros(nomes) })
        .catch(() => undefined)
    }
    if (aprendizado && taxonomia.length === 0) {
      void window.aureon.taxonomia
        .listar()
        .then((entradas) => { if (atual()) setTaxonomia(entradas) })
        .catch(() => undefined)
    }
  }

  /** Sugestão de regra CANDIDATA (N2/N3): o alvo é resolvido no backend; "Aplicar e lembrar" conta como decisão, "Só desta vez" não. */
  async function aplicarSugestao(soDestaVezSugestao: boolean) {
    const sugestao = valor.sugestaoAprendida
    if (!sugestao) return
    const atual = iniciarOperacao()
    setAplicandoSugestao(true)
    avisarAprendizado(null)
    try {
      const resultado = await window.aureon.classificacao.aplicarSugestao({ entidadeDefinitivaId, versaoEsperada: valor.versao, soDestaVez: soDestaVezSugestao })
      if (!resultado.sucesso) {
        if (atual()) avisarAprendizado(resultado.mensagem)
        return
      }
      sincronizarConfirmacao({
        ...valor,
        categoria: sugestao.categoria,
        subcategoria: sugestao.subcategoria,
        tipoEconomico: sugestao.tipoEconomico ?? valor.tipoEconomico,
        versao: resultado.versao,
        origem: 'manual',
        aprendidaDeDecisaoAnterior: false,
        regraAprendidaAtiva: false,
        sugestaoAprendida: null
      }, atual)
      if (!atual()) return
      avisarResultadoAprendizado(resultado.aprendizado, resultado.alterado, resultado.versao)
    } catch {
      if (atual()) avisarAprendizado('Não foi possível aplicar esta sugestão.')
    } finally {
      if (atual.local()) setAplicandoSugestao(false)
    }
  }

  async function recusarSugestao() {
    const atual = iniciarOperacao()
    try {
      const resultado = await window.aureon.classificacao.recusarSugestao(entidadeDefinitivaId)
      if (!resultado.sucesso) {
        if (atual()) avisarAprendizado(resultado.mensagem)
        return
      }
      sincronizarConfirmacao({ ...valor, sugestaoAprendida: null }, atual)
    } catch {
      if (atual()) avisarAprendizado('Não foi possível recusar esta sugestão.')
    }
  }

  async function esquecerRegra() {
    const atual = iniciarOperacao()
    try {
      const resultado = await window.aureon.classificacao.esquecerRegra(entidadeDefinitivaId)
      if (!resultado.sucesso) {
        if (atual()) avisarAprendizado(resultado.mensagem)
        return
      }
      sincronizarConfirmacao({ ...valor, regraAprendidaAtiva: false }, atual)
      if (atual()) avisarAprendizado('Regra esquecida: movimentações futuras não serão mais classificadas por ela. O que já foi classificado não muda.')
    } catch {
      if (atual()) avisarAprendizado('Não foi possível esquecer esta regra.')
    }
  }

  function fechar() {
    iniciarOperacao()
    setAberto(false)
    setErro(null)
  }

  function atualizarCampo(campo: NomeCampo, mudanca: Partial<EstadoCampo>) {
    setCampoEstados((atual) => ({ ...atual, [campo]: { ...atual[campo], ...mudanca } }))
  }

  async function recarregar() {
    const atual = iniciarOperacao()
    if (!simplificado) {
      const atualizado = await window.aureon.classificacao.obter(entidadeDefinitivaId)
      if (!atual()) return
      onAtualizado(atualizado)
      setCampoEstados(estadoInicial(atualizado, campos))
      return
    }
    setSalvando(true)
    try {
      const atualizado = await window.aureon.classificacao.obter(entidadeDefinitivaId)
      if (!atual()) return
      onAtualizado(atualizado)
      setBaseEdicao(atualizado)
      setCampoEstados(estadoInicial(atualizado, campos))
      setSoDestaVez(false)
      setErro(null)
    } catch {
      if (atual()) setErro('Não foi possível recarregar. Sua edição foi preservada.')
    } finally {
      if (atual.local()) setSalvando(false)
    }
  }

  async function salvar() {
    const atual = iniciarOperacao()
    if (simplificado && campos.some((campo) => campoEstados[campo].acao === 'definir' && campoEstados[campo].valor.trim() === '')) {
      setErro('Preencha o campo ou use "Remover classificação" para removê-lo explicitamente.')
      return
    }
    if (compraTerceiros && terceiroNome.trim() === '') {
      setErro('Informe o nome da pessoa para quem foi a compra.')
      return
    }
    // Sem alterações não há escrita nem intenção de aprendizado a transmitir.
    if (simplificado && !terceiroMudou && campos.every((campo) => campoEstados[campo].acao === 'preservar')) {
      fechar()
      return
    }
    setSalvando(true)
    setErro(null)
    try {
      const input: CorrigirClassificacaoInput = {
        entidadeDefinitivaId,
        versaoEsperada: simplificado ? baseEdicao.versao : valor.versao
      }
      if (aprendizado && soDestaVez) input.soDestaVez = true
      if (compraTerceiros) {
        input.terceiro = { acao: 'definir', valor: terceiroNome.trim() }
        if (ensinarTerceiros) input.ensinarTerceiros = true
      }
      for (const campo of campos) {
        const estado = campoEstados[campo]
        if (estado.acao === 'preservar') continue
        const acaoIpc: AcaoCampoIpc = estado.acao === 'limpar' ? { acao: 'limpar' } : { acao: 'definir', valor: estado.valor }
        input[campo] = acaoIpc
      }

      const resultado = await window.aureon.classificacao.corrigir(input)
      if (!resultado.sucesso) {
        if (atual()) setErro(resultado.motivo === 'invalido' && removerCategoriaComSubcategoria ? orientacaoRemocao : resultado.mensagem)
        return
      }

      const novo: ClassificacaoIpc = { ...(simplificado ? baseEdicao : valor), versao: resultado.versao }
      if (compraTerceiros) novo.terceiro = terceiroNome.trim()
      else if (novo.terceiro != null) novo.terceiro = null
      for (const campo of campos) {
        const estado = campoEstados[campo]
        if (estado.acao === 'definir') novo[campo] = estado.valor
        else if (estado.acao === 'limpar') novo[campo] = null
      }
      // Este editor só chama a correção manual — uma escrita efetiva aqui sempre grava
      // origem 'manual' no banco; refletir isso localmente evita o indicador "sugerida
      // por regra" sobreviver na tela depois de uma correção manual bem-sucedida.
      if (resultado.alterado) {
        novo.origem = 'manual'
        // A correção limpa a proveniência da regra aprendida (a ocorrência passou a ser decisão digitada).
        novo.aprendidaDeDecisaoAnterior = false
        novo.regraAprendidaAtiva = false
      }
      sincronizarConfirmacao(novo, atual)
      if (!atual()) return
      setAberto(false)
      if (resultado.terceiros) avisarAprendizado(AVISO_TERCEIROS[resultado.terceiros])
      else if (aprendizado) avisarResultadoAprendizado(resultado.aprendizado, resultado.alterado, resultado.versao)
      else avisarAprendizado(null)

      // Classificação em lote (correção pós-demo, item 10) — só oferece a sugestão quando o pai
      // habilita (`onLoteAplicado`) e a correção realmente mudou algo (nunca para um "Manter" puro).
      // "Só desta vez" é a decisão de NÃO generalizar — nenhuma oferta de aplicar a outras movimentações.
      if (resultado.alterado && onLoteAplicado && !compraTerceiros && !(aprendizado && soDestaVez)) {
        const { entidadeDefinitivaId: _id, versaoEsperada: _versao, ...acoesAplicadas } = input
        void window.aureon.classificacao.buscarEquivalentes(entidadeDefinitivaId).then((busca) => {
          if (!atual()) return
          setAvisoLote(textoAvisoLote(busca.bloqueio, busca.santanderForaDoLote))
          if (!busca.bloqueio && busca.quantidade > 0) setSugestaoLote({ ids: busca.ids, acoes: acoesAplicadas })
        })
      }
    } catch {
      if (atual()) setErro('Não foi possível salvar esta correção.')
    } finally {
      if (atual.local()) setSalvando(false)
    }
  }

  async function aplicarLote() {
    if (!sugestaoLote) return
    const atual = iniciarOperacao()
    setAplicandoLote(true)
    try {
      const resultado = await window.aureon.classificacao.aplicarEmLote({ entidadeDefinitivaIds: sugestaoLote.ids, ...sugestaoLote.acoes })
      if (simplificado || atual()) onLoteAplicado?.()
      if (!atual()) return
      setAvisoLote(textoAvisoLote(resultado.bloqueio ?? null, resultado.bloqueados ?? 0))
      setSugestaoLote(null)
    } finally {
      if (atual.local()) setAplicandoLote(false)
    }
  }

  async function alternarHistorico() {
    // Consulta de histórico não assume o contexto de uma decisão de outro editor.
    const atual = iniciarOperacao(false)
    if (historicoAberto) {
      setHistoricoAberto(false)
      return
    }
    const linhas = await window.aureon.classificacao.historico(entidadeDefinitivaId)
    if (!atual()) return
    setHistorico(linhas)
    setHistoricoAberto(true)
  }

  if (!aberto) {
    return (
      <span className="classificacao-acoes" data-navegacao-rapida-bloqueada={salvando || aplicandoLote || aplicandoSugestao}>
        {aprendizado && valor.sugestaoAprendida && (
          // sugestão PASSIVA (nada em andamento): não bloqueia a navegação rápida; o bloqueio vem do contêiner só enquanto a aplicação roda (`aplicandoSugestao`)
          <div className="classificacao-lote" data-testid={`classificacao-sugestao-${entidadeDefinitivaId}`}>
            <span>
              Parece com algo que você classificou antes como {valor.sugestaoAprendida.categoria} / {valor.sugestaoAprendida.subcategoria}.
            </span>
            <button type="button" className="botao-primario" data-testid={`classificacao-sugestao-aplicar-${entidadeDefinitivaId}`} disabled={aplicandoSugestao} onClick={() => void aplicarSugestao(false)}>
              Aplicar e lembrar
            </button>
            <button type="button" className="botao-secundario" data-testid={`classificacao-sugestao-so-desta-vez-${entidadeDefinitivaId}`} disabled={aplicandoSugestao} onClick={() => void aplicarSugestao(true)}>
              Só desta vez
            </button>
            <button type="button" className="botao-link" data-testid={`classificacao-sugestao-recusar-${entidadeDefinitivaId}`} disabled={aplicandoSugestao} onClick={() => void recusarSugestao()}>
              Não aplicar
            </button>
          </div>
        )}
        {aprendizado && valor.aprendidaDeDecisaoAnterior === true && (
          <span className="badge badge--automatico" data-testid={`classificacao-origem-aprendida-${entidadeDefinitivaId}`}>
            Aprendido da sua decisão anterior
          </span>
        )}
        {valor.aprendidaDeDecisaoAnterior === true && valor.regraAprendidaAtiva === true && (
          <button type="button" className="botao-link" data-testid={`classificacao-esquecer-regra-${entidadeDefinitivaId}`} onClick={() => void esquecerRegra()}>
            Esquecer regra
          </button>
        )}
        {avisoAprendizado && !onAvisoAprendizado && (
          <p className="home__nota" role="status" data-testid={`classificacao-aprendizado-aviso-${entidadeDefinitivaId}`}>
            {avisoAprendizado}
            {acaoAviso && (
              <>
                {' '}
                <button type="button" className="botao-link" data-testid={`classificacao-voltar-a-lembrar-${entidadeDefinitivaId}`} onClick={acaoAviso.executar}>
                  {acaoAviso.rotulo}
                </button>
              </>
            )}
          </p>
        )}
        {valor.tipoEconomico === 'TransferenciaInterna' && valor.transferenciaPropria != null && (
          <span className="badge badge--automatico" data-testid={`classificacao-transferencia-${valor.transferenciaPropria}-${entidadeDefinitivaId}`}>
            {valor.transferenciaPropria === 'comprovada'
              ? 'Transferência comprovada pelo outro extrato'
              : valor.transferenciaPropria === 'entre-titulares'
                ? 'Transferência entre contas de titulares do Aureon (identificada pelo nome)'
                : 'Transferência presumida pelo seu nome (falta o extrato da outra conta)'}
          </span>
        )}
        {valor.tipoEconomico === 'CompraTerceiros' && (
          <span className="badge badge--terceiros" data-testid={`classificacao-terceiro-${entidadeDefinitivaId}`}>
            Compra para terceiros{valor.terceiro ? `: ${valor.terceiro}` : ''}
          </span>
        )}
        {valor.origem === 'regra' && !(aprendizado && valor.aprendidaDeDecisaoAnterior === true) && (
          <span className="badge badge--automatico" data-testid={`classificacao-origem-regra-${entidadeDefinitivaId}`}>
            Classificado automaticamente
          </span>
        )}
        <button
          type="button"
          className="botao-secundario"
          data-testid={`classificacao-editar-${entidadeDefinitivaId}`}
          onClick={abrir}
        >
          {rotuloAbrir}
        </button>
        <button
          type="button"
          className="botao-link"
          data-testid={`classificacao-historico-toggle-${entidadeDefinitivaId}`}
          onClick={() => void alternarHistorico()}
        >
          {historicoAberto ? 'Ocultar histórico' : 'Ver histórico'}
        </button>
        {historicoAberto && (
          <ul className="classificacao-historico" data-testid={`classificacao-historico-${entidadeDefinitivaId}`}>
            {historico.length === 0 && <li data-testid={`classificacao-historico-vazio-${entidadeDefinitivaId}`}>Sem alterações registradas.</li>}
            {historico.map((linha, indice) => (
              <li key={indice} data-testid={`classificacao-historico-item-${entidadeDefinitivaId}-${indice}`}>
                {ROTULO_CAMPO[linha.campo as NomeCampo] ?? linha.campo}: {linha.valorAnterior ?? '(vazio)'} → {linha.valorNovo ?? '(vazio)'} em {formatarMomentoExibicao(linha.alteradoEm)}
              </li>
            ))}
          </ul>
        )}
        {avisoLote && (
          <p className="home__nota" role="status" data-testid={`classificacao-lote-bloqueado-${entidadeDefinitivaId}`}>
            {avisoLote}
          </p>
        )}
        {sugestaoLote && (
          <div className="classificacao-lote" data-testid={`classificacao-lote-${entidadeDefinitivaId}`} data-navegacao-rapida-bloqueada="true">
            <span>
              Aplicar também a {sugestaoLote.ids.length}{' '}
              {sugestaoLote.ids.length === 1 ? 'outra movimentação correspondente' : 'outras movimentações correspondentes'}?
            </span>
            <button
              type="button"
              className="botao-primario"
              data-testid={`classificacao-lote-aplicar-${entidadeDefinitivaId}`}
              disabled={aplicandoLote}
              onClick={() => void aplicarLote()}
            >
              Aplicar
            </button>
            <button
              type="button"
              className="botao-secundario"
              data-testid={`classificacao-lote-recusar-${entidadeDefinitivaId}`}
              onClick={() => setSugestaoLote(null)}
            >
              Não, obrigado
            </button>
          </div>
        )}
      </span>
    )
  }

  return (
    <div className="classificacao-form" data-testid={`classificacao-form-${entidadeDefinitivaId}`} data-navegacao-rapida-bloqueada="true">
      {campos.map((campo) => {
        const estado = campoEstados[campo]
        const idCampo = `classificacao-campo-${entidadeDefinitivaId}-${campo}-valor`
        if (simplificado) {
          const removido = estado.acao === 'limpar'
          const vazioEditado = estado.acao === 'definir' && estado.valor.trim() === ''
          const editar = (novoValor: string) => atualizarCampo(campo, {
            valor: novoValor,
            acao: novoValor === (baseEdicao[campo] ?? '') ? 'preservar' : 'definir'
          })
          return (
            <div className="classificacao-form__campo" key={campo}>
              <label htmlFor={idCampo}>{ROTULO_CAMPO[campo]}</label>
              {campo === 'tipoEconomico' ? (
                <select id={idCampo} data-testid={idCampo} value={removido ? '' : estado.valor} disabled={salvando || removido}
                  aria-invalid={vazioEditado} aria-describedby={vazioEditado ? `${idCampo}-aviso` : undefined}
                  onChange={(evento) => editar(evento.target.value)}>
                  <option value="">Sem classificação</option>
                  {(aprendizado ? TIPOS_COM_TERCEIROS : TIPOS_ECONOMICOS).map((tipo) => <option key={tipo} value={tipo}>{ROTULO_TIPO_ECONOMICO[tipo] ?? tipo}</option>)}
                </select>
              ) : (
                <input id={idCampo} data-testid={idCampo} type="text" value={removido ? '' : estado.valor} disabled={salvando || removido}
                  placeholder="Sem classificação" aria-invalid={vazioEditado} aria-describedby={vazioEditado ? `${idCampo}-aviso` : undefined}
                  list={aprendizado && (campo === 'categoria' || campo === 'subcategoria') ? `classificacao-taxonomia-${campo}-${entidadeDefinitivaId}` : undefined}
                  onChange={(evento) => editar(evento.target.value)} />
              )}
              {vazioEditado && <span id={`${idCampo}-aviso`}>Preencha o campo ou use Remover classificação.</span>}
              {removido && <span role="status">Classificação será removida ao salvar.</span>}
              <button type="button" className="botao-link" disabled={salvando || (!removido && baseEdicao[campo] === null && estado.valor === '')}
                data-testid={`classificacao-campo-${entidadeDefinitivaId}-${campo}-remover`}
                aria-label={`${removido ? 'Desfazer remoção' : 'Remover classificação'}: ${ROTULO_CAMPO[campo]}`}
                onClick={() => atualizarCampo(campo, removido ? { acao: estado.valor === (baseEdicao[campo] ?? '') ? 'preservar' : 'definir' } : { acao: 'limpar' })}>
                {removido ? 'Desfazer remoção' : 'Remover classificação'}
              </button>
            </div>
          )
        }
        return (
          <div className="classificacao-form__campo" key={campo}>
            <label>{ROTULO_CAMPO[campo]}</label>
            <select
              data-testid={`classificacao-campo-${entidadeDefinitivaId}-${campo}-acao`}
              value={estado.acao}
              onChange={(evento) => atualizarCampo(campo, { acao: evento.target.value as AcaoLocal })}
            >
              <option value="preservar">Manter</option>
              <option value="definir">Definir</option>
              <option value="limpar">Limpar</option>
            </select>
            {estado.acao === 'definir' && campo === 'tipoEconomico' && (
              <select
                data-testid={`classificacao-campo-${entidadeDefinitivaId}-${campo}-valor`}
                value={estado.valor}
                onChange={(evento) => atualizarCampo(campo, { valor: evento.target.value })}
              >
                <option value="">Selecione…</option>
                {(aprendizado ? TIPOS_COM_TERCEIROS : TIPOS_ECONOMICOS).map((tipo) => (
                  <option key={tipo} value={tipo}>
                    {ROTULO_TIPO_ECONOMICO[tipo] ?? tipo}
                  </option>
                ))}
              </select>
            )}
            {estado.acao === 'definir' && campo !== 'tipoEconomico' && (
              <input
                type="text"
                list={aprendizado && (campo === 'categoria' || campo === 'subcategoria') ? `classificacao-taxonomia-${campo}-${entidadeDefinitivaId}` : undefined}
                data-testid={`classificacao-campo-${entidadeDefinitivaId}-${campo}-valor`}
                value={estado.valor}
                onChange={(evento) => atualizarCampo(campo, { valor: evento.target.value })}
              />
            )}
          </div>
        )
      })}

      {removerCategoriaComSubcategoria && <p role="note">{orientacaoRemocao}</p>}

      {compraTerceiros && (
        <fieldset className="classificacao-terceiros" data-testid={`classificacao-terceiros-${entidadeDefinitivaId}`}>
          <legend>Compra para terceiros</legend>
          <p className="home__nota">Continua na fatura e na conferência do cartão, mas não entra nas suas despesas pessoais. A categoria é opcional e independente.</p>
          <label htmlFor={`classificacao-terceiro-nome-${entidadeDefinitivaId}`}>Para quem foi a compra?</label>
          <input id={`classificacao-terceiro-nome-${entidadeDefinitivaId}`} data-testid={`classificacao-terceiro-nome-${entidadeDefinitivaId}`} type="text" maxLength={60} value={terceiroNome}
            list={`classificacao-terceiros-nomes-${entidadeDefinitivaId}`} disabled={salvando} placeholder="Nome da pessoa" onChange={(evento) => setTerceiroNome(evento.target.value)} />
          <datalist id={`classificacao-terceiros-nomes-${entidadeDefinitivaId}`}>{nomesTerceiros.map((n) => <option key={n} value={n} />)}</datalist>
          <div role="radiogroup" aria-label="Alcance da decisão" className="classificacao-terceiros__alcance">
            <label><input type="radio" name={`classificacao-terceiro-alcance-${entidadeDefinitivaId}`} data-testid={`classificacao-terceiro-so-esta-${entidadeDefinitivaId}`} checked={!ensinarTerceiros} disabled={salvando} onChange={() => setEnsinarTerceiros(false)} /> Só esta compra</label>
            <label><input type="radio" name={`classificacao-terceiro-alcance-${entidadeDefinitivaId}`} data-testid={`classificacao-terceiro-ensinar-${entidadeDefinitivaId}`} checked={ensinarTerceiros} disabled={salvando} onChange={() => setEnsinarTerceiros(true)} /> Lembrar para as próximas compras iguais neste cartão</label>
          </div>
        </fieldset>
      )}

      {aprendizado && (
        <>
          <datalist id={`classificacao-taxonomia-categoria-${entidadeDefinitivaId}`}>
            {[...new Set(taxonomia.map((t) => t.categoria))].map((categoria) => (
              <option key={categoria} value={categoria} />
            ))}
          </datalist>
          <datalist id={`classificacao-taxonomia-subcategoria-${entidadeDefinitivaId}`}>
            {/* Com a categoria definida nesta correção, só as subcategorias DELA são sugeridas (antes: todas, e o par inexistente era salvo). */}
            {[...new Set(taxonomia.filter((t) => campoEstados.categoria.acao !== 'definir' || campoEstados.categoria.valor.trim() === '' || t.categoria === campoEstados.categoria.valor.trim()).map((t) => t.subcategoria))].map((subcategoria) => (
              <option key={subcategoria} value={subcategoria} />
            ))}
          </datalist>
          <label className="classificacao-form__so-desta-vez">
            <input
              type="checkbox"
              data-testid={`classificacao-so-desta-vez-${entidadeDefinitivaId}`}
              checked={soDestaVez}
              disabled={simplificado && salvando}
              onChange={(evento) => setSoDestaVez(evento.target.checked)}
            />{' '}
            Só desta vez (o Aureon não aprende com esta correção)
          </label>
        </>
      )}

      {erro && (
        <div className="classificacao-form__erro" role={simplificado ? 'alert' : undefined} data-testid={`classificacao-erro-${entidadeDefinitivaId}`}>
          <span>{erro}</span>
          <button type="button" className="botao-link" data-testid={`classificacao-recarregar-${entidadeDefinitivaId}`} disabled={simplificado && salvando} onClick={() => void recarregar()}>
            {simplificado ? 'Recarregar e descartar edição' : 'Recarregar'}
          </button>
        </div>
      )}

      <div className="classificacao-form__acoes">
        <button type="button" className="botao-primario" data-testid={`classificacao-salvar-${entidadeDefinitivaId}`} disabled={salvando} onClick={() => void salvar()}>
          Salvar
        </button>
        <button type="button" className="botao-secundario" data-testid={`classificacao-cancelar-${entidadeDefinitivaId}`} disabled={simplificado && salvando} onClick={fechar}>
          Cancelar
        </button>
      </div>
    </div>
  )
}
