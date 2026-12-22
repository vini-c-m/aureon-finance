import { arquivosDoArraste, entradasDe, filtrarSelecaoDePasta, temPastaNoArraste } from './arquivos-de-pasta'
import { rotuloCompetencia } from '../despesas/FaturasDespesas'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import type { CompetenciaDeclaradaIpc, DocumentoHistoricoIpc, PeriodoIpc, ResultadoCapacidade } from '../../../application/ipc-contract'
import type { ExperienceDefinition } from '../experiences'
import { formatarMesAno, formatarRangePeriodo, humanizarFormatoDocumento } from '../format'
import { DeclararCompetenciaInline } from '../patrimonio/DeclararCompetencia'
import { RevisaoOcrAssistido } from './RevisaoOcrAssistido'
import { PedirSenhaNoCard } from './PedirSenhaNoCard'
import { IntegridadeDocumento, ProgressoDocumento, ProgressoLote } from './ProgressoImportacao'
import { AdicionarManualNaDivergencia } from '../financeiro/MovimentacoesManuais'
import { ReavaliarClassificacoes } from '../configuracoes/ReavaliarClassificacoes'
import { OcrInterrompidos } from '../pendencias/OcrInterrompidos'
import { ROTULO_MOTIVO_RECUSA } from '../pendencias/DocumentosRecusados'
import { RecusadosEmDocumentos, useRecusadosPersistidos } from './RecusadosEmDocumentos'
import { AbasDocumentos, chipDoDocumento, FiltrosOrganizados, filtrarOrganizados, FILTROS_ORGANIZADOS_PADRAO, podeRecolher, recolhimentoDe, situacoesDasAbas, type AbaDocumentos } from './organizacao-documentos'
import '../pendencias/central.css'
import { FaturasDespesas } from '../despesas/FaturasDespesas'
import { CompetenciasDeclaradas } from '../patrimonio/CompetenciasDeclaradas'
import { VinculoTitularidade } from '../patrimonio/VinculoTitularidade'
import { ehErroBancoOcupado } from '../../../application/banco-ocupado'
import { ORIENTACAO_PROCESSAMENTO_PENDENTE, OrientacaoDocumento, orientacaoDaMensagem, orientacaoForaDosTotais } from './avisos-documento'
import {
  aoConcluirLoteReconhecido,
  enfileirarArquivos,
  limparResultadosFinalizados,
  dispensarResultado,
  MENSAGEM_ERRO_GENERICO,
  registrarMesInformado,
  useImportacaoDaSessao,
  type DocumentoEmFila
} from './importacao-store'
import { inteiramenteJaNaBase, resumirImportacao, TIPOS_REGISTRO_IMPORTADO, totalDe, type ContagemPorTipo, type ResumoImportacao } from './resumo-importacao'

/**
 * Ícones inline (V3). Só
 * decoração de estado, nunca dado novo.
 */
function IconeCheck() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  )
}
function IconeErro() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5M12 15.5h.01" />
    </svg>
  )
}
function IconeSpinner() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="documento-estado__spinner">
      <path d="M12 3a9 9 0 1 0 9 9" />
    </svg>
  )
}
function IconeDocumento() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
    </svg>
  )
}

const MENSAGEM_NAO_SUPORTADO = 'Este tipo de documento ainda não é suportado pelo Aureon.'

/** Acima disto a lista de resultados da sessão recolhe o que terminou sem nada a decidir. */
export const LIMITE_LISTA_COMPACTA = 12

/** Uma linha por arquivo que terminou sem pendência: nome, o que foi (formato) e se já estava na base. O cartão completo abre por "Ver detalhes". */
function LinhaCompacta({ doc, aoExpandir }: { doc: DocumentoEmFila; aoExpandir: () => void }) {
  const r = doc.resultado
  const formato = r?.reconhecido ? humanizarFormatoDocumento(r.formato) : ''
  const texto = doc.estado === 'nao_processado'
    ? 'Recusado antes, importado depois nesta sessão — nada duplicado'
    : `Documento organizado${formato ? ` — ${formato}` : ''}${r?.reconhecido && inteiramenteJaNaBase(r) ? ' · já na base' : ''}`
  return (
    <span className="documento-linha-compacta">
      <span className="documento-estado documento-estado--ok" data-testid="documento-estado">{texto}</span>
      <button type="button" className="botao-link" data-testid="documento-expandir" onClick={aoExpandir}>Ver detalhes</button>
    </span>
  )
}
/**
 * Mesmo texto emitido por `processar-documento.ts` quando o documento é protegido e não há credencial utilizável. O renderer só
 * usa a igualdade para oferecer a AÇÃO de navegar a Configurações — nunca para criar regra financeira. Dívida: o contrato deveria
 * trazer um `motivo` estruturado (ver relatório).
 */
export const MENSAGEM_CREDENCIAL_AUSENTE = 'Não foi possível acessar a credencial necessária para abrir este documento.'

/** A pessoa pediu para lembrar a senha e ela não foi guardada. A tela só mostra o motivo que o processo principal informou. */
const MENSAGEM_SENHA_NAO_GUARDADA: Record<'outra-ja-guardada' | 'nao-abre' | 'nao-aplicavel' | 'falhou', string> = {
  'outra-ja-guardada': 'Já havia uma senha guardada para este tipo de documento. Ela foi mantida; a senha digitada agora não foi guardada. Para trocar, use Configurações › Credenciais de documentos protegidos.',
  'nao-abre': 'A senha digitada não abre este arquivo: ele foi importado com a senha que já estava guardada. Nada foi alterado.',
  'nao-aplicavel': 'O Aureon não guarda senha para este tipo de documento.',
  falhou: 'Não foi possível guardar a senha neste computador. Você pode cadastrá-la em Configurações › Credenciais de documentos protegidos.'
}

/**
 * Copy de reapresentação (V1 UX premium) — decisão de produto explícita
 * substituindo a copy anterior (
 * §29, "Este documento já foi apresentado anteriormente"), mesmo padrão já
 * usado em "" para revisões de UX aprovadas nesta sessão
 * o texto do produto muda, o comportamento (nunca duplica dado) não.
 */
const COPY_REAPROVEITADO = 'Este documento já faz parte da sua base. Nenhum dado foi duplicado.'

const ROTULO_CAPACIDADE: Record<ResultadoCapacidade['capacidade'], { nome: string; unidade: string; /** Singular e gênero, para a concordância de "1 posição identificada" × "2 posições identificadas". */ singular?: string; feminino?: boolean; texto?: (quantidade: number) => string }> = {
  posicao: { nome: 'Posição', unidade: 'posições', singular: 'posição', feminino: true },
  receita: { nome: 'Receitas', unidade: 'receitas', singular: 'receita', feminino: true },
  'posicao-renda-fixa': { nome: 'Renda Fixa', unidade: 'posições', singular: 'posição', feminino: true },
  'posicao-fundos': { nome: 'Fundos', unidade: 'posições', singular: 'posição', feminino: true },
  'renda-recebida': { nome: 'Rendas recebidas (Conta Corrente)', unidade: 'créditos', singular: 'crédito', feminino: false },
  // Só registro de leitura (conferência do Sumário); não entra no patrimônio informado nem em nenhuma soma.
  'posicao-previdencia': {
    nome: 'Previdência',
    unidade: 'fundos de plano',
    texto: (n) => `${n} ${n === 1 ? 'fundo de plano lido' : 'fundos de plano lidos'}; usado só para conferir o Sumário, fora do patrimônio informado.`
  },
  // Conferência do Sumário ("Derivativos"); não entra no patrimônio informado nem em nenhuma soma.
  'posicao-opcoes': {
    nome: 'Opções',
    unidade: 'séries',
    texto: (n) => `${n} ${n === 1 ? 'série de opção lida' : 'séries de opções lidas'}; usadas só para conferir o Sumário, fora do patrimônio informado.`
  },
  // Sumário completo, valores em trânsito, saldo da conta e resultado do aluguel: só conferência; nada entra no patrimônio informado.
  'conferencia-sumario': {
    nome: 'Conferência do Sumário',
    unidade: 'itens',
    texto: (n) => `${n} ${n === 1 ? 'item lido' : 'itens lidos'} para conferir o Sumário (trânsito, saldo da conta, aluguel); fora do patrimônio informado.`
  },
  'retorno-fundos': { nome: 'Retorno informado dos fundos', unidade: 'fundos', singular: 'fundo', feminino: false },
  // Só registro para revisão: nada vira lançamento, aporte, retirada nem total. A decisão (e o escopo) é do usuário, em Pendências.
  'fluxos-conta': {
    nome: 'Movimentos da conta corrente',
    unidade: 'movimentos',
    // O número lido não é o número de decisões. Pendências mostra só os PIX/transferências sem prova nos documentos e sem decisão sua; o resto já está comprovado ou é aplicação.
    texto: (n) => `${n} ${n === 1 ? 'movimento lido e guardado' : 'movimentos lidos e guardados'}. Só os PIX e transferências que os documentos não provam aparecem em Pendências para sua decisão. Nada foi lançado nem somado.`
  },
  operacoes: { nome: 'Operações Finalizadas', unidade: 'operações', singular: 'operação', feminino: true }
}

