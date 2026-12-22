import { useCallback, useEffect, useState } from 'react'
import type { FonteVinculavelIpc, HistoricoTitularidadeIpc } from '../../../application/ipc-contract'

/**
 * Titularidade das fontes BTG/Ativos. Nenhum titular é inferido: o usuário escolhe, revisa as consequências e confirma.
 * O servidor recusa sem confirmação, versiona cada decisão (conflito de versão não aplica nada) e guarda o histórico.
 */
const OUTRO = '__outro__'

const ROTULO_ORIGEM: Record<NonNullable<FonteVinculavelIpc['titularOrigem']>, string> = {
  'identificado-pelo-xp': 'Titular identificado pelo Aureon pela posição XP (nome e data-base comprovados pelo conteúdo)',
  'identificado-pela-capa': 'Titular identificado pelo Aureon pela Capa do extrato',
  pessoa: 'Titular declarado por você'
}

const ROTULO_ACAO: Record<HistoricoTitularidadeIpc['acao'], string> = { vincular: 'Vinculado', corrigir: 'Corrigido', remover: 'Vínculo removido' }
const momento = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('pt-BR') }

export function VinculoTitularidade({ recarga = 0, onAlterado }: { recarga?: number; onAlterado?: () => void }) {
  const [fontes, setFontes] = useState<FonteVinculavelIpc[] | null>(null)
  const [conhecidos, setConhecidos] = useState<string[]>([])
  const [historico, setHistorico] = useState<HistoricoTitularidadeIpc[]>([])
  const [erro, setErro] = useState(false)
  const [selecionadas, setSelecionadas] = useState<Set<string>>(new Set())
  const [escolha, setEscolha] = useState('')
  const [outroNome, setOutroNome] = useState('')
  const [revisando, setRevisando] = useState<'vincular' | 'remover' | null>(null)
  const [enviando, setEnviando] = useState(false)
  const [aviso, setAviso] = useState<string | null>(null)
  const [verHistorico, setVerHistorico] = useState(false)

  const carregar = useCallback(async () => {
    try {
      if (typeof window.aureon?.patrimonio?.titularidadeListar !== 'function') { setFontes([]); return }
      const r = await window.aureon.patrimonio.titularidadeListar()
      setFontes(r.fontes)
      setConhecidos(r.titularesConhecidos)
      setHistorico(await window.aureon.patrimonio.titularidadeHistorico())
      setErro(false)
    } catch {
      setErro(true)
    }
  }, [])
  useEffect(() => { void carregar() }, [carregar, recarga])

  if (erro) return <p className="home__nota" role="status" data-testid="titularidade-erro">Não foi possível carregar a titularidade das fontes. Isso não significa que não haja fontes sem titular.</p>
  if (!fontes || fontes.length === 0) return null

  const semTitular = fontes.filter((f) => f.titular === null).length
  // Quando todas têm titular, a nota diz QUEM definiu cada um (nunca atribui à pessoa o que o Aureon identificou). Sem o campo de origem (leitor antigo), fica neutra.
  const automaticos = fontes.filter((f) => f.titularOrigem === 'identificado-pelo-xp' || f.titularOrigem === 'identificado-pela-capa').length
  const declarados = fontes.filter((f) => f.titularOrigem === 'pessoa').length
  const resumoOrigem = fontes.some((f) => f.titularOrigem != null) ? ` Todas as fontes têm titular (${automaticos} ${automaticos === 1 ? 'identificado automaticamente' : 'identificados automaticamente'}, ${declarados} ${declarados === 1 ? 'declarado' : 'declarados'} por você).` : ' Todas as fontes têm titular.'
  const titularEscolhido = (escolha === OUTRO ? outroNome : escolha).replace(/\s+/g, ' ').trim()
  const marcadas = fontes.filter((f) => selecionadas.has(f.referenciaDocumentoId))
  const itens = marcadas.map((f) => ({ documentoFisicoId: f.referenciaDocumentoId, versaoEsperada: f.versao }))

  function alternar(id: string) {
    setRevisando(null)
    setSelecionadas((atual) => { const n = new Set(atual); if (n.has(id)) n.delete(id); else n.add(id); return n })
  }

  async function confirmar() {
    setEnviando(true)
    setAviso(null)
    try {
      const r = revisando === 'remover'
        ? await window.aureon.patrimonio.titularidadeRemover({ itens, confirmado: true })
        : await window.aureon.patrimonio.titularidadeVincular({ itens, titular: titularEscolhido, confirmado: true })
      if (r.sucesso) {
        setSelecionadas(new Set()); setRevisando(null); setEscolha(''); setOutroNome('')
        setAviso(revisando === 'remover' ? 'Vínculo removido. O histórico foi preservado.' : 'Titularidade registrada. O histórico foi preservado.')
        await carregar()
        onAlterado?.()
        return
      }
      setAviso(
        r.motivo === 'conflito_versao' ? 'Alguma destas fontes mudou depois que você abriu a tela. Nada foi alterado; atualizamos a lista para você conferir.'
          : r.motivo === 'titular_invalido' ? 'Informe o nome do titular (de 2 a 120 caracteres).'
            : 'Não foi possível aplicar a decisão. Nada foi alterado.'
      )
      setRevisando(null)
      if (r.motivo === 'conflito_versao') await carregar()
    } catch {
      setAviso('Não foi possível aplicar a decisão. Nada foi alterado.')
    } finally {
      setEnviando(false)
    }
  }

  return (
    <section className="modulo vinculo-titularidade" aria-label="Titularidade das fontes" data-testid="titularidade">
      <div className="modulo__cab"><h2>Titularidade das fontes</h2></div>
      <p className="modulo__nota" data-testid="titularidade-nota">
        O BTG e o Ativos não informam o titular dentro do documento. O Aureon identifica o titular sozinho só quando outro documento o comprova (a posição XP, para os Ativos; a Capa do extrato, para o BTG) e nunca por nome de arquivo, valor ou semelhança. Nos demais casos a decisão é sua e fica registrada. Se você vincular ou corrigir um titular, ele aparece na visão dele.
        {semTitular > 0 ? ` ${semTitular} ${semTitular === 1 ? 'fonte está' : 'fontes estão'} sem titular comprovado.` : resumoOrigem}
      </p>
      <ul className="bem-manual__lista" data-testid="titularidade-lista">
        {fontes.map((f) => (
          <li key={f.referenciaDocumentoId} data-testid={`titularidade-fonte-${f.referenciaDocumentoId}`} data-titular={f.titular ?? ''}>
            <label className="distribuicao-categorias__cabecalho">
              <span>
                <input type="checkbox" checked={selecionadas.has(f.referenciaDocumentoId)} onChange={() => alternar(f.referenciaDocumentoId)} data-testid={`titularidade-marcar-${f.referenciaDocumentoId}`} aria-label={`Selecionar ${f.rotulo}`} />{' '}
                <b>{f.rotulo}</b> · {f.origem === 'OperacoesFinalizadas' ? 'Operações Finalizadas' : f.origem} · {f.quantidadePosicoes} {f.origem === 'OperacoesFinalizadas' ? (f.quantidadePosicoes === 1 ? 'operação' : 'operações') : f.quantidadePosicoes === 1 ? 'posição' : 'posições'}
              </span>
              <span data-testid={`titularidade-titular-${f.referenciaDocumentoId}`}>{f.titular ?? 'Sem titular comprovado'}</span>
            </label>
            {f.titular !== null && f.titularOrigem != null && (
              <p className="patrimonio__nota-compacta" data-testid={`titularidade-origem-${f.referenciaDocumentoId}`}>{ROTULO_ORIGEM[f.titularOrigem]}</p>
            )}
            <p className="patrimonio__nota-compacta">{f.documentos.map((d) => d.nomeArquivoOriginal ?? 'documento sem nome').join(' · ')}</p>
          </li>
        ))}
      </ul>

      {marcadas.length > 0 && (
        <div className="competencia-editor" data-testid="titularidade-acao">
          <div className="resumo-carteira__declarar-competencia-form">
            <select aria-label="Titular" value={escolha} disabled={enviando || revisando !== null} onChange={(e) => setEscolha(e.target.value)} data-testid="titularidade-escolha">
              <option value="">Escolha o titular…</option>
              {conhecidos.map((t) => <option key={t} value={t}>{t}</option>)}
              <option value={OUTRO}>Outro nome…</option>
            </select>
            {escolha === OUTRO && (
              <input type="text" aria-label="Nome do titular" placeholder="Nome completo" value={outroNome} disabled={enviando || revisando !== null} onChange={(e) => setOutroNome(e.target.value)} data-testid="titularidade-outro-nome" />
            )}
            <button type="button" className="botao-secundario" disabled={titularEscolhido.length < 2 || revisando !== null} onClick={() => setRevisando('vincular')} data-testid="titularidade-revisar">
              Revisar vínculo
            </button>
            {marcadas.some((f) => f.titular !== null) && (
              <button type="button" className="botao-secundario botao-perigo" disabled={revisando !== null} onClick={() => setRevisando('remover')} data-testid="titularidade-revisar-remocao">
                Remover vínculo
              </button>
            )}
          </div>
          {revisando && (
            <div role="alert" className="competencia-editor__confirmacao" data-testid="titularidade-confirmacao">
              {revisando === 'vincular' ? (
                <>
                  <p>Você declara que <b>{marcadas.map((f) => f.rotulo).join(', ')}</b> {marcadas.length === 1 ? 'pertence' : 'pertencem'} a <b>{titularEscolhido}</b>.</p>
                  <p className="patrimonio__nota-compacta">O Aureon não confirma isso pelo conteúdo dos documentos: é decisão sua e fica no histórico. Estas posições passam a aparecer na visão de {titularEscolhido} e saem de “Sem titular comprovado”. O Consolidado não muda de valor. Você pode corrigir ou remover depois.</p>
                </>
              ) : (
                <p>Remover o vínculo de <b>{marcadas.map((f) => f.rotulo).join(', ')}</b>? As posições voltam a “Sem titular comprovado” e deixam de aparecer na visão individual. O histórico é preservado.</p>
              )}
              <button type="button" className="botao-primario" disabled={enviando} onClick={() => void confirmar()} data-testid="titularidade-confirmar">
                {revisando === 'vincular' ? 'Confirmar vínculo' : 'Confirmar remoção'}
              </button>{' '}
              <button type="button" className="botao-secundario" disabled={enviando} onClick={() => setRevisando(null)}>Voltar</button>
            </div>
          )}
        </div>
      )}
      {aviso && <p className="home__nota" role="status" data-testid="titularidade-aviso">{aviso}</p>}
      {historico.length > 0 && (
        <>
          <button type="button" className="botao-link" onClick={() => setVerHistorico(!verHistorico)} data-testid="titularidade-historico-toggle">
            {verHistorico ? 'Ocultar histórico das decisões' : 'Ver histórico das decisões'}
          </button>
          {verHistorico && (
            <ul data-testid="titularidade-historico">
              {historico.map((h, i) => (
                <li key={i}>{ROTULO_ACAO[h.acao]} · {h.rotulo}: {h.titularAnterior ?? 'sem titular'} → {h.titularNovo ?? 'sem titular'} · {momento(h.alteradoEm)}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
