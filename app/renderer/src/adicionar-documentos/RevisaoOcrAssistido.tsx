import { useEffect, useMemo, useState } from 'react'
import { ExcluirFatura } from '../despesas/ExcluirFatura'
import { useValoresOcultos } from '../privacidade'
import type {
  CamposHumanosOcrIpc,
  EventoProgressoOcrIpc,
  LinhaOcrAssistidoIpc,
  ProcessarArquivoResultadoOcrAssistido,
  ResumoOcrAssistidoIpc
} from '../../../application/ipc-contract'

import { moedaParaNumero, ROTULO_CAMPO_LINHA_OCR, validarLinhaOcr, type CampoLinhaOcr } from './validacao-linha-ocr'

function numeroParaMoeda(valor: number | null): string {
  return valor === null ? '' : valor.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function rotuloEstado(estado: string): string {
  const rotulos: Record<string, string> = {
    'aguardando-revisao': 'Aguardando revisão',
    'parcialmente-revisado': 'Parcialmente revisado',
    revisado: 'Revisado',
    'promovido-parcialmente': 'Promovido parcialmente',
    'completo-reconciliado': 'Completo e conferido',
    'completo-divergente': 'Revisão completa, com divergência'
  }
  return rotulos[estado] ?? estado
}

/**
 * Privacidade: com "Ocultar valores" ativo NENHUM valor monetário existe no DOM — nem em texto, `value`, placeholder, title
 * aria-* ou na imagem. O recorte da linha mostra o valor impresso, então não é renderizado (só um aviso); o campo Valor deixa de ser um
 * input (nunca um input "mascarado" guardando o valor real) e a confirmação exige "Mostrar valores", para o usuário nunca confirmar às cegas.
 * O estado do formulário (inclusive o valor) vive em memória do componente, que continua montado: ocultar ↔ mostrar não altera nenhum dado.
 */
function LinhaRevisao({ linha, onAtualizar }: { linha: LinhaOcrAssistidoIpc; onAtualizar: () => Promise<void> }) {
  const base = linha.decisao?.camposHumanos ?? {
    data: linha.sugestao.data ?? '',
    descricao: linha.sugestao.descricao ?? '',
    parcela: linha.sugestao.parcela,
    valorReais: linha.sugestao.valorReais,
    sinal: linha.sugestao.sinal ?? 'positivo'
  }
  const [data, setData] = useState(base.data)
  const [descricao, setDescricao] = useState(base.descricao)
  const [valor, setValor] = useState(numeroParaMoeda(base.valorReais))
  const [sinal, setSinal] = useState<'positivo' | 'negativo'>(base.sinal)
  const [parcelaAtual, setParcelaAtual] = useState(base.parcela?.parcelaAtual?.toString() ?? '')
  const [totalParcelas, setTotalParcelas] = useState(base.parcela?.totalParcelas?.toString() ?? '')
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [tentou, setTentou] = useState(false)
  const somenteEvidencia = linha.secao !== 'lancamentos-atuais'
  const { ocultarValores, alternar } = useValoresOcultos()
  // QA-OCR-02: erro POR CAMPO (o valor só é validado quando está visível; com valores ocultos a confirmação já exige "Mostrar valores").
  const erros = validarLinhaOcr({ data, descricao, valor: ocultarValores ? null : valor, parcelaAtual, totalParcelas })
  const sug = linha.sugestao
  const alterado = {
    data: data !== (sug.data ?? ''),
    descricao: descricao !== (sug.descricao ?? ''),
    valor: numeroParaMoeda(sug.valorReais) !== valor,
    parcela: parcelaAtual !== (sug.parcela?.parcelaAtual?.toString() ?? '') || totalParcelas !== (sug.parcela?.totalParcelas?.toString() ?? '')
  }

  async function decidir(tipo: 'confirmada' | 'rejeitada') {
    setErro(null)
    setSalvando(true)
    try {
      let campos: CamposHumanosOcrIpc | null = null
      if (tipo === 'confirmada') {
        setTentou(true)
        const campos_com_erro = (Object.keys(erros) as CampoLinhaOcr[]).map((c) => ROTULO_CAMPO_LINHA_OCR[c])
        const numero = moedaParaNumero(valor)
        if (campos_com_erro.length > 0 || numero === null) {
          setErro(`Corrija ${campos_com_erro.length === 1 ? 'o campo indicado' : 'os campos indicados'} antes de confirmar: ${campos_com_erro.join(', ')}.`)
          return
        }
        const parcela = parcelaAtual || totalParcelas
          ? { parcelaAtual: Number(parcelaAtual), totalParcelas: Number(totalParcelas), textoOriginal: `${parcelaAtual.padStart(2, '0')}/${totalParcelas.padStart(2, '0')}` }
          : null
        campos = { data, descricao: descricao.trim(), parcela, valorReais: Math.abs(numero) * (sinal === 'negativo' ? -1 : 1), sinal }
      }
      await window.aureon.ocrAssistido.decidir({
        linhaId: linha.id,
        tipo,
        campos,
        versaoEsperada: linha.decisao?.versao ?? 0,
        chaveSolicitacao: crypto.randomUUID()
      })
      await onAtualizar()
    } catch {
      setErro('Não foi possível registrar esta decisão. Atualize a revisão e tente novamente.')
    } finally {
      setSalvando(false)
    }
  }

  return (
    <article className={`ocr-linha ocr-linha--${linha.classificacao.toLowerCase()}`} data-testid={`ocr-linha-${linha.id}`}>
      <header className="ocr-linha__cabecalho">
        <span className={`ocr-badge ocr-badge--${linha.classificacao.toLowerCase()}`}>{linha.classificacao}</span>
        <b>Linha {linha.ordem + 1} · página {linha.pagina}</b>
        <span>{somenteEvidencia ? 'Evidência documental — não promovível' : linha.decisao ? `Decisão: ${linha.decisao.tipo}` : 'Pendente'}</span>
      </header>
      {ocultarValores ? (
        <p className="ocr-linha__recorte ocr-linha__recorte--oculto" data-testid={`ocr-recorte-oculto-${linha.id}`}>
          Recorte oculto: a imagem da linha mostra o valor. Use “Mostrar valores” para vê-la.
        </p>
      ) : (
        <img className="ocr-linha__recorte" src={linha.recorteDataUrl} alt={`Recorte da linha ${linha.ordem + 1} na página ${linha.pagina}`} />
      )}
      {somenteEvidencia ? (
        <p className="documento-estado__nota">{linha.secao === 'parcelas-futuras' ? 'Parcela de próxima fatura preservada apenas como evidência.' : 'Produtos e serviços preservados fora do que o Aureon organiza hoje.'}</p>
      ) : (
        <>
          <div className="ocr-linha__campos">
            <div className={`ocr-campo${alterado.data ? ' ocr-campo--alterado' : ''}`}>
              <label>
                Data
                <input value={data} onChange={(e) => setData(e.target.value)} disabled={linha.promovida} inputMode="numeric" placeholder="dd/mm" aria-invalid={tentou && erros.data ? true : undefined} aria-describedby={tentou && erros.data ? `ocr-erro-data-${linha.id}` : undefined} />
              </label>
              {tentou && erros.data && <small id={`ocr-erro-data-${linha.id}`} className="ocr-linha__erro-campo" data-testid={`ocr-erro-data-${linha.id}`}>{erros.data}</small>}
            </div>
            <div className={`ocr-linha__descricao ocr-campo${alterado.descricao ? ' ocr-campo--alterado' : ''}`}>
              <label>
                Descrição
                <input value={descricao} onChange={(e) => setDescricao(e.target.value)} disabled={linha.promovida} aria-invalid={tentou && erros.descricao ? true : undefined} />
              </label>
              {tentou && erros.descricao && <small className="ocr-linha__erro-campo" data-testid={`ocr-erro-descricao-${linha.id}`}>{erros.descricao}</small>}
            </div>
            {ocultarValores ? (
              <div className="ocr-linha__valor-oculto" data-testid={`ocr-valor-oculto-${linha.id}`}>
                <span>Valor</span>
                <span>Oculto</span>
              </div>
            ) : (
              <div className={`ocr-campo${alterado.valor ? ' ocr-campo--alterado' : ''}`}>
                <label>
                  Valor
                  <input value={valor} onChange={(e) => setValor(e.target.value)} disabled={linha.promovida} inputMode="decimal" placeholder="0,00" aria-invalid={tentou && erros.valor ? true : undefined} />
                </label>
                {tentou && erros.valor && <small className="ocr-linha__erro-campo" data-testid={`ocr-erro-valor-${linha.id}`}>{erros.valor}</small>}
              </div>
            )}
            <div className="ocr-campo">
              <label>
                Sinal
                <select value={sinal} onChange={(e) => setSinal(e.target.value as 'positivo' | 'negativo')} disabled={linha.promovida}>
                  <option value="positivo">Positivo</option>
                  <option value="negativo">Negativo</option>
                </select>
              </label>
            </div>
            <div className={`ocr-campo${alterado.parcela ? ' ocr-campo--alterado' : ''}`}>
              <label>
                Parcela
                <input value={parcelaAtual} onChange={(e) => setParcelaAtual(e.target.value)} disabled={linha.promovida} inputMode="numeric" aria-invalid={tentou && erros.parcela ? true : undefined} />
              </label>
            </div>
            <div className={`ocr-campo${alterado.parcela ? ' ocr-campo--alterado' : ''}`}>
              <label>
                De
                <input value={totalParcelas} onChange={(e) => setTotalParcelas(e.target.value)} disabled={linha.promovida} inputMode="numeric" aria-invalid={tentou && erros.parcela ? true : undefined} />
              </label>
            </div>
          </div>
          <p className="ocr-linha__dica" data-testid={`ocr-dica-parcela-${linha.id}`}>
            Parcela e De: preencha só se a compra for parcelada (por exemplo 3 de 6). Se não for, deixe os dois em branco — o OCR às vezes lê um número onde não há parcela.
          </p>
          {tentou && erros.parcela && <small className="ocr-linha__erro-campo" data-testid={`ocr-erro-parcela-${linha.id}`}>{erros.parcela}</small>}
          <p className="ocr-linha__origem" data-testid={`ocr-origem-${linha.id}`}>
            {linha.decisao?.tipo === 'confirmada' ? 'Confirmada por você. ' : ''}
            Leitura original do OCR (preservada): data {sug.data ?? 'não lida'} · descrição {sug.descricao ?? 'não lida'}
            {ocultarValores ? '' : ` · valor ${sug.valorReais === null ? 'não lido' : numeroParaMoeda(sug.valorReais)}`}
            {Object.values(alterado).some(Boolean) ? ' — os campos destacados foram alterados por você.' : '.'}
          </p>
        </>
      )}
      {!somenteEvidencia && !linha.promovida && sinal === 'negativo' && (
        <p className="documento-estado__nota" data-testid="ocr-sinal-negativo-aviso">
          Na fatura, compra tem valor positivo. Valor negativo é tratado como crédito (pagamento, estorno ou ajuste): fica fora de Entradas e Saídas até
          você identificar a natureza em Movimentações.
        </p>
      )}
      {ocultarValores && !somenteEvidencia && !linha.promovida && (
        <p className="documento-estado__nota" data-testid={`ocr-valores-ocultos-aviso-${linha.id}`}>
          Valores ocultos: para conferir o valor, editar ou confirmar esta linha, use{' '}
          <button type="button" className="botao-secundario" onClick={alternar}>Mostrar valores</button>.
        </p>
      )}
      {linha.motivoRetencao && <p className="ocr-linha__motivo">Para conferir: {MOTIVOS_RETENCAO[linha.motivoRetencao] ?? 'evidência crítica insuficiente'}.</p>}
      {erro && <p role="alert" className="ocr-linha__erro">{erro}</p>}
      {!somenteEvidencia && !linha.promovida && (
        <div className="ocr-linha__acoes">
          <button type="button" className="botao-secundario" disabled={salvando} onClick={() => void decidir('rejeitada')}>Rejeitar linha</button>
          <button type="button" className="botao-primario" disabled={salvando || ocultarValores} onClick={() => void decidir('confirmada')}>Confirmar linha</button>
        </div>
      )}
    </article>
  )
}

const MOTIVOS_RETENCAO: Record<string, string> = {
  'ambiguidade-critica': 'há ambiguidade em campo crítico',
  'valor-divergente-entre-leitores': 'duas leituras do valor divergem; confira o valor na imagem',
  'virgula-reconstruida': 'a vírgula do valor não aparecia na imagem e foi reconstruída; confira o valor'
}

export function RevisaoOcrAssistido({ resultado, onMudou }: { resultado: ProcessarArquivoResultadoOcrAssistido; onMudou?: () => void }) {
  const [progresso, setProgresso] = useState<EventoProgressoOcrIpc | null>(null)
  const [resumo, setResumo] = useState<ResumoOcrAssistidoIpc | null>(resultado.resumo ?? null)
  const [linhas, setLinhas] = useState<LinhaOcrAssistidoIpc[]>([])
  const [erro, setErro] = useState<string | null>(null)
  const [excluindo, setExcluindo] = useState(false)
  const [excluida, setExcluida] = useState(false)

  async function carregar() {
    const revisao = await window.aureon.ocrAssistido.listar(resultado.documentoFisicoId)
    setResumo(revisao.resumo)
    setLinhas(revisao.linhas)
  }

  /** Depois de cada decisão: relê a revisão e avisa quem hospeda (ex.: Pendências relê a contagem). */
  async function aoDecidir() {
    await carregar()
    onMudou?.()
  }

  useEffect(() => {
    if (resultado.resumo) void carregar().catch(() => setErro('Não foi possível abrir a revisão.'))
    return window.aureon.ocrAssistido.onProgresso((evento) => {
      if (evento.jobId !== resultado.jobId) return
      setProgresso(evento)
      if (evento.estado === 'concluido') {
        setResumo(evento.resumo)
        void carregar().catch(() => setErro('O OCR terminou, mas a revisão não pôde ser carregada.'))
      } else if (evento.estado === 'falha') setErro('O documento não passou pela detecção estrutural ou o OCR falhou. Nenhum fato financeiro foi criado.')
      else if (evento.estado === 'cancelado') setErro('OCR cancelado com segurança. Nenhum fato financeiro foi criado.')
    })
  }, [resultado.documentoFisicoId, resultado.jobId])

  const porcentagem = progresso?.estado === 'processando' ? Math.max(0, Math.min(100, Math.round(progresso.progresso * 100))) : 0
  const atuais = useMemo(() => linhas.filter((l) => l.secao === 'lancamentos-atuais'), [linhas])

  if (!resumo) {
    return (
      <section className="ocr-revisao" data-testid="ocr-processando" data-navegacao-rapida-bloqueada="true">
        <b>OCR local em andamento</b>
        <p>{progresso?.estado === 'processando' ? `Página ${progresso.pagina} de ${progresso.totalPaginas} · ${porcentagem}%` : 'Preparando worker e modelo português local…'}</p>
        <progress value={porcentagem} max={100}>{porcentagem}%</progress>
        {resultado.jobId && <button type="button" className="botao-secundario" onClick={() => void window.aureon.ocrAssistido.cancelar(resultado.jobId!)}>Cancelar OCR</button>}
        {erro && <p role="alert">{erro}</p>}
      </section>
    )
  }

  if (excluida) {
    return (
      <section className="ocr-revisao" data-testid="ocr-excluida">
        <p role="status">Esta fatura foi excluída e a sua revisão saiu da tela. Você pode importar o arquivo de novo para recomeçar a leitura do zero.</p>
      </section>
    )
  }

  return (
    <section className="ocr-revisao" data-testid="ocr-revisao" data-navegacao-rapida-bloqueada={resumo.pendentes > 0 || excluindo}>
      <div className="ocr-revisao__resumo">
        <b>{rotuloEstado(resumo.estado)}</b>
        <span>{resumo.linhasDocumentais} linhas documentais · {resumo.lancamentosAtuais} lançamentos atuais</span>
        <span>A {resumo.classificacoes.A} · B {resumo.classificacoes.B} · C {resumo.classificacoes.C}</span>
        <span>{resumo.pendentes} pendentes · {resumo.promovidas} promovidas · {resumo.rejeitadas} rejeitadas</span>
      </div>
      {(resumo.pendentes > 0 || resumo.reconciliacao !== 'comprovada') && (
        <p className="ocr-revisao__alerta" role="status">Este documento NÃO está completo. Retenções nunca são tratadas como zero, e somente linhas confirmadas entram nos fatos financeiros.</p>
      )}
      {resumo.reconciliacao === 'divergente' && <p className="ocr-revisao__alerta">A soma confirmada diverge do total impresso. Nenhum ajuste foi inventado.</p>}
      <p className="documento-estado__nota">Revise todas as {atuais.length} linhas atuais. A sugestão OCR original permanece preservada mesmo quando você corrige um campo.</p>
      <div className="ocr-revisao__linhas">
        {linhas.map((linha) => <LinhaRevisao key={linha.id} linha={linha} onAtualizar={aoDecidir} />)}
      </div>
      {erro && <p role="alert">{erro}</p>}
      {excluindo ? (
        <ExcluirFatura documentoFisicoId={resultado.documentoFisicoId} nomeArquivo={null} onFechar={() => setExcluindo(false)} onExcluida={() => { setExcluida(true); onMudou?.() }} />
      ) : (
        <p>
          <button type="button" className="botao-link" data-testid="ocr-excluir-fatura" onClick={() => setExcluindo(true)}>Excluir esta fatura…</button>
        </p>
      )}
    </section>
  )
}
