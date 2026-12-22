import { useState } from 'react'
import type { PendenciasFaturaC6Ipc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'

/**
 * Resolução HUMANA da fatura C6 (Pendências) — SEPARADA da resolução Itaú: aqui não existe grupo automático
 * (final de cartão é parcial, nome de aba não tem ano de referência). O humano marca quais documentos
 * pendentes representam a MESMA fatura (reemissões) e declara o mês/ano dela. Nenhum vínculo por final de
 * cartão, nome de aba, valor ou k/n é feito em lugar nenhum desta tela.
 */

// Mesmo padrão de `ReceitasManuais.tsx` (chave de solicitação gerada pela UI, nunca do conteúdo).
const novaChaveSolicitacao = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `c6-${Date.now()}-${Math.random().toString(16).slice(2)}`)

function formatarData(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR')
}

interface Props {
  dados: PendenciasFaturaC6Ipc
  onAtualizar: () => Promise<void>
}

export function PendenciasFaturaC6({ dados, onAtualizar }: Props) {
  const { mascarar } = useValoresOcultos()
  const [selecionados, setSelecionados] = useState<Record<string, boolean>>({})
  const [escolhido, setEscolhido] = useState<string>('')
  // `null` = a pessoa ainda não digitou: o campo mostra a sugestão, que só vale depois de "Declarar mês".
  const [anoDigitado, setAno] = useState<string | null>(null)
  const [mesDigitado, setMes] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const [mensagem, setMensagem] = useState<string | null>(null)

  if (dados.estado === 'erro') {
    return (
      <section className="pend-secao" data-testid="fatura-c6">
        <header className="pend-secao__cab">
          <h2>Fatura C6 — mês e se é a mesma fatura</h2>
        </header>
        <p className="alerta alerta--erro" role="alert" data-testid="fatura-c6-erro">
          Não foi possível carregar as pendências da fatura C6. Isso não significa que não haja nenhuma.
        </p>
        <button type="button" className="botao-secundario" data-testid="fatura-c6-tentar-de-novo" onClick={() => void onAtualizar()}>
          Tentar de novo
        </button>
      </section>
    )
  }

  if (dados.pendentes.length === 0 && dados.decisoesAtivas.length === 0) return null

  const documentosSelecionados = Object.entries(selecionados).filter(([, v]) => v).map(([id]) => id)
  const sugestoes = documentosSelecionados.map((id) => dados.pendentes.find((p) => p.documentoFisicoId === id)?.sugestao ?? null)
  const primeira = sugestoes[0] ?? null
  const sugestao = primeira && sugestoes.every((s) => s?.ano === primeira.ano && s.mes === primeira.mes) ? primeira : null
  const ano = anoDigitado ?? (sugestao ? String(sugestao.ano) : '')
  const mes = mesDigitado ?? (sugestao ? String(sugestao.mes) : '')
  const anoNumero = Number(ano)
  const mesNumero = Number(mes)
  const podeDeclarar =
    documentosSelecionados.length > 0 &&
    documentosSelecionados.includes(escolhido) &&
    Number.isInteger(anoNumero) &&
    anoNumero >= 2000 &&
    anoNumero <= 2100 &&
    Number.isInteger(mesNumero) &&
    mesNumero >= 1 &&
    mesNumero <= 12 &&
    !ocupado

  const marcar = (id: string, marcado: boolean) => {
    setSelecionados((a) => ({ ...a, [id]: marcado }))
    // Só um documento marcado: já vira o escolhido (caso comum). Com mais de um, o humano decide explicitamente.
    if (marcado && documentosSelecionados.length === 0) setEscolhido(id)
    if (!marcado && escolhido === id) setEscolhido('')
  }

  const declarar = async () => {
    setOcupado(true)
    setMensagem(null)
    try {
      // Correção pós-auditoria: uma chave NOVA por clique explícito (nunca derivada dos campos abaixo) — é o
      // que distingue esta ação humana de uma solicitação atrasada, mesmo quando os valores são idênticos a
      // uma declaração anterior (ex.: redeclarar após revogar).
      const chaveSolicitacao = novaChaveSolicitacao()
      const r = await window.aureon.faturaC6.declarar({ documentos: documentosSelecionados, documentoEscolhidoId: escolhido, ano: anoNumero, mes: mesNumero, chaveSolicitacao })
      if (r.resultado === 'recusado') {
        setMensagem(r.mensagem)
        return
      }
      setSelecionados({})
      setEscolhido('')
      setAno(null)
      setMes(null)
      await onAtualizar()
    } catch {
      setMensagem('Não foi possível falar com o aplicativo. Nada foi alterado.')
    } finally {
      setOcupado(false)
    }
  }

  const revogar = async (decisaoId: number) => {
    setOcupado(true)
    setMensagem(null)
    try {
      const r = await window.aureon.faturaC6.revogar({ decisaoId })
      if (r.resultado === 'recusado') setMensagem(r.mensagem)
      await onAtualizar()
    } catch {
      setMensagem('Não foi possível falar com o aplicativo. Nada foi alterado.')
    } finally {
      setOcupado(false)
    }
  }

  return (
    <section className="pend-secao" data-testid="fatura-c6" aria-label="Resolução da fatura C6">
      <header className="pend-secao__cab">
        <h2 data-testid="fatura-c6-cabecalho">Fatura C6 — mês e se é a mesma fatura</h2>
        <span className="pend-secao__origem">Faturas C6</span>
      </header>
      <p className="pend-secao__nota">
        O mês vem do vencimento no nome da aba, com o ano confirmado pelas compras e parcelas. Quando isso não basta, ou há versões
        repetidas, ele depende da sua declaração. Compras de documentos sem decisão ficam fora dos totais mensais até você declarar;
        quando uma versão provisória conta, ela está indicada abaixo.
      </p>

      {mensagem && (
        <p className="alerta alerta--erro" role="alert" data-testid="fatura-c6-mensagem">
          {mensagem}
        </p>
      )}

      {dados.decisoesAtivas.length > 0 && (
        <ul className="pend-registradas" data-testid="fatura-c6-decisoes-ativas">
          {dados.decisoesAtivas.map((d) => (
            <li className="pend-registrada-linha" key={d.id} data-testid={`fatura-c6-decisao-${d.id}`}>
              <span>
                Mês {String(d.mes).padStart(2, '0')}/{d.ano} — {d.documentos.length} {d.documentos.length === 1 ? 'documento' : 'documentos'}
                {d.documentos.length > 1 && ' (só o escolhido conta nos totais)'}
              </span>
              <button type="button" className="botao-secundario" data-testid={`fatura-c6-revogar-${d.id}`} disabled={ocupado} onClick={() => void revogar(d.id)}>
                Revogar
              </button>
            </li>
          ))}
        </ul>
      )}

      {dados.pendentes.length > 0 && (
        <div className="pend-decisao" data-testid="fatura-c6-pendentes">
          <div className="pend-decisao__topo">
            <h3>{dados.pendentes.length} {dados.pendentes.length === 1 ? 'fatura C6 pendente' : 'faturas C6 pendentes'} de decisão</h3>
            <p className="pend-decisao__resumo">Marque os documentos que são a MESMA fatura (reemissões) e declare o mês dela.</p>
          </div>
          <div className="pend-decisao__evidencia">
          <fieldset className="pend-escolha" disabled={ocupado}>
            <legend>Marque os documentos que são a MESMA fatura (reemissões)</legend>
            <ul className="pend-evidencias" data-testid="fatura-c6-lista-pendentes">
              {dados.pendentes.map((p) => (
                <li className="pend-evidencia" key={p.documentoFisicoId} data-testid={`fatura-c6-pendente-${p.documentoFisicoId}`}>
                  <label className="pend-opcao">
                    <input
                      type="checkbox"
                      data-testid={`fatura-c6-marcar-${p.documentoFisicoId}`}
                      checked={selecionados[p.documentoFisicoId] ?? false}
                      onChange={(ev) => marcar(p.documentoFisicoId, ev.target.checked)}
                    />{' '}
                    <span>
                    Importada em {formatarData(p.importadoEm)} · {p.itens} lançamentos ·{' '}
                    {p.compras !== undefined && p.creditos !== undefined
                      ? `compras ${mascarar(formatarMoedaExibicao(p.compras))} · pagamentos e créditos do arquivo ${mascarar(formatarMoedaExibicao(p.creditos))}`
                      : `saldo líquido do arquivo ${mascarar(formatarMoedaExibicao(p.total))}`}
                    {p.nomeArquivoOriginal && (
                      <span className="pendencias__item-nome-arquivo" data-testid={`fatura-c6-arquivo-${p.documentoFisicoId}`}>
                        {' '}
                        · Arquivo: "{p.nomeArquivoOriginal}"
                      </span>
                    )}
                    {p.versao && (
                      <span className="pend-dica" data-testid={`fatura-c6-versao-${p.documentoFisicoId}`}>
                        {' '}
                        {p.versao === 'conta'
                          ? '· Por enquanto só esta versão conta nos totais.'
                          : '· Fora dos totais por enquanto: repete outra versão desta fatura, que é a que conta.'}
                      </span>
                    )}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          </div>

          <div className="pend-decisao__acao">
          {documentosSelecionados.length === 0 && <p className="pend-dica">Marque ao menos uma fatura para declarar o mês.</p>}
          {documentosSelecionados.length > 1 && (
            <fieldset className="pend-escolha" disabled={ocupado} data-testid="fatura-c6-escolha">
              <legend>Reemissões marcadas como a MESMA fatura: qual delas vale? (as demais ficam reconhecidas, mas nunca somadas)</legend>
              {documentosSelecionados.map((id) => {
                const documento = dados.pendentes.find((p) => p.documentoFisicoId === id)
                return (
                  <label key={id} className={`pend-opcao${escolhido === id ? ' pend-opcao--sel' : ''}`}>
                    <input type="radio" name="fatura-c6-escolhido" data-testid={`fatura-c6-escolher-${id}`} checked={escolhido === id} onChange={() => setEscolhido(id)} />{' '}
                    <span>
                      Usar {formatarData(documento?.importadoEm ?? '')}
                      {documento?.nomeArquivoOriginal && ` · "${documento.nomeArquivoOriginal}"`}
                    </span>
                  </label>
                )
              })}
            </fieldset>
          )}

          {documentosSelecionados.length > 0 && (
            <div className="pend-mes" data-testid="fatura-c6-formulario-mes">
              <label className="pend-campo">
                <span>Mês</span>
                <input
                  type="number"
                  min={1}
                  max={12}
                  data-testid="fatura-c6-input-mes"
                  value={mes}
                  onChange={(ev) => setMes(ev.target.value)}
                  disabled={ocupado}
                />
              </label>
              <label className="pend-campo">
                <span>Ano</span>
                <input type="number" min={2000} max={2100} data-testid="fatura-c6-input-ano" value={ano} onChange={(ev) => setAno(ev.target.value)} disabled={ocupado} />
              </label>
              <button type="button" className="botao-primario" data-testid="fatura-c6-confirmar" disabled={!podeDeclarar} onClick={() => void declarar()}>
                Declarar mês
              </button>
              {sugestao && anoDigitado === null && mesDigitado === null && <span className="pend-dica" data-testid="fatura-c6-sugestao">Mês sugerido {sugestao.origem === 'pagamento' ? 'pelo pagamento no extrato' : sugestao.origem === 'sequencia' ? 'pela sequência das outras faturas' : 'pelo vencimento lido no arquivo'}. Confira antes de declarar.</span>}
              {!podeDeclarar && !ocupado && <span className="pend-dica">{documentosSelecionados.length > 1 && !documentosSelecionados.includes(escolhido) ? 'Escolha qual reemissão vale e informe mês e ano.' : 'Informe o mês (1 a 12) e o ano para declarar.'}</span>}
            </div>
          )}
          </div>
        </div>
      )}
    </section>
  )
}