/** "1 posição identificada", "2 posições identificadas", "1 crédito identificado" — número, substantivo e particípio concordam. */
export function textoQuantidadeIdentificada(n: number, rotulo: { unidade: string; singular?: string; feminino?: boolean }): string {
  const um = n === 1
  const substantivo = um && rotulo.singular ? rotulo.singular : rotulo.unidade
  const participio = rotulo.feminino ? (um ? 'identificada' : 'identificadas') : um ? 'identificado' : 'identificados'
  return `${n} ${substantivo} ${participio}`
}

function textoCapacidade(cap: ResultadoCapacidade): string {
  const rotulo = ROTULO_CAPACIDADE[cap.capacidade]
  if (!cap.sucesso) return `${rotulo.nome}: ${cap.mensagem}`
  if (rotulo.texto) return `${rotulo.nome}: ${rotulo.texto(cap.quantidadePreparada)}`
  // A contagem do cartão e a da lista "Documentos organizados" são a mesma conta: as receitas com data de pagamento (na lista) mais as a receber, sem data (fora dos totais).
  if (cap.capacidade === 'receita' && cap.aReceberSemData !== undefined && cap.aReceberSemData > 0) {
    const n = cap.aReceberSemData
    return `${rotulo.nome}: ${textoQuantidadeIdentificada(cap.quantidadePreparada, rotulo)} (${cap.quantidadePreparada - n} com data de pagamento; ${n} a receber, sem data, fora dos totais)`
  }
  return `${rotulo.nome}: ${textoQuantidadeIdentificada(cap.quantidadePreparada, rotulo)}`
}

/**
 * Tela "Adicionar documentos" (
 * V1 UX premium). Orientada a documento, nunca a detalhes técnicos: o
 * componente só recebe de volta o contrato seguro de UI
 * (ProcessarArquivoResult) — nunca hash, proveniência, campo bruto ou erro
 * técnico. Documentos de capacidade única (Banco A) e multi-capacidade
 * (BTG) têm apresentação própria — nunca um total genérico misturando
 * capacidades diferentes. "Documentos organizados" (memória do Aureon) é
 * consulta pura sobre o que já foi persistido — nunca recalculada aqui.
 */
/** Leva à edição explícita do mês (aba "Mês e titular", nesta mesma tela). Não grava nada. */
function irParaEdicaoDoMes() {
  const aba = document.querySelector<HTMLButtonElement>('[data-testid="docs-aba-mes"]')
  if (!aba) return
  aba.click()
  aba.focus()
  if (typeof aba.scrollIntoView === 'function') aba.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}

/** A pergunta no próprio cartão de importação usa a mesma sugestão de Patrimônio; sem leitura, pergunta sem sugestão. */
function PerguntarMes({ documentoFisicoId, contexto, onDeclarado }: { documentoFisicoId: string; contexto: string; onDeclarado: (periodo: PeriodoIpc) => void }) {
  const [sugestao, setSugestao] = useState<PeriodoIpc | undefined>(undefined)
  useEffect(() => {
    let cancelado = false
    Promise.resolve()
      .then(() => window.aureon?.patrimonio?.documentosComCompetenciaPendente?.())
      .then((lista) => {
        if (!cancelado) setSugestao(lista?.find((d) => d.documentoFisicoId === documentoFisicoId)?.sugestao)
      })
      .catch(() => undefined)
    return () => {
      cancelado = true
    }
  }, [documentoFisicoId])
  return <DeclararCompetenciaInline documentoFisicoId={documentoFisicoId} versaoEsperada={0} contexto={contexto} sugestao={sugestao} onDeclarado={onDeclarado} />
}

/** Meses vigentes lidos do banco (consulta): `porDocumento` é `null` enquanto não há leitura; `erro` = a leitura falhou e nada pode ser afirmado sobre o mês atual. */
interface MesesVigentes {
  porDocumento: ReadonlyMap<string, CompetenciaDeclaradaIpc> | null
  carregando: boolean
  erro: boolean
}

/**
 * Mês de um documento que não o traz internamente. TODA linha do resultado referente ao mesmo documento mostra a decisão VIGENTE: a pergunta só
 * aparece enquanto não existe mês registrado. Fontes, nesta ordem: o que está gravado agora (consulta `competenciasDeclaradas`), o que foi informado nesta sessão
 * (armazém da importação, sobrevive à troca de tela) e o que o backend devolveu ao reapresentar. Nada é gravado aqui; alterar o mês é sempre uma ação explícita.
 * O texto diz de onde o mês veio: informado por você ou identificado pelo Aureon (posição XP) — nunca apresentado como lido do próprio documento.
 */
