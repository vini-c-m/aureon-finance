import { useCallback, useEffect, useState } from 'react'
import type { AtivoSemClassificacaoIpc, AtivosSemClassificacaoIpc, TaxonomiaEntradaIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'
import { avisarPendenciasMudaram } from '../home/useDecisoesPendentes'
import { useValoresOcultos } from '../privacidade'
import { ClassificacaoPatrimonialEditor } from './ClassificacaoPatrimonialEditor'

/**
 * Fila "Ativos sem classificação" (S8) — o que o Aureon não conseguiu classificar sozinho, agrupado por ATIVO (o mesmo código vale em fontes, meses e
 * titulares: uma decisão basta). Segundo nível de Pendências: nunca bloqueia nada. Nenhuma regra de identidade, evidência ou aprendizado vive aqui — o backend entrega a fila
 * pronta e as propostas (com a evidência); a classificação usa o MESMO caminho com aprendizado da lista de posições. Uma proposta nunca é aplicada sozinha: só pela confirmação.
 */
type Estado = { tipo: 'carregando' } | { tipo: 'pronto'; dados: AtivosSemClassificacaoIpc; taxonomia: TaxonomiaEntradaIpc[] } | { tipo: 'erro' }

export function FilaAtivosSemClassificacao() {
  const { mascarar } = useValoresOcultos()
  const [estado, setEstado] = useState<Estado>({ tipo: 'carregando' })
  const [confirmando, setConfirmando] = useState<number | null>(null)
  const [resultado, setResultado] = useState<Record<number, string>>({})
  const api = window.aureon?.patrimonio

  const carregar = useCallback(async () => {
    if (!api?.listarAtivosSemClassificacao) return
    try {
      const [dados, taxonomia] = await Promise.all([api.listarAtivosSemClassificacao(), api.taxonomiaListar()])
      setEstado(dados.estado === 'ok' ? { tipo: 'pronto', dados, taxonomia } : { tipo: 'erro' })
    } catch {
      setEstado({ tipo: 'erro' })
    }
  }, [api])

  useEffect(() => {
    void carregar()
  }, [carregar])

  if (!api?.listarAtivosSemClassificacao || estado.tipo === 'carregando') return null
  if (estado.tipo === 'erro') {
    return (
      <section className="pend-secao" data-testid="fila-sem-classificacao-erro">
        <p className="alerta alerta--erro" role="alert">Não foi possível ler os ativos sem classificação. Isso não significa que não haja nenhum.</p>
        <button type="button" className="botao-secundario" onClick={() => void carregar()}>Tentar de novo</button>
      </section>
    )
  }

  const { dados, taxonomia } = estado
  if (dados.ativos.length === 0) return null
  const porRef = new Map(dados.ativos.map((a) => [a.ref, a]))
  const emProposta = new Set(dados.propostas.flatMap((p) => p.ativos))

  async function confirmar(indice: number) {
    const proposta = dados.propostas[indice]!
    setConfirmando(indice)
    let feitos = 0
    let falhas = 0
    // Um ativo por vez, cada um pelo caminho normal com aprendizado; a versão lida por último vale (nada é aplicado em cima de uma tela antiga).
    for (const ref of proposta.ativos) {
      const ativo = porRef.get(ref)
      if (!ativo) continue
      try {
        const r = await api!.classificarComAprendizado({ entidadeDefinitivaId: ativo.entidadeReferenciaId, versaoEsperada: ativo.versao, categoria: proposta.categoria, subcategoria: proposta.subcategoria })
        if (r.sucesso) feitos += 1
        else falhas += 1
      } catch {
        falhas += 1
      }
    }
    setResultado((r) => ({
      ...r,
      [indice]: falhas === 0 ? `${feitos} ${feitos === 1 ? 'ativo classificado' : 'ativos classificados'}. A decisão vale também para os próximos registros desses ativos.` : `${feitos} classificados; ${falhas} não puderam ser salvos (a tela mudou). Confira a lista e tente de novo.`
    }))
    setConfirmando(null)
    avisarPendenciasMudaram()
    await carregar()
  }

  const linha = (a: AtivoSemClassificacaoIpc) => (
    <li className="pend-linha" key={a.ref} data-testid={`fila-ativo-${a.ref}`}>
      <span className="pend-linha__evidencia">
        <strong>{a.rotulo}</strong>
        {a.descricao ? ` — ${a.descricao}` : ''} · {a.fontes.join(' + ')} · {a.ocorrencias} {a.ocorrencias === 1 ? 'registro' : 'registros'} · último valor {mascarar(formatarMoedaExibicao(a.valorReferencia))}
      </span>
      <ClassificacaoPatrimonialEditor
        entidadeDefinitivaId={a.entidadeReferenciaId}
        categoria={null}
        subcategoria={null}
        versao={a.versao}
        taxonomia={taxonomia}
        onAtualizado={() => {
          avisarPendenciasMudaram()
          void carregar() // a decisão vale para o ativo inteiro (todas as ocorrências): a fila é relida
        }}
      />
    </li>
  )

  return (
    <section className="pend-secao" data-testid="fila-sem-classificacao" aria-label="Ativos sem classificação">
      <header className="pend-secao__cab">
        <h2>Ativos sem classificação</h2>
        <span className="pend-secao__origem">Patrimônio</span>
      </header>
      <p className="pend-decisao__resumo" data-testid="fila-sem-classificacao-explicacao">
        {dados.ativos.length} {dados.ativos.length === 1 ? 'ativo' : 'ativos'} sem categoria. Cada decisão vale para o ativo inteiro (todos os meses, titulares e fontes) e fica registrada para os próximos
        documentos. Enquanto isso, o valor aparece em “Sem classificação identificada”, nunca é estimado.
      </p>

      {dados.propostas.map((p, i) => (
        <div className="pend-decisao" key={`${p.categoria}-${p.subcategoria}-${i}`} data-testid={`fila-proposta-${i}`}>
          <h3>
            Classificar {p.ativos.length} {p.ativos.length === 1 ? 'fundo' : 'fundos'} como {p.categoria} / {p.subcategoria}?
          </h3>
          <p className="pend-dica">{p.evidencia}</p>
          <p className="pend-dica">{p.ativos.map((ref) => porRef.get(ref)?.rotulo).filter(Boolean).join(', ')}</p>
          <div className="pend-linha__acao">
            <button type="button" className="botao-primario" data-testid={`fila-proposta-${i}-confirmar`} disabled={confirmando !== null} onClick={() => void confirmar(i)}>
              Confirmar para os {p.ativos.length}
            </button>
          </div>
          {resultado[i] ? <p className="pend-dica" data-testid={`fila-proposta-${i}-resultado`}>{resultado[i]}</p> : null}
        </div>
      ))}

      <ul className="pend-linhas" data-testid="fila-sem-classificacao-lista">
        {dados.ativos.filter((a) => !emProposta.has(a.ref)).map(linha)}
      </ul>
      {emProposta.size > 0 && (
        <details data-testid="fila-sem-classificacao-propostos">
          <summary>Ver cada ativo com proposta ({emProposta.size}) — classificar um a um</summary>
          <ul className="pend-linhas">{dados.ativos.filter((a) => emProposta.has(a.ref)).map(linha)}</ul>
        </details>
      )}
    </section>
  )
}
