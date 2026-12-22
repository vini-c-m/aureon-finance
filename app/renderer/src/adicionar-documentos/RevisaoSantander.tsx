import { useEffect, useState } from 'react'
import { useValoresOcultos } from '../privacidade'
import type { LinhaRevisaoSantanderIpc, ResultadoIncorporacaoSantanderIpc, RevisaoSantanderIpc } from '../../../application/ipc-contract'

/**
 * Revisão humana de fatura Santander retida. A fatura fica FORA dos totais até que (1) toda linha incerta ou com cartão em dúvida tenha a
 * sua decisão e (2) a soma, recalculada com as SUAS decisões, bata exatamente com o resumo impresso. A soma bater nunca incorpora uma linha sozinha.
 *
 * Privacidade: com "Ocultar valores" ativo nenhum valor monetário existe no DOM — nem o recorte da fatura (que mostra o valor), nem o campo Valor
 * (deixa de ser input), nem a conferência. Confirmar exige "Mostrar valores", para o usuário nunca decidir às cegas.
 */

function moedaParaNumero(texto: string): number | null {
  const limpo = texto.trim().replace(/\./g, '').replace(',', '.')
  if (!/^\d+(?:\.\d{1,2})?$/.test(limpo)) return null
  const valor = Number(limpo)
  return Number.isFinite(valor) ? valor : null
}

const numeroParaMoeda = (valor: number): string => valor.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const centavosParaMoeda = (centavos: number): string => numeroParaMoeda(centavos / 100)

const SITUACAO: Record<string, string> = {
  confirmada: 'Leitura confirmada',
  corrigida: 'Corrigida pela imagem — confira',
  incerta: 'Leitura incerta',
  'somente-imagem': 'Só aparece na imagem'
}

const ESTADO: Record<RevisaoSantanderIpc['estado'], string> = {
  'em-revisao': 'Em revisão — fora dos totais',
  'pronto-para-incorporar': 'Pronta para incorporar',
  incorporado: 'Incorporada aos totais',
  'equivalente-existente': 'Os mesmos fatos já existiam em outra fatura'
}

const MOTIVO_NAO_PODE: Record<string, string> = {
  'linhas-aguardam-decisao': 'Ainda há linhas aguardando a sua decisão. Elas nunca são incorporadas só porque a soma fecha.',
  'linha-incompleta': 'Alguma linha confirmada está sem data ou valor válido.',
  'reconciliacao-nao-comprovada': 'Com as suas decisões, a soma ainda não bate com o resumo impresso. Nenhum valor é ajustado para fechar a conta.',
  'conflito-com-fatura-incorporada': 'Esta fatura tem o mesmo cabeçalho e resumo de outra que você já incorporou, mas com lançamentos diferentes. Para não duplicar nem contradizer o que já está nos totais, ela não foi incorporada; peça a análise do documento.',
  'reapresentacao-sem-prova-documental': 'Estes lançamentos coincidem com os de uma fatura que você já incorporou, mas o cabeçalho e o resumo não provam que seja a mesma fatura. Para não duplicar, ela não foi incorporada; peça a análise do documento.'
}

const cartaoCurto = (cartao: string | null): string => (cartao ? `final ${cartao.slice(-4)}` : 'sem cartão')

function LeituraLinha({ rotulo, leitura }: { rotulo: string; leitura: { data: string | null; valor: string | null } | null }) {
  const { ocultarValores } = useValoresOcultos()
  return (
    <li>
      <b>{rotulo}:</b> {leitura === null ? 'não leu esta linha' : `${leitura.data ?? '—'} · ${ocultarValores ? 'valor oculto' : (leitura.valor ?? '—')}`}
    </li>
  )
}