function MesDoDocumento({ doc, vigentes, contexto, aoDeclarar, loteEmAndamento }: { doc: DocumentoEmFila; vigentes: MesesVigentes; contexto: string; aoDeclarar: (documentoFisicoId: string, periodo: PeriodoIpc) => void; loteEmAndamento: boolean }) {
  const r = doc.resultado
  if (!r?.reconhecido || (r.modelo !== 'multi-capacidade' && r.modelo !== 'fatura-santander')) return null
  const id = r.documentoFisicoId
  const perguntouNestaLinha = r.precisaCompetenciaDeclarada === true
  if (!id || (!perguntouNestaLinha && !r.competenciaDeclarada)) return null

  const temEdicao = typeof window.aureon?.patrimonio?.competenciasDeclaradas === 'function'
  const gravado = vigentes.porDocumento?.get(id)
  const conhecido: PeriodoIpc | undefined = gravado?.periodo ?? doc.mesInformadoNaSessao ?? r.competenciaDeclarada

  if (!conhecido) {
    // Leitura dos meses em curso, ou lote ainda importando: o XP do mesmo lote pode identificar o mês, então a pergunta só aparece ao fim, se ainda faltar evidência.
    if (vigentes.carregando || loteEmAndamento) return null
    return <PerguntarMes documentoFisicoId={id} contexto={contexto} onDeclarado={(periodo) => aoDeclarar(id, periodo)} />
  }
  if (vigentes.erro) {
    return (
      <span className="documento-estado__nota" data-testid="competencia-nao-confirmada">
        Este documento já tem mês registrado, mas não foi possível confirmar agora qual é o mês atual. Nada foi alterado.{' '}
        {temEdicao && <button type="button" className="botao-link" onClick={irParaEdicaoDoMes}>Ver o mês registrado</button>}
      </span>
    )
  }
  const origem = gravado?.origem === 'identificada-pelo-xp' ? 'identificado pelo Aureon pela posição XP do mesmo titular' : null
  return perguntouNestaLinha ? (
    <span className="documento-estado__nota" data-testid="competencia-declarada-confirmacao">
      Mês registrado: <b>{formatarMesAno(conhecido)}</b>, {origem ?? 'informado por você'}. Nenhuma ação pendente neste documento.{' '}
      {temEdicao && (
        <button type="button" className="botao-link" data-testid="competencia-declarada-alterar" onClick={irParaEdicaoDoMes}>
          Alterar o mês
        </button>
      )}
    </span>
  ) : (
    <span className="documento-estado__nota" data-testid="competencia-ja-registrada">
      Mês deste documento: <b>{formatarMesAno(conhecido)}</b>, {origem ?? 'como você já informou'}. Nada foi perguntado de novo nem alterado.{' '}
      {temEdicao && (
        <button type="button" className="botao-link" data-testid="competencia-ja-registrada-alterar" onClick={irParaEdicaoDoMes}>
          Alterar o mês
        </button>
      )}
    </span>
  )
}

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`

function LinhaDoResumo({ titulo, nota, contagem, prefixo }: { titulo: string; nota: string; contagem: ContagemPorTipo; prefixo: string }) {
  if (totalDe(contagem) === 0) return null
  return (
    <div className="docs-resumo__linha" data-testid={`${prefixo}linha`}>
      <dt>
        {titulo} <span className="docs-resumo__nota">{nota}</span>
      </dt>
      <dd>
        {TIPOS_REGISTRO_IMPORTADO.filter(({ tipo }) => contagem[tipo] > 0).map(({ tipo, rotulo, testid }) => (
          <span key={tipo} data-testid={`${prefixo}${testid}`}>{`${rotulo}: ${contagem[tipo]}`}</span>
        ))}
      </dd>
    </div>
  )
}

/**
 * O resumo separa ARQUIVOS (novos, já na base, não importados) de REGISTROS (novos × já na base). Reapresentar um arquivo aumenta só "já estavam na base"
 * "lidos nos arquivos" (a soma) só aparece quando houve reapresentação, e nunca como total da base. Os testids `resumo-<tipo>` são os registros NOVOS.
 */
function ResumoDaImportacao({ resumo }: { resumo: ResumoImportacao }) {
  const a = resumo.arquivos
  const houveRepetidos = totalDe(resumo.jaNaBase) > 0
  const haAguardando = totalDe(resumo.aguardando) > 0
  const lidos = Object.fromEntries(TIPOS_REGISTRO_IMPORTADO.map(({ tipo }) => [tipo, resumo.novos[tipo] + resumo.jaNaBase[tipo] + resumo.aguardando[tipo]])) as ContagemPorTipo
  if (a.novos + a.jaNaBase + a.recusados + a.resolvidosDepois === 0) return null
  return (
    <div className="docs-resumo" role="group" aria-label="Resumo desta importação" data-testid="resumo-importacao">
      <p className="docs-resumo__arquivos" data-testid="resumo-arquivos">
        <b>{plural(a.enviados, 'arquivo enviado', 'arquivos enviados')}</b>
        <span data-testid="resumo-arquivos-novos">{plural(a.novos, 'novo', 'novos')}</span>
        <span data-testid="resumo-arquivos-ja-na-base">{plural(a.jaNaBase, 'já estava na base', 'já estavam na base')}</span>
        <span data-testid="resumo-arquivos-recusados">{plural(a.recusados, 'não importado', 'não importados')}</span>
        {a.resolvidosDepois > 0 && <span data-testid="resumo-arquivos-resolvidos-depois">{plural(a.resolvidosDepois, 'recusa resolvida ao reenviar', 'recusas resolvidas ao reenviar')}</span>}
        {a.emAndamento > 0 && <span data-testid="resumo-arquivos-em-andamento">{`${a.emAndamento} em andamento`}</span>}
      </p>
      <div className="docs-resumo__pilha" aria-hidden="true">
        {([['novos', a.novos], ['base', a.jaNaBase], ['recusados', a.recusados]] as const).map(([tipo, n]) => (n > 0 ? <i key={tipo} data-tipo={tipo} style={{ flexGrow: n }} /> : null))}
      </div>
      <dl className="docs-resumo__registros">
        <LinhaDoResumo titulo="Registros novos" nota="entraram na base agora" contagem={resumo.novos} prefixo="resumo-" />
        <LinhaDoResumo titulo="Já estavam na base" nota="conferidos, não foram somados de novo" contagem={resumo.jaNaBase} prefixo="resumo-ja-na-base-" />
        <LinhaDoResumo titulo="Aguardando decisão" nota="ainda fora dos totais; decida em Pendências" contagem={resumo.aguardando} prefixo="resumo-aguardando-" />
        {(houveRepetidos || haAguardando) && <LinhaDoResumo titulo="Lidos nos arquivos" nota={`novos + já na base${haAguardando ? ' + aguardando decisão' : ''}; não é o total da sua base`} contagem={lidos} prefixo="resumo-lidos-" />}
      </dl>
      {houveRepetidos && (
        <p className="docs-resumo__aviso" data-testid="resumo-importacao-nota">
          Enviar de novo um arquivo que já estava na base não contabiliza nada de novo: ele foi apenas conferido.
        </p>
      )}
    </div>
  )
}

/**
 * Destino das linhas de um extrato que não entrou inteiro como novo: novas, já contabilizadas e aguardando decisão, cada uma dita pelo nome. Num arquivo
 * reapresentado nada é novo: o que ele tem nos totais já estava contabilizado.
 */
function destinoDasLinhas(r: { reaproveitado: boolean; movimentacoesPromovidas?: number; movimentacoesJaNosTotais?: number; movimentacoesAguardandoDecisao?: number }): string {
  const promovidas = r.movimentacoesPromovidas ?? 0
  const novas = r.reaproveitado ? 0 : promovidas
  const contabilizadas = (r.movimentacoesJaNosTotais ?? 0) + (r.reaproveitado ? promovidas : 0)
  const aguardando = r.movimentacoesAguardandoDecisao ?? 0
  if (aguardando === 0) return `${plural(novas, 'nova organizada', 'novas organizadas')}, ${plural(contabilizadas, 'já estava', 'já estavam')} nos totais`
  return [plural(novas, 'nova', 'novas'), plural(contabilizadas, 'já contabilizada', 'já contabilizadas'), `${plural(aguardando, 'aguarda', 'aguardam')} sua decisão em Pendências`].join(' · ')
}

/**
 * Período na lista "Documentos organizados". Com data no próprio documento, é o período lido dele. Sem data interna, mas com mês registrado, mostra esse mês e
 * DIZ a origem (informado por você / identificado pelo Aureon) — nunca como se o documento o trouxesse. Sem nenhum dos dois: "Período não identificado".
 */
function periodoDoOrganizado(doc: DocumentoHistoricoIpc, vigentes: MesesVigentes): string {
  // O mês que MANDA (competência: vencimento, data-base, declarado) vem antes do intervalo das datas dos movimentos
  if (doc.competencia) {
    const rotulo = rotuloCompetencia(doc.competencia, vigentes.erro ? undefined : vigentes.porDocumento?.get(doc.documentoFisicoId)?.origem)
    const intervalo = doc.periodo && (doc.periodo.inicio.ano !== doc.periodo.fim.ano || doc.periodo.inicio.mes !== doc.periodo.fim.mes) ? ` · movimentos de ${formatarRangePeriodo(doc.periodo)}` : ''
    return `${rotulo}${intervalo}`
  }
  if (doc.periodo) {
    if (doc.excluivel === true && !vigentes.porDocumento?.has(doc.documentoFisicoId)) return `movimentos de ${formatarRangePeriodo(doc.periodo)} · sem mês definido`
    return formatarRangePeriodo(doc.periodo)
  }
  const gravado = vigentes.erro ? undefined : vigentes.porDocumento?.get(doc.documentoFisicoId)
  if (!gravado) return formatarRangePeriodo(null)
  return `${formatarRangePeriodo({ inicio: gravado.periodo, fim: gravado.periodo })} · ${gravado.origem === 'identificada-pelo-xp' ? 'mês identificado pelo Aureon' : 'mês informado por você'}`
}

export function AdicionarDocumentos({ onNavigate, onCompetenciaDeclarada }: { onNavigate: (id: ExperienceDefinition['id']) => void; onCompetenciaDeclarada?: () => void }) {
  // Resultado da importação da SESSÃO (fora do componente): sair da tela no meio de um lote não apaga o desfecho de nenhum arquivo.
  const documentos = useImportacaoDaSessao()
  const [arrastando, setArrastando] = useState(false)
  // Navegação interna: `null` = escolha automática (resultado da sessão ou base vazia → importação; senão o acervo). Depois de escolhida, só um lote novo troca de aba.
  const [abaEscolhida, setAba] = useState<AbaDocumentos | null>(null)
  const [filtros, setFiltros] = useState(FILTROS_ORGANIZADOS_PADRAO)
  const [historico, setHistorico] = useState<DocumentoHistoricoIpc[] | null>(null)
  // Falha de leitura nunca vira "nenhum documento organizado"; a última lista lida é preservada e declarada como não atualizada.
  const [erroHistorico, setErroHistorico] = useState(false)
  // Meses vigentes dos documentos sem mês interno, LIDOS do banco (consulta). As linhas do resultado refletem a decisão atual — inclusive depois de sair e
  // voltar, de reapresentar o arquivo ou de corrigir o mês em "Mês e titular dos documentos". Nenhuma gravação acontece para atualizar a tela.
  const [vigentes, setVigentes] = useState<MesesVigentes>(() => ({ porDocumento: null, carregando: typeof window.aureon?.patrimonio?.competenciasDeclaradas === 'function', erro: false }))
  // Exploração compacta (V3 — mesmo padrão de Patrimônio/Despesas): "Documentos organizados" pode
  // crescer indefinidamente com o uso; nunca dezenas de cards em sequência por padrão.
  const [mostrarTodosOrganizados, setMostrarTodosOrganizados] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const inputPastaRef = useRef<HTMLInputElement>(null)

  const carregarHistorico = useCallback(() => {
    return Promise.resolve()
      .then(() => window.aureon.documentos.listarOrganizados())
      .then((resultado) => { setHistorico(resultado); setErroHistorico(false) })
      // Banco ocupado: mantém a lista já carregada (o aviso global informa que pode estar desatualizada) em vez de mostrá-la vazia.
      .catch((erro) => { if (!ehErroBancoOcupado(erro)) setErroHistorico(true) })
  }, [])

  const carregarVigentes = useCallback(async () => {
    if (typeof window.aureon?.patrimonio?.competenciasDeclaradas !== 'function') return
    try {
      const lista = await window.aureon.patrimonio.competenciasDeclaradas()
      setVigentes({ porDocumento: new Map(lista.map((item) => [item.documentoFisicoId, item])), carregando: false, erro: false })
    } catch {
      // Sem leitura não se afirma qual é o mês atual: as linhas dizem que há mês registrado, sem citar um mês que pode ter sido corrigido.
      setVigentes((atual) => ({ porDocumento: atual.porDocumento, carregando: false, erro: true }))
    }
  }, [])

  useEffect(() => {
    carregarHistorico()
    void carregarVigentes()
  }, [carregarHistorico, carregarVigentes])

  // Enquanto houver arquivo na fila os meses ficam "em leitura" (nenhuma pergunta); ao esvaziar, relê e só então pergunta o que ainda faltar.
  const loteEmAndamento = documentos.some((d) => d.estado === 'aguardando' || d.estado === 'identificando')
  const houveLote = useRef(false)
  // Antes de pintar: ao esvaziar a fila a tela não pode mostrar, nem por um instante, uma pergunta que a releitura vai eliminar.
  useLayoutEffect(() => {
    if (typeof window.aureon?.patrimonio?.competenciasDeclaradas !== 'function') return
    if (loteEmAndamento) houveLote.current = true
    else if (houveLote.current) {
      houveLote.current = false
      setVigentes((atual) => ({ ...atual, carregando: true }))
      void carregarVigentes()
    }
  }, [loteEmAndamento, carregarVigentes])

  // Lote reconhecido terminou: relê "Documentos organizados" e os meses vigentes enquanto esta tela estiver montada.
  useEffect(() => aoConcluirLoteReconhecido(async () => { await Promise.all([carregarHistorico(), carregarVigentes()]) }), [carregarHistorico, carregarVigentes])

  const aoDeclararMes = useCallback((documentoFisicoId: string, periodo: PeriodoIpc) => {
    registrarMesInformado(documentoFisicoId, periodo)
    void carregarVigentes()
    onCompetenciaDeclarada?.()
  }, [carregarVigentes, onCompetenciaDeclarada])

  const quantidadeAnterior = useRef(documentos.length)
  useLayoutEffect(() => {
    if (documentos.length > quantidadeAnterior.current) setAba('importacao')
    quantidadeAnterior.current = documentos.length
  }, [documentos.length])

  // Arquivos podem ser soltos em qualquer ponto da tela. Arraste que não é de arquivo (texto para um campo) segue o comportamento do navegador.
  const ehArrasteDeArquivo = (event: DragEvent<HTMLDivElement>) => {
    const tipos = event.dataTransfer?.types
    return !tipos || tipos.length === 0 || Array.from(tipos).includes('Files')
  }
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!ehArrasteDeArquivo(event)) return
    event.preventDefault()
    setArrastando(true)
  }
  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
    setArrastando(false)
  }

  const onDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!ehArrasteDeArquivo(event)) return
      event.preventDefault()
      setArrastando(false)
      // Uma PASTA solta é percorrida (recursivamente, só documentos); arquivos soltos seguem como antes
      const dados = event.dataTransfer
      if (!temPastaNoArraste(dados)) {
        if (dados.files.length > 0) enfileirarArquivos(dados.files)
        return
      }
      const entradas = entradasDe(dados) // capturadas durante o evento (depois dele o navegador as invalida)
      void arquivosDoArraste(dados, entradas).then((arquivos) => { if (arquivos.length > 0) enfileirarArquivos(arquivos) })
    },
    []
  )
  const onPastaChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const arquivos = event.target.files ? filtrarSelecaoDePasta(event.target.files) : []
      if (arquivos.length > 0) enfileirarArquivos(arquivos)
      event.target.value = ''
    },
    []
  )

  const onInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      if (event.target.files && event.target.files.length > 0) enfileirarArquivos(event.target.files)
      event.target.value = ''
    },
    []
  )

  const resumo = resumirImportacao(documentos)
  // Em lotes grandes (> LIMITE_LISTA_COMPACTA arquivos) o que terminou SEM nada a decidir vira uma linha; o cartão completo abre sob demanda.
  // Tudo que pede atenção (recusa, parcial, mês a informar, OCR, em andamento) continua com o cartão inteiro.
  const [expandidos, setExpandidos] = useState<ReadonlySet<string>>(new Set())
  const alternarExpansao = (chave: string) => setExpandidos((atual) => { const novo = new Set(atual); if (novo.has(chave)) novo.delete(chave); else novo.add(chave); return novo })
  const listaCompacta = documentos.length > LIMITE_LISTA_COMPACTA
  const documentosFinalizados = documentos.filter((doc) => doc.estado === 'concluido' || doc.estado === 'nao_processado').length
  const documentoEmAndamento = documentos.findIndex((doc) => doc.estado === 'identificando')
  const aguardandoDecisaoOcr = documentos.filter((doc) => doc.estado === 'aguardando_ocr').length
  const recusados = useRecusadosPersistidos(`${documentosFinalizados}|${loteEmAndamento}`)
  const quantidadeRecusados = recusados.dados?.estado === 'ok' ? recusados.dados.documentos.length : 0
  const aba: AbaDocumentos = abaEscolhida ?? (documentos.length > 0 || !historico || historico.length === 0 ? 'importacao' : 'organizados')
  const situacoes = situacoesDasAbas({ documentos, loteEmAndamento, historico, erroHistorico, recusados: recusados.dados, vigentes })
  const organizadosFiltrados = historico ? filtrarOrganizados(historico, filtros) : []

  return (
    <div className="adicionar-documentos docs" data-navegacao-rapida-bloqueada={documentos.some((doc) => doc.estado === 'identificando' || doc.estado === 'aguardando')} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <section className="docs-secao" aria-label="Adicionar documentos" data-testid="docs-adicionar">
      <div className={`adicionar-documentos__dropzone${!loteEmAndamento && quantidadeRecusados > 0 ? ' docs-faixa--atencao' : ''}`} data-testid="dropzone" data-arrastando={arrastando}>
        <div className="docs-faixa__texto">
          <p className="adicionar-documentos__dropzone-titulo">
            {loteEmAndamento ? 'Organizando seus documentos' : quantidadeRecusados > 0 ? `${plural(quantidadeRecusados, 'arquivo ainda não entrou', 'arquivos ainda não entraram')}` : 'Solte seus documentos aqui'}
          </p>
          <p className="adicionar-documentos__dropzone-subtitulo">Arraste arquivos ou uma pasta inteira para qualquer ponto desta tela, ou selecione do seu computador.</p>
          <p className="adicionar-documentos__orientacao">O Aureon organiza o que puder sozinho e só avisa quando realmente precisar de você.</p>
        </div>
        <div className="docs-faixa__acoes">
          <button type="button" className="botao-primario" onClick={() => inputRef.current?.click()}>
            Selecionar documentos
          </button>
          <button type="button" className="botao-secundario" data-testid="selecionar-pasta" onClick={() => inputPastaRef.current?.click()}>
            Selecionar pasta
          </button>
        </div>
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          aria-label="Selecionar documentos"
          data-testid="input-arquivo"
          onChange={onInputChange}
        />
        <input
          ref={inputPastaRef}
          type="file"
          multiple
          hidden
          aria-label="Selecionar pasta"
          data-testid="input-pasta"
          // atributos não padronizados do Chromium para escolher uma pasta (o diálogo do sistema; nada sai do computador)
          {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
          onChange={onPastaChange}
        />
      </div>
      </section>

      {typeof window.aureon?.ocrAssistido?.interrompidos === 'function' && <OcrInterrompidos compacto />}

      {erroHistorico && (
        <p role="alert" className="pc-aviso" data-testid="documentos-organizados-erro">
          {historico === null ? 'Não foi possível carregar os documentos organizados. Isso não significa que nenhum documento foi importado.' : 'Não foi possível atualizar os documentos organizados; a lista abaixo é a última leitura.'}{' '}
          <button type="button" className="botao-link" onClick={() => void carregarHistorico()}>Tentar novamente</button>
        </p>
      )}

      <AbasDocumentos aba={aba} situacoes={situacoes} onAbrir={setAba} />

      {/* Os cinco painéis ficam montados (como a tela única de antes): nada digitado, aberto ou em confirmação se perde ao trocar de aba. */}
      <div role="tabpanel" id="docs-painel-importacao" aria-labelledby="docs-aba-importacao" className="docs-painel" data-testid="docs-painel-importacao" hidden={aba !== 'importacao'}>
      {documentos.length === 0 && (
        <div className="docs-vazio" data-testid="docs-importacao-vazio">
          <h3>Nenhuma importação nesta sessão</h3>
          <p>{historico && historico.length > 0 ? 'O que já foi importado continua em “Organizados”.' : 'Quando você enviar arquivos, o resultado de cada um aparece aqui.'}</p>
        </div>
      )}

      {documentos.length > 0 && (
        <section className="docs-secao" aria-label="Resultado da importação atual" data-testid="docs-resultado">
          <div className="pc-tile docs-lote">
          <h2>Resultado da importação atual</h2>
          <p className="adicionar-documentos__resumo" data-testid="progresso-importacao" role="status" aria-live="polite">
            {loteEmAndamento
              ? `Organizando ${documentoEmAndamento >= 0 ? documentoEmAndamento + 1 : documentosFinalizados + 1} de ${documentos.length} · ${documentosFinalizados} concluído${documentosFinalizados === 1 ? '' : 's'}`
              : aguardandoDecisaoOcr > 0
                ? `Importação pausada · ${aguardandoDecisaoOcr} ${aguardandoDecisaoOcr === 1 ? 'documento aguarda' : 'documentos aguardam'} sua decisão`
                : `Importação concluída · ${documentosFinalizados} de ${documentos.length} arquivos com desfecho`}
          </p>
          <ProgressoLote documentos={documentos} />
          <ResumoDaImportacao resumo={resumo} />
          {!loteEmAndamento && (
            <p className="adicionar-documentos__resumo docs-lote__limpar">
              <button type="button" className="botao-link" data-testid="limpar-resultados" onClick={limparResultadosFinalizados}>
                Limpar resultados
              </button>
            </p>
          )}
          </div>
          <ul className="adicionar-documentos__fila" data-testid="fila-documentos" data-lista-grande={listaCompacta}>
          {documentos.map((doc) => {
            // Detalhes secundários recolhidos só quando não há nada a decidir; em lotes grandes vale a lista compacta de sempre.
            const recolhimento = listaCompacta ? null : recolhimentoDe(doc, MENSAGEM_CREDENCIAL_AUSENTE)
            const aberto = expandidos.has(doc.chave)
            const chip = chipDoDocumento(doc)
            return (
            <li key={doc.chave} data-testid="documento-item" data-situacao={chip.situacao} {...(recolhimento && !aberto ? { 'data-recolhido': recolhimento } : {})}>
              <div className="documento-item__topo" data-chip={chip.rotulo}>
                <span className={`documento-item__icone documento-item__icone--${doc.estado === 'identificando' ? 'processando' : doc.estado === 'concluido' || doc.resolvidoDepois ? 'ok' : doc.estado === 'nao_processado' ? 'erro' : 'aguardando'}`} aria-hidden="true">
                  {doc.estado === 'identificando' ? <IconeSpinner /> : doc.estado === 'concluido' || doc.resolvidoDepois ? <IconeCheck /> : doc.estado === 'nao_processado' ? <IconeErro /> : <IconeDocumento />}
                </span>
                <span className="documento-nome">{doc.nomeArquivo}</span>
                {recolhimento && (
                  <button type="button" className="botao-secundario documento-item__alternar" data-testid="documento-detalhes" aria-expanded={aberto} onClick={() => alternarExpansao(doc.chave)}>
                    {aberto ? 'Recolher' : recolhimento === 'recusa' ? 'Entender' : 'Ver detalhes'}
                  </button>
                )}
              </div>

              <ProgressoDocumento doc={doc} lista={documentos} />

              {listaCompacta && podeRecolher(doc) && !expandidos.has(doc.chave) ? (
                <LinhaCompacta doc={doc} aoExpandir={() => alternarExpansao(doc.chave)} />
              ) : (
              <>
              {listaCompacta && podeRecolher(doc) && (
                <span className="documento-estado__acoes">
                  <button type="button" className="botao-link" data-testid="documento-recolher" onClick={() => alternarExpansao(doc.chave)}>Recolher detalhes</button>
                </span>
              )}

              {doc.estado === 'concluido' && doc.resultado?.reconhecido && doc.resultado.modelo === 'capacidade-unica' && (
                <div className="documento-estado documento-estado--ok" data-testid="documento-estado">
                  {doc.resultado.movimentacoesPromovidas !== undefined && doc.resultado.movimentacoesPromovidas + (doc.resultado.movimentacoesJaNosTotais ?? 0) + (doc.resultado.movimentacoesAguardandoDecisao ?? 0) < doc.resultado.movimentacoesPreparadas ? (
                    <>
                      <span className="documento-estado__titulo">Documento recebido — processamento pendente</span>
                      <span data-testid="documento-promocao-parcial">
                        {`${doc.resultado.formato} — ${plural(doc.resultado.movimentacoesPreparadas, 'movimentação extraída', 'movimentações extraídas')}, ${plural(doc.resultado.movimentacoesPromovidas, 'já incluída', 'já incluídas')} nos totais`}
                      </span>
                      <span className="documento-estado__nota" data-testid="documento-processamento-pendente">
                        {`${plural(doc.resultado.movimentacoesPreparadas - doc.resultado.movimentacoesPromovidas - (doc.resultado.movimentacoesJaNosTotais ?? 0) - (doc.resultado.movimentacoesAguardandoDecisao ?? 0), 'movimentação extraída aguarda processamento e ainda não entra', 'movimentações extraídas aguardam processamento e ainda não entram')} nos totais. Não é uma decisão sua.`}
                      </span>
                      <OrientacaoDocumento orientacao={ORIENTACAO_PROCESSAMENTO_PENDENTE} />
                    </>
                  ) : (doc.resultado.movimentacoesAguardandoDecisao ?? 0) > 0 ? (
                    <>
                      <span className="documento-estado__titulo">Documento recebido — aguarda sua decisão</span>
                      <span data-testid="documento-aguarda-decisao">{`${doc.resultado.formato} — ${destinoDasLinhas(doc.resultado)}`}</span>
                    </>
                  ) : (doc.resultado.movimentacoesJaNosTotais ?? 0) > 0 && doc.resultado.movimentacoesPromovidas !== undefined ? (
                    <>
                      <span className="documento-estado__titulo">Documento organizado</span>
                      <span data-testid="documento-ja-nos-totais">{`${doc.resultado.formato} — ${destinoDasLinhas(doc.resultado)}`}</span>
                    </>
                  ) : (
                    <>
                      <span className="documento-estado__titulo">Documento organizado</span>
                      <span>{`${doc.resultado.formato} — ${doc.resultado.movimentacoesPreparadas} movimentações organizadas`}</span>
                    </>
                  )}
                  {doc.resultado.reaproveitado && (
                    <span className="documento-estado__nota" data-testid="documento-reaproveitado">
                      {COPY_REAPROVEITADO}
                    </span>
                  )}
                  {doc.resultado.movimentacoesComFinalidade !== undefined && (
                    <span className="documento-estado__nota" data-testid="documento-finalidade">
                      {doc.resultado.movimentacoesComFinalidade} com finalidade identificada • {doc.resultado.movimentacoesSemFinalidade}{' '}
                      organizadas sem finalidade específica
                    </span>
                  )}
                  <span className="documento-estado__acoes">
                    <button type="button" className="botao-secundario" onClick={() => onNavigate('home')}>
                      Ver visão geral
                    </button>
                    <button type="button" className="botao-secundario" onClick={() => onNavigate('movimentacoes')}>
                      Ver movimentações
                    </button>
                  </span>
                </div>
              )}

              {doc.estado === 'concluido' && doc.resultado?.reconhecido && doc.resultado.modelo === 'multi-capacidade' && (
                <div className="documento-estado documento-estado--ok" data-testid="documento-estado">
                  <span className="documento-estado__titulo">{doc.resultado.integridade && doc.resultado.integridade.nivel !== 'integral' ? `Documento recebido — ${doc.resultado.formato}` : `Documento organizado — ${doc.resultado.formato}`}</span>
                  {doc.resultado.capacidades.length > 0 && doc.resultado.capacidades.every((cap) => cap.reaproveitado) && (
                    <span className="documento-estado__nota" data-testid="documento-reaproveitado">
                      {COPY_REAPROVEITADO}
                    </span>
                  )}
                  <ul className="documento-capacidades" data-testid="capacidades-documento">
                    {doc.resultado.capacidades.map((cap) => {
                      const todasReaproveitadas = doc.resultado?.reconhecido && doc.resultado.modelo === 'multi-capacidade' && doc.resultado.capacidades.every((c) => c.reaproveitado)
                      return (
                        <li key={cap.capacidade} data-testid={`capacidade-${cap.capacidade}`}>
                          {textoCapacidade(cap)}
                          {cap.reaproveitado && (
                            <span className="documento-estado__nota" data-testid={`capacidade-${cap.capacidade}-reaproveitado`}>
                              {' '}
                              — {todasReaproveitadas ? 'já na base' : COPY_REAPROVEITADO}
                            </span>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                  <MesDoDocumento doc={doc} vigentes={vigentes} contexto="Este documento não informa o mês internamente." aoDeclarar={aoDeclararMes} loteEmAndamento={loteEmAndamento} />
                  <span className="documento-estado__acoes">
                    <button type="button" className="botao-secundario" onClick={() => onNavigate('home')}>
                      Ver visão geral
                    </button>
                    <button type="button" className="botao-secundario" onClick={() => onNavigate('patrimonio')}>
                      Ver patrimônio
                    </button>
                  </span>
                </div>
              )}

              {doc.estado === 'concluido' && doc.resultado?.reconhecido && doc.resultado.modelo === 'fatura-itau' && (
                <div className="documento-estado documento-estado--ok" data-testid="documento-estado">
                  <span className="documento-estado__titulo">
                    {`Documento organizado — ${doc.resultado.formato}`}
                    {doc.resultado.reaproveitado && (
                      <span className="documento-estado__nota" data-testid="documento-reaproveitado">
                        {' '}
                        — {COPY_REAPROVEITADO}
                      </span>
                    )}
                  </span>
                  <ul className="documento-capacidades" data-testid="detalhe-fatura-itau">
                    <li>{`Lançamentos de fatura: ${doc.resultado.lancamentosCorrentesPreparados}`}</li>
                    <li>{`Parcelas futuras identificadas: ${doc.resultado.parcelasFuturasIdentificadas}`}</li>
                    <li>{`Portadores identificados: ${doc.resultado.portadoresIdentificados}`}</li>
                  </ul>
                  {doc.resultado.movimentacoesComFinalidade !== undefined && (
                    <span className="documento-estado__nota" data-testid="documento-finalidade">
                      {doc.resultado.movimentacoesComFinalidade} com finalidade identificada • {doc.resultado.movimentacoesSemFinalidade}{' '}
                      organizadas sem finalidade específica
                    </span>
                  )}
                  <span className="documento-estado__acoes">
                    <button type="button" className="botao-secundario" onClick={() => onNavigate('home')}>
                      Ver visão geral
                    </button>
                    <button type="button" className="botao-secundario" onClick={() => onNavigate('movimentacoes')}>
                      Ver movimentações
                    </button>
                  </span>
                </div>
              )}

              {doc.estado === 'concluido' && doc.resultado?.reconhecido && doc.resultado.modelo === 'ocr-assistido' && (
                <div className="documento-estado documento-estado--ok" data-testid="documento-estado">
                  <span className="documento-estado__titulo">Fatura Itaú rasterizada — revisão assistida obrigatória</span>
                  <RevisaoOcrAssistido resultado={doc.resultado} />
                </div>
              )}

              {doc.estado === 'concluido' && doc.resultado?.reconhecido && doc.resultado.modelo === 'fatura-santander' && (
                <div className={`documento-estado ${doc.resultado.reconciliacao === 'exata' && !doc.resultado.retidaPorPossivelReapresentacao ? 'documento-estado--ok' : 'documento-estado--atencao'}`} data-testid="documento-estado">
                  <span className="documento-estado__titulo">{doc.resultado.reconciliacao === 'exata' && !doc.resultado.retidaPorPossivelReapresentacao ? `Documento organizado — ${doc.resultado.formato}` : `Documento guardado, mas fora dos totais — ${doc.resultado.formato}`}</span>
                  <ul className="documento-capacidades" data-testid="detalhe-fatura-santander">
                    <li>{`Compras: ${doc.resultado.comprasPreparadas}`}</li>
                    <li>{`Saques: ${doc.resultado.saquesPreparados}`}</li>
                    <li>{`Pagamentos preservados fora das despesas: ${doc.resultado.pagamentosIdentificados}`}</li>
                    {doc.resultado.creditosNaoClassificados > 0 && <li>{`Créditos e estornos: ${doc.resultado.creditosNaoClassificados}`}</li>}
                    {doc.resultado.encargosPreparados > 0 && <li>{`Encargos: ${doc.resultado.encargosPreparados}`}</li>}
                    {doc.resultado.tarifasPreparadas > 0 && <li>{`Tarifas: ${doc.resultado.tarifasPreparadas}`}</li>}
                    <li>{`Parcelas identificadas: ${doc.resultado.parcelasIdentificadas}`}</li>
                  </ul>
                  {doc.resultado.retidaPorPossivelReapresentacao && (
                    <OrientacaoDocumento orientacao={orientacaoForaDosTotais('possivel-reapresentacao')} />
                  )}
                  {doc.resultado.reconciliacao !== 'exata' && (
                    <span className="documento-estado__nota" data-testid="fatura-santander-cobertura-parcial">
                      Os lançamentos foram preservados como evidência, mas não conferem integralmente com o resumo da fatura. Nenhum deles entrou nos totais.
                    </span>
                  )}
                  {doc.resultado.reconciliacao !== 'exata' && (
                    <OrientacaoDocumento orientacao={orientacaoForaDosTotais(doc.resultado.reconciliacao === 'divergente' ? 'nao-confere-com-resumo' : 'resumo-nao-lido', doc.resultado.revisaoDisponivel === true)} />
                  )}
                  <MesDoDocumento doc={doc} vigentes={vigentes} contexto="Não foi possível comprovar o mês desta fatura Santander pelo vencimento. Escolha o mês para incluir as compras nos totais." aoDeclarar={aoDeclararMes} loteEmAndamento={loteEmAndamento} />
                  {doc.resultado.reaproveitado && <span className="documento-estado__nota" data-testid="documento-reaproveitado">{COPY_REAPROVEITADO}</span>}
                </div>
              )}

              {doc.estado === 'concluido' && doc.resultado?.reconhecido && doc.resultado.modelo === 'referencia-despesas' && (
                <div className="documento-estado documento-estado--ok" data-testid="documento-estado">
                  <span className="documento-estado__titulo">{`Referências atualizadas — ${doc.resultado.formato}`}</span>
                  <ul className="documento-capacidades" data-testid="detalhe-referencia-despesas">
                    <li>{`Plano de Contas: ${doc.resultado.planoDeContasLidos} pares lidos`}</li>
                    <li>{`TabRegras: ${doc.resultado.tabRegrasLidas} regras lidas`}</li>
                    <li>{`Histórico classificado: ${doc.resultado.historicoClassificadoLido} referências lidas`}</li>
                    <li>{`Regras disponíveis: ${doc.resultado.regrasAtivas}`}</li>
                    <li>{`Regras que precisam de revisão: ${doc.resultado.regrasNecessitamRevisao}`}</li>
                    <li data-testid="referencia-despesas-contagem">{`Desta importação: ${doc.resultado.regrasNovas} nova${doc.resultado.regrasNovas === 1 ? '' : 's'}, ${doc.resultado.regrasAtualizadas} atualizada${doc.resultado.regrasAtualizadas === 1 ? '' : 's'}, ${doc.resultado.regrasJaExistentes} já existia${doc.resultado.regrasJaExistentes === 1 ? '' : 'm'} (nada duplicado)`}</li>
                    {doc.resultado.complementoLocalAplicado && <li data-testid="referencia-despesas-complemento">Regras complementares locais aplicadas junto com a planilha.</li>}
                  </ul>
                  <span className="documento-estado__nota" data-testid="referencia-despesas-guarda-financeira">
                    Esta planilha atualizou somente referências de classificação. Nenhuma movimentação, saldo, receita ou despesa foi criada.
                  </span>
                  {doc.resultado.reaproveitado && (
                    <span className="documento-estado__nota" data-testid="documento-reaproveitado">
                      Estas referências já estavam na base. Nenhuma foi duplicada.
                    </span>
                  )}
                  <span className="documento-estado__nota" data-testid="referencia-despesas-reavaliar-nota">
                    As novas regras valem para os próximos documentos. Para aplicá-las ao que você já importou, use a reavaliação abaixo.
                  </span>
                  <ReavaliarClassificacoes titulo="Aplicar às movimentações já importadas" />
                </div>
              )}

              {doc.estado === 'concluido' && doc.resultado?.reconhecido && doc.resultado.modelo === 'referencia-investimentos' && (
                <div className="documento-estado documento-estado--ok" data-testid="documento-estado">
                  <span className="documento-estado__titulo">{`Referências atualizadas — ${doc.resultado.formato}`}</span>
                  <ul className="documento-capacidades" data-testid="detalhe-referencia-investimentos">
                    <li>{`Taxonomia: ${doc.resultado.taxonomiaLida} pares Tipo/Subtipo lidos`}</li>
                    <li>{`Mapeamentos Código Ativo/nome lidos: ${doc.resultado.mapeamentosLidos}`}</li>
                    <li>{`Mapeamentos disponíveis: ${doc.resultado.mapeamentosAtivos}`}</li>
                    <li>{`Mapeamentos que precisam de revisão: ${doc.resultado.mapeamentosNecessitamRevisao}`}</li>
                  </ul>
                  <span className="documento-estado__nota" data-testid="referencia-investimentos-guarda-financeira">
                    Esta planilha atualizou somente referências de classificação de ativos. Nenhuma posição, valor, receita, provento ou resultado foi criado.
                  </span>
                  <span className="documento-estado__nota" data-testid="referencia-investimentos-titularidade">
                    As carteiras observadas no arquivo não alteraram a titularidade dos investimentos.
                  </span>
                  {doc.resultado.reaproveitado && (
                    <span className="documento-estado__nota" data-testid="documento-reaproveitado">
                      Estas referências já estavam na base. Nenhuma foi duplicada.
                    </span>
                  )}
                </div>
              )}

              {doc.estado === 'concluido' && doc.resultado?.integridade && <IntegridadeDocumento integridade={doc.resultado.integridade} />}
              {doc.estado === 'concluido' && doc.resultado?.reconhecido && doc.resultado.modelo === 'capacidade-unica' && (doc.resultado.diasComSaldoDivergente ?? 0) > 0 && (
                <AdicionarManualNaDivergencia documentoOrigemId={doc.resultado.documentoFisicoId ?? null} instituicaoPadrao={doc.resultado.formato.toLowerCase().includes('santander') ? 'Santander' : ''} />
              )}

              {/* A decisão é tomada no aviso central, quando a fila para; aqui fica só o estado da linha (a tela não oferece mais iniciar OCR). */}
              {doc.estado === 'aguardando_ocr' && (
                <div className="documento-estado documento-estado--atencao" role="status" data-testid="aviso-ocr-antes">
                  <span className="documento-estado__titulo">Este PDF é uma imagem (escaneado)</span>
                  <span className="documento-estado__nota" data-testid="aviso-ocr-texto">
                    Aguardando sua decisão. Recomendamos a versão digital original, baixada no site ou aplicativo do banco.
                  </span>
                  <span className="documento-estado__nota" data-testid="aviso-ocr-garantia">
                    Nada deste arquivo foi importado.
                  </span>
                </div>
              )}

              {doc.estado === 'nao_processado' && !doc.resultado?.reconhecido && doc.resultado?.planilhaReferenciaHistorica === true && (
                <div className="documento-estado documento-estado--atencao" role="status" data-testid="aviso-planilha-historica">
                  <span className="documento-estado__titulo">Esta planilha já foi utilizada para preparar o Aureon.</span>
                  <span className="documento-estado__nota" data-testid="aviso-planilha-historica-texto">
                    As informações necessárias já fazem parte do aplicativo. Você não precisa importar este arquivo.
                  </span>
                  <span className="documento-estado__acoes">
                    <button type="button" className="botao-primario" data-testid="aviso-planilha-historica-entendi" onClick={() => dispensarResultado(doc.chave)}>
                      Entendi
                    </button>
                  </span>
                </div>
              )}

              {doc.estado === 'concluido' && doc.resultado?.senhaLembrada && (
                <span className="documento-estado__nota" data-testid="documento-senha-lembrada">
                  A senha ficou guardada neste computador, com a proteção do Windows. Você pode removê-la em Configurações.
                </span>
              )}
              {doc.estado === 'concluido' && doc.resultado?.senhaNaoGuardada && (
                <span className="documento-estado__nota" data-testid="documento-senha-nao-guardada" data-motivo={doc.resultado.senhaNaoGuardada}>
                  {MENSAGEM_SENHA_NAO_GUARDADA[doc.resultado.senhaNaoGuardada]}
                </span>
              )}

              {doc.estado === 'nao_processado' && doc.resolvidoDepois && (
                <span className="documento-estado documento-estado--ok" data-testid="documento-resolvido-depois">
                  Recusado nesta tentativa, mas o mesmo arquivo foi importado depois nesta sessão. Nada foi duplicado.
                </span>
              )}

              {doc.estado === 'nao_processado' && !doc.resolvidoDepois && !(!doc.resultado?.reconhecido && doc.resultado?.planilhaReferenciaHistorica === true) && (
                <>
                  {!doc.resultado?.reconhecido && doc.resultado?.motivoRecusa && (
                    <span className="documento-estado__nota" data-testid="documento-motivo-recusa" data-motivo={doc.resultado.motivoRecusa}>
                      <b>{ROTULO_MOTIVO_RECUSA[doc.resultado.motivoRecusa]}</b> · o aviso fica em Pendências até este arquivo ser importado
                    </span>
                  )}
                  <span className="documento-estado documento-estado--erro" data-testid="documento-estado">
                    {!doc.resultado?.reconhecido ? (doc.resultado?.mensagem ?? MENSAGEM_NAO_SUPORTADO) : MENSAGEM_ERRO_GENERICO}
                  </span>
                  {/* Recusa por senha tem UMA orientação (o painel do card); a orientação genérica por mensagem vale para as demais recusas. */}
                  {!doc.resultado?.reconhecido && doc.resultado?.motivoRecusa !== 'senha' && orientacaoDaMensagem(doc.resultado?.mensagem) && <OrientacaoDocumento orientacao={orientacaoDaMensagem(doc.resultado?.mensagem)!} />}
                  {!doc.resultado?.reconhecido && doc.resultado?.motivoRecusa === 'senha' && <PedirSenhaNoCard doc={doc} onAbrirConfiguracoes={() => onNavigate('configuracoes')} />}
                  {!doc.resultado?.reconhecido && doc.resultado?.motivoRecusa !== 'senha' && doc.resultado?.mensagem === MENSAGEM_CREDENCIAL_AUSENTE && (
                    <span className="documento-estado__acoes">
                      <button type="button" className="botao-secundario" data-testid="documento-cadastrar-senha" onClick={() => onNavigate('configuracoes')}>
                        Cadastrar senha em Configurações
                      </button>
                    </span>
                  )}
                </>
              )}
              </>
              )}
            </li>
            )
          })}
          </ul>
        </section>
      )}
      </div>

      <div role="tabpanel" id="docs-painel-organizados" aria-labelledby="docs-aba-organizados" className="docs-painel" data-testid="docs-painel-organizados" hidden={aba !== 'organizados'}>
      {historico === null && !erroHistorico && <p className="docs-vazio">Lendo os documentos organizados…</p>}
      {historico !== null && historico.length === 0 && !erroHistorico && (
        <div className="docs-vazio" data-testid="docs-organizados-vazio">
          <h3>Nenhum documento organizado ainda</h3>
          <p>Cada arquivo importado passa a aparecer aqui, com tipo, mês e o que foi lido.</p>
        </div>
      )}
      {historico !== null && historico.length > 0 && (
        <section className="documentos-organizados docs-secao" data-testid="documentos-organizados">
          <div className="documentos-organizados__cabecalho">
            <h2>Documentos organizados</h2>
            <span className="documentos-organizados__contagem">{historico.length}</span>
          </div>
          <FiltrosOrganizados filtros={filtros} onMudar={(p) => setFiltros((f) => ({ ...f, ...p }))} historico={historico} visiveis={organizadosFiltrados.length} />
          {organizadosFiltrados.length === 0 && <p className="docs-vazio" data-testid="docs-organizados-sem-resultado">Nenhum documento com estes filtros.</p>}
          {/* Exploração compacta (V3): esta lista só cresce com o uso — nunca dezenas de cards em
              sequência por padrão, mas nenhum documento fica inacessível (scroll interno/"Ver todos"). */}
          <ul
            className={`documentos-organizados__lista ${mostrarTodosOrganizados ? 'documentos-organizados__lista--rolavel' : ''}`}
          >
            {(mostrarTodosOrganizados ? organizadosFiltrados : organizadosFiltrados.slice(0, 10)).map((doc) => (
              <li key={doc.documentoFisicoId} className={`documento-organizado-card${doc.foraDosTotais || doc.movimentacoesAguardandoDecisao ? ' documento-organizado-card--atencao' : ''}`} data-testid={`documento-organizado-${doc.documentoFisicoId}`}>
                <div className="documento-organizado-card__topo">
                  <span className="documento-organizado-card__nome">{doc.nomeArquivoOriginal ?? 'Documento sem nome identificado'}</span>
                  {doc.foraDosTotais ? (
                    <span className="badge badge--atencao" data-testid={`documento-organizado-${doc.documentoFisicoId}-fora-dos-totais`}>Guardado — fora dos totais</span>
                  ) : doc.movimentacoesAguardandoDecisao ? (
                    <span className="badge badge--atencao" data-testid={`documento-organizado-${doc.documentoFisicoId}-aguarda`}>Aguarda sua decisão</span>
                  ) : (
                    <span className="badge badge--automatico">✓ Organizado</span>
                  )}
                </div>
                <div className="documento-organizado-card__meta">
                  <span>{humanizarFormatoDocumento(doc.formato)}</span>
                  <span aria-hidden="true"> • </span>
                  <span data-testid={`documento-organizado-${doc.documentoFisicoId}-periodo`}>{periodoDoOrganizado(doc, vigentes)}</span>
                </div>
                <div className="documento-organizado-card__contagens">
                  {doc.quantidadeMovimentacoes > 0 && <span>{doc.quantidadeMovimentacoes} {doc.quantidadeMovimentacoes === 1 ? 'movimentação' : 'movimentações'}</span>}
                  {doc.quantidadePosicoes > 0 && <span>{doc.quantidadePosicoes} {doc.quantidadePosicoes === 1 ? 'posição' : 'posições'}</span>}
                  {doc.quantidadeReceitas > 0 && <span>{doc.quantidadeReceitas} {doc.quantidadeReceitas === 1 ? 'receita' : 'receitas'}</span>}
                </div>
                {doc.foraDosTotais && <OrientacaoDocumento orientacao={orientacaoForaDosTotais(doc.foraDosTotais.motivo, doc.foraDosTotais.revisaoDisponivel === true)} />}
                {doc.movimentacoesAguardandoDecisao ? (
                  <p className="documento-estado__nota" data-testid={`documento-organizado-${doc.documentoFisicoId}-aguardando`}>
                    {`${plural(doc.movimentacoesAguardandoDecisao, 'movimentação aguarda', 'movimentações aguardam')} sua decisão em Pendências e ainda não ${doc.movimentacoesAguardandoDecisao === 1 ? 'entra' : 'entram'} nos totais.`}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
          {!mostrarTodosOrganizados && organizadosFiltrados.length > 10 && (
            <button
              type="button"
              className="botao-link documentos-organizados__ver-todos"
              onClick={() => setMostrarTodosOrganizados(true)}
              data-testid="documentos-organizados-ver-todos"
            >
              Ver todos os {organizadosFiltrados.length} documentos organizados →
            </button>
          )}
        </section>
      )}
      </div>

      {/* Faturas importadas: gestão de documento mora em Documentos, em tabela. Revisar, excluir e desfazer seguem os mesmos fluxos. */}
      <div role="tabpanel" id="docs-painel-faturas" aria-labelledby="docs-aba-faturas" className="docs-painel" data-testid="docs-painel-faturas" hidden={aba !== 'faturas'}>
        <div className="docs-secao docs-bloco docs-bloco--faturas" data-testid="documentos-faturas">
          {typeof window.aureon?.exclusaoDocumento?.listar === 'function' && <FaturasDespesas recarregarEm={historico} onAlterou={() => void carregarHistorico()} />}
        </div>
      </div>

      {/* As recusas PERSISTIDAS aparecem aqui também. Mesmos registros e ações de Pendências. */}
      <div role="tabpanel" id="docs-painel-recusados" aria-labelledby="docs-aba-recusados" className="docs-painel" data-testid="docs-painel-recusados" hidden={aba !== 'recusados'}>
        <RecusadosEmDocumentos
          importados={historico === null || erroHistorico ? null : historico.length}
          dados={recusados.dados}
          onAtualizar={recusados.atualizar}
          onEscolherArquivo={() => inputRef.current?.click()}
          onNavigate={onNavigate}
        />
      </div>

      {/* O mês e o titular que você declarou para os documentos de investimento. Mesmos componentes e fluxos. */}
      <div role="tabpanel" id="docs-painel-mes" aria-labelledby="docs-aba-mes" className="docs-painel" data-testid="docs-painel-mes" hidden={aba !== 'mes'}>
        <div className="docs-mes" data-testid="documentos-mes-titular">
          {typeof window.aureon?.patrimonio?.competenciasDeclaradas === 'function' && (
            <>
              <CompetenciasDeclaradas recarga={(historico?.length ?? 0) + (vigentes.porDocumento?.size ?? 0)} onAlterado={() => { void carregarHistorico(); void carregarVigentes(); onCompetenciaDeclarada?.() }} />
              <VinculoTitularidade recarga={historico?.length ?? 0} onAlterado={() => void carregarHistorico()} />
            </>
          )}
        </div>
      </div>
    </div>
  )
}