function LinhaSantander({ linha, cartoes, bloqueada, sugestao, onAtualizar }: { linha: LinhaRevisaoSantanderIpc; cartoes: string[]; bloqueada: boolean; sugestao: number | null; onAtualizar: () => Promise<void> }) {
  const base = linha.decisao?.campos
  const valorInicial = base?.valorReais ?? linha.atual.valorReais
  const [data, setData] = useState(base?.dataOriginal ?? linha.atual.dataOriginal)
  const [descricao, setDescricao] = useState(base?.descricao ?? linha.descricao)
  const [valor, setValor] = useState(numeroParaMoeda(Math.abs(valorInicial)))
  const [sinal, setSinal] = useState<'positivo' | 'negativo'>(valorInicial < 0 ? 'negativo' : 'positivo')
  const [cartao, setCartao] = useState(base?.cartao ?? linha.cartaoSugerido ?? linha.atual.cartao ?? '')
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const { ocultarValores, alternar } = useValoresOcultos()

  async function decidir(tipo: 'confirmada' | 'rejeitada') {
    setErro(null)
    setSalvando(true)
    try {
      let campos = null
      if (tipo === 'confirmada') {
        const numero = moedaParaNumero(valor)
        if (numero === null || numero === 0 || !/^\d{2}\/\d{2}$/.test(data) || descricao.trim().length < 2) {
          setErro('Revise data, descrição e valor antes de confirmar.')
          return
        }
        const assinado = Math.abs(numero) * (sinal === 'negativo' ? -1 : 1)
        campos = {
          dataOriginal: data !== linha.atual.dataOriginal ? data : null,
          descricao: descricao.trim() !== linha.descricao ? descricao.trim() : null,
          valorReais: Math.round(assinado * 100) !== Math.round(linha.atual.valorReais * 100) ? assinado : null,
          cartao: cartao && cartao !== linha.atual.cartao ? cartao : null
        }
      }
      await window.aureon.revisaoSantander.decidir({
        registroId: linha.registroId,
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

  const motivoDuvida = [linha.exigeValor ? 'a leitura do valor ou da data precisa da sua conferência' : null, linha.exigeCartao ? 'o cartão da extração difere do cartão em ordem de leitura' : null].filter(Boolean).join('; ')

  return (
    <article className={`ocr-linha${linha.aguardaDecisao ? ' ocr-linha--b' : ''}`} data-testid={`rev-san-linha-${linha.registroId}`}>
      <header className="ocr-linha__cabecalho">
        <b>Linha {linha.ordem + 1} · página {linha.pagina}</b>
        <span data-testid={`rev-san-descricao-${linha.registroId}`}>{linha.descricao}</span>
        {linha.situacao && <span className="ocr-badge ocr-badge--b">{SITUACAO[linha.situacao]}</span>}
        <span data-testid={`rev-san-estado-${linha.registroId}`}>
          {linha.decisao ? (linha.decisao.tipo === 'rejeitada' ? 'Decisão: rejeitada' : 'Decisão: confirmada') : linha.aguardaDecisao ? 'Aguarda sua decisão' : 'Conferida pelas três leituras'}
        </span>
      </header>
      {ocultarValores ? (
        <p className="ocr-linha__recorte ocr-linha__recorte--oculto">Recorte oculto: a imagem da linha mostra o valor. Use “Mostrar valores” para vê-la.</p>
      ) : linha.recorteDataUrl ? (
        <img className="ocr-linha__recorte" src={linha.recorteDataUrl} alt={`Recorte da linha ${linha.ordem + 1} na página ${linha.pagina}`} />
      ) : null}
      {linha.situacao && linha.situacao !== 'confirmada' && (
        <ul className="rev-san-leituras">
          <LeituraLinha rotulo="Camada de texto" leitura={linha.candidatos.camada} />
          <LeituraLinha rotulo="Leitura da coluna" leitura={linha.candidatos.ocrColuna} />
          <LeituraLinha rotulo="Leitura da linha" leitura={linha.candidatos.ocrLinha} />
        </ul>
      )}
      {linha.motivo && linha.situacao !== 'confirmada' && <p className="ocr-linha__motivo">{linha.motivo}.</p>}
      {linha.aguardaDecisao && motivoDuvida && <p className="documento-estado__nota">Motivo da revisão: {motivoDuvida}.</p>}
      {sugestao !== null && !bloqueada && !ocultarValores && (
        <p className="documento-estado__nota" data-testid={`rev-san-sugestao-${linha.registroId}`}>
          Valor que, junto com as demais linhas sugeridas, fecha a conferência com o resumo impresso: <b>{numeroParaMoeda(Math.abs(sugestao))}</b> (hoje a linha está com {numeroParaMoeda(Math.abs(linha.atual.valorReais))}).{' '}
          <button type="button" className="botao-secundario" disabled={salvando} onClick={() => setValor(numeroParaMoeda(Math.abs(sugestao)))} data-testid={`rev-san-usar-sugestao-${linha.registroId}`}>
            Preencher com o valor sugerido
          </button>{' '}
          Isso só preenche o campo: nada vale até você conferir o recorte e confirmar a linha.
        </p>
      )}
      <div className="ocr-linha__campos rev-san-campos">
        <label>Data<input value={data} onChange={(e) => setData(e.target.value)} disabled={bloqueada} inputMode="numeric" /></label>
        <label className="ocr-linha__descricao">Descrição<input value={descricao} onChange={(e) => setDescricao(e.target.value)} disabled={bloqueada} /></label>
        {ocultarValores ? (
          <div className="ocr-linha__valor-oculto"><span>Valor</span><span>Oculto</span></div>
        ) : (
          <label>Valor<input value={valor} onChange={(e) => setValor(e.target.value)} disabled={bloqueada} inputMode="decimal" /></label>
        )}
        <label>Tipo<select value={sinal} onChange={(e) => setSinal(e.target.value as 'positivo' | 'negativo')} disabled={bloqueada}><option value="positivo">Despesa</option><option value="negativo">Crédito/pagamento</option></select></label>
        <label className="rev-san-cartao">Cartão
          <select value={cartao} onChange={(e) => setCartao(e.target.value)} disabled={bloqueada} data-testid={`rev-san-cartao-${linha.registroId}`}>
            {cartoes.map((c) => (
              <option key={c} value={c}>
                {cartaoCurto(c)}{c === linha.cartaoSugerido && c !== linha.cartaoExtraido ? ' (ordem de leitura)' : c === linha.cartaoExtraido ? ' (extraído)' : ''}
              </option>
            ))}
          </select>
        </label>
      </div>
      {linha.exigeCartao && (
        <p className="documento-estado__nota">
          A extração atribuiu esta linha ao cartão {cartaoCurto(linha.cartaoExtraido)}; pela ordem em que a fatura é lida, ela pertence ao cartão {cartaoCurto(linha.cartaoSugerido)}. Confirme qual é o correto.
        </p>
      )}
      {ocultarValores && !bloqueada && (
        <p className="documento-estado__nota">Valores ocultos: para conferir, editar ou confirmar esta linha, use <button type="button" className="botao-secundario" onClick={alternar}>Mostrar valores</button>.</p>
      )}
      {erro && <p role="alert" className="ocr-linha__erro">{erro}</p>}
      {!bloqueada && (
        <div className="ocr-linha__acoes">
          <button type="button" className="botao-secundario" disabled={salvando} onClick={() => void decidir('rejeitada')} data-testid={`rev-san-rejeitar-${linha.registroId}`}>Esta linha não existe na fatura</button>
          <button type="button" className="botao-primario" disabled={salvando || ocultarValores} onClick={() => void decidir('confirmada')} data-testid={`rev-san-confirmar-${linha.registroId}`}>Confirmar linha</button>
        </div>
      )}
    </article>
  )
}

function PropostaFechamento({ revisao }: { revisao: RevisaoSantanderIpc }) {
  const { ocultarValores } = useValoresOcultos()
  const p = revisao.propostaFechamento
  if (p.tipo !== 'unica' || p.alteracoes.length === 0) return null
  const porId = new Map(revisao.linhas.map((l) => [l.registroId, l]))
  const decididas = p.alteracoes.filter((a) => porId.get(a.registroId)?.decisao != null).length
  return (
    <div className="rev-san-lote" data-testid="rev-san-proposta">
      <p>
        <b>Sugestão de fechamento:</b> existe uma única combinação de leituras da própria fatura (camada de texto e imagem) que faz as despesas igualarem o resumo impresso. Ela muda o valor de{' '}
        <b>{p.alteracoes.length}</b> {p.alteracoes.length === 1 ? 'linha' : 'linhas'}; {decididas} já {decididas === 1 ? 'tem' : 'têm'} decisão sua.
      </p>
      <ul>
        {p.alteracoes.map((a) => {
          const l = porId.get(a.registroId)
          if (!l) return null
          return (
            <li key={a.registroId} data-testid={`rev-san-proposta-${a.registroId}`}>
              Linha {l.ordem + 1} · página {l.pagina} · {l.descricao}
              {ocultarValores ? ' — valor oculto' : ` — de ${numeroParaMoeda(Math.abs(l.atual.valorReais))} para ${numeroParaMoeda(Math.abs(a.valorReais))}`}
            </li>
          )
        })}
      </ul>
      <p>O Aureon não altera nenhum valor sozinho: confira o recorte de cada linha e confirme uma a uma. A fatura só entra nos totais depois de todas as decisões e da conferência exata.</p>
    </div>
  )
}

function Conferencia({ revisao }: { revisao: RevisaoSantanderIpc }) {
  const { ocultarValores } = useValoresOcultos()
  const linhas: [string, RevisaoSantanderIpc['conferencia']['despesas']][] = [
    ['Despesas', revisao.conferencia.despesas],
    ['Pagamentos', revisao.conferencia.pagamentos],
    ['Créditos', revisao.conferencia.creditos]
  ]
  return (
    <table className="rev-san-conferencia" data-testid="rev-san-conferencia">
      <caption>Conferência com o resumo impresso na fatura (com as suas decisões)</caption>
      <thead><tr><th>Categoria</th><th>Resumo impresso</th><th>Lido com suas decisões</th><th>Diferença</th></tr></thead>
      <tbody>
        {linhas.map(([rotulo, c]) => (
          <tr key={rotulo}>
            <td>{rotulo}</td>
            <td>{ocultarValores ? 'Oculto' : centavosParaMoeda(c.declaradoCentavos)}</td>
            <td>{ocultarValores ? 'Oculto' : centavosParaMoeda(c.lidoCentavos)}</td>
            <td>{ocultarValores ? (c.declaradoCentavos === c.lidoCentavos ? 'Bate' : 'Não bate') : c.declaradoCentavos === c.lidoCentavos ? 'Bate' : centavosParaMoeda(c.declaradoCentavos - c.lidoCentavos)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export function RevisaoSantander({ documentoFisicoId, onMudou }: { documentoFisicoId: string; onMudou?: () => void }) {
  const [revisao, setRevisao] = useState<RevisaoSantanderIpc | null | undefined>(undefined)
  const [erro, setErro] = useState<string | null>(null)
  const [trabalhando, setTrabalhando] = useState(false)
  const [resultado, setResultado] = useState<ResultadoIncorporacaoSantanderIpc | null>(null)

  async function carregar() {
    setRevisao(await window.aureon.revisaoSantander.obter(documentoFisicoId))
  }
  async function aoDecidir() {
    await carregar()
    onMudou?.()
  }
  useEffect(() => {
    void carregar().catch(() => setErro('Não foi possível abrir a revisão desta fatura.'))
  }, [documentoFisicoId])

  async function aceitarCartoes() {
    setErro(null)
    setTrabalhando(true)
    try {
      setRevisao(await window.aureon.revisaoSantander.aceitarCartoes({ documentoFisicoId, chaveSolicitacao: crypto.randomUUID() }))
      onMudou?.()
    } catch {
      setErro('Não foi possível aceitar os cartões. Atualize a revisão e tente novamente.')
    } finally {
      setTrabalhando(false)
    }
  }

  async function incorporar() {
    setErro(null)
    setTrabalhando(true)
    try {
      const r = await window.aureon.revisaoSantander.incorporar(documentoFisicoId)
      setResultado(r)
      await carregar()
      onMudou?.()
    } catch {
      setErro('Não foi possível incorporar a fatura. Nada foi alterado.')
    } finally {
      setTrabalhando(false)
    }
  }

  if (revisao === undefined) return <section className="ocr-revisao" data-testid="rev-san-carregando">{erro ?? 'Abrindo a revisão…'}</section>
  if (revisao === null) return <section className="ocr-revisao" data-testid="rev-san-indisponivel"><p>Esta fatura não tem uma revisão disponível.</p></section>

  const bloqueada = revisao.estado === 'incorporado' || revisao.estado === 'equivalente-existente'
  const aguardando = revisao.linhas.filter((l) => l.aguardaDecisao)
  const conferidas = revisao.linhas.filter((l) => !l.aguardaDecisao)
  // Sem leitura de imagem (nenhuma linha foi marcada), a fatura não fecha por um motivo que o Aureon não localizou: todas as linhas ficam à vista.
  const semMarcacao = revisao.linhas.every((l) => l.situacao === null)
  const sugeridos = new Map((revisao.propostaFechamento.tipo === 'unica' ? revisao.propostaFechamento.alteracoes : []).map((a) => [a.registroId, a.valorReais]))
  const sugestaoDe = (l: LinhaRevisaoSantanderIpc) => (l.decisao === null ? (sugeridos.get(l.registroId) ?? null) : null)

  return (
    <section className="ocr-revisao" data-testid="rev-san">
      <div className="ocr-revisao__resumo">
        <b data-testid="rev-san-estado-documento">{ESTADO[revisao.estado]}</b>
        <span>{revisao.totalLinhas} linhas · {revisao.pendentes} {revisao.pendentes === 1 ? 'aguarda' : 'aguardam'} sua decisão</span>
      </div>
      {!bloqueada && (
        <p className="ocr-revisao__alerta" role="status">
          Esta fatura continua fora dos totais. Ela só entra depois que você decidir cada linha incerta e a soma, com as suas decisões, bater exatamente com o resumo impresso. A soma bater nunca incorpora uma linha sozinha.
        </p>
      )}
      <Conferencia revisao={revisao} />
      {!bloqueada && <PropostaFechamento revisao={revisao} />}
      {revisao.motivoNaoPode && !bloqueada && <p className="documento-estado__nota" data-testid="rev-san-motivo">{MOTIVO_NAO_PODE[revisao.motivoNaoPode]}</p>}
      {revisao.cartoesAceitaveisEmLote > 0 && !bloqueada && (
        <div className="rev-san-lote" data-testid="rev-san-lote">
          <p>
            <b>{revisao.cartoesAceitaveisEmLote}</b> {revisao.cartoesAceitaveisEmLote === 1 ? 'linha tem' : 'linhas têm'} a leitura de valor e data confirmada, mas a extração a atribuiu a um cartão diferente do da ordem de leitura da fatura.
            Confira alguns recortes abaixo e, se concordar, aceite todas de uma vez — cada linha fica com a sua decisão registrada.
          </p>
          <button type="button" className="botao-primario" disabled={trabalhando} onClick={() => void aceitarCartoes()} data-testid="rev-san-aceitar-cartoes">
            Aceitar o cartão pela ordem de leitura nessas linhas
          </button>
        </div>
      )}
      {erro && <p role="alert" className="ocr-linha__erro">{erro}</p>}
      {resultado && (
        <p className="documento-estado__nota" role="status" data-testid="rev-san-resultado">
          {resultado.resultado === 'incorporada' && `Fatura incorporada: ${resultado.itensCriados} lançamentos entraram pelo fluxo normal de confirmação. O mês de cada lançamento segue a regra de sempre.`}
          {resultado.resultado === 'equivalente-existente' && 'Estes lançamentos já existiam em outra fatura já incorporada (mesmos lançamentos, mesmo cabeçalho e mesmo resumo impresso). Nada foi duplicado e os fatos já incorporados não foram alterados.'}
          {resultado.resultado === 'recusada' && `A fatura não foi incorporada: ${MOTIVO_NAO_PODE[resultado.motivo] ?? 'a conferência não pôde ser comprovada'}`}
        </p>
      )}
      {!bloqueada && (
        <div className="ocr-linha__acoes">
          <button type="button" className="botao-primario" disabled={!revisao.podeIncorporar || trabalhando} onClick={() => void incorporar()} data-testid="rev-san-incorporar">
            Incorporar esta fatura aos totais
          </button>
        </div>
      )}
      {semMarcacao && !bloqueada && (
        <p className="documento-estado__nota" data-testid="rev-san-sem-marcacao">
          O Aureon não localizou qual linha está errada. Confira os lançamentos abaixo com a fatura original; qualquer linha pode ser corrigida ou rejeitada.
        </p>
      )}
      {aguardando.length > 0 && (
        <div className="ocr-revisao__linhas" data-testid="rev-san-aguardando">
          <h3>Linhas que aguardam sua decisão ({aguardando.length})</h3>
          {aguardando.map((l) => <LinhaSantander key={l.registroId} linha={l} cartoes={revisao.cartoes} bloqueada={bloqueada} sugestao={sugestaoDe(l)} onAtualizar={aoDecidir} />)}
        </div>
      )}
      {conferidas.length > 0 && (
        <details className="rev-san-conferidas" data-testid="rev-san-conferidas" open={semMarcacao && !bloqueada}>
          <summary>Linhas já conferidas ou decididas ({conferidas.length})</summary>
          <div className="ocr-revisao__linhas">
            {conferidas.map((l) => <LinhaSantander key={l.registroId} linha={l} cartoes={revisao.cartoes} bloqueada={bloqueada} sugestao={sugestaoDe(l)} onAtualizar={aoDecidir} />)}
          </div>
        </details>
      )}
    </section>
  )
}
