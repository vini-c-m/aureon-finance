import { useMemo, useState } from 'react'
import type { TaxonomiaEntradaIpc } from '../../../application/ipc-contract'

/**
 * Classificação manual de Posição patrimonial, COM aprendizado — componente PRÓPRIO, nunca uma
 * extensão de `ClassificacaoEditor` (que chama `classificacao:corrigir`,
 * sem aprendizado, e continua exclusivo de `carteira` nesta tela). Só
 * consome `window.aureon.patrimonio.classificarComAprendizado`, que por
 * sua vez chama o orquestrador `corrigirClassificacaoPatrimonialComAprendizado`
 * — nenhuma regra de identidade/aprendizado é replicada aqui. Categoria e
 * Subcategoria são sempre selects fechados sobre a taxonomia patrimonial
 * já carregada (nunca texto livre, nunca combinação fora da taxonomia).
 * Nenhum conceito técnico interno de identidade/aprendizado/concorrência
 * otimista chega à cópia visível.
 */
export function ClassificacaoPatrimonialEditor(props: {
  entidadeDefinitivaId: number
  categoria: string | null
  subcategoria: string | null
  origem?: 'manual' | 'regra' | null
  /** A classificação vigente foi REAPLICADA por regra aprendida (selo "Aprendido da sua decisão anterior"), distinta da digitada nesta posição. */
  aprendidaDeDecisaoAnterior?: boolean
  versao: number
  taxonomia: readonly TaxonomiaEntradaIpc[]
  onAtualizado: (novo: { categoria: string | null; subcategoria: string | null; versao: number; origem: 'manual' | 'regra' | null; aprendidaDeDecisaoAnterior?: boolean }) => void
}) {
  const { entidadeDefinitivaId, categoria, subcategoria, origem, aprendidaDeDecisaoAnterior = false, versao, taxonomia, onAtualizado } = props
  const [aberto, setAberto] = useState(false)
  const [categoriaSelecionada, setCategoriaSelecionada] = useState('')
  const [subcategoriaSelecionada, setSubcategoriaSelecionada] = useState('')
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [conflito, setConflito] = useState(false)
  const [mensagemSucesso, setMensagemSucesso] = useState<string | null>(null)
  const [versaoAtual, setVersaoAtual] = useState(versao)

  const categoriasDisponiveis = useMemo(() => [...new Set(taxonomia.map((t) => t.categoria))].sort(), [taxonomia])
  const subcategoriasDisponiveis = useMemo(
    () => taxonomia.filter((t) => t.categoria === categoriaSelecionada).map((t) => t.subcategoria).sort(),
    [taxonomia, categoriaSelecionada]
  )

  function abrir() {
    setCategoriaSelecionada(categoria ?? '')
    setSubcategoriaSelecionada(subcategoria ?? '')
    setVersaoAtual(versao)
    setErro(null)
    setConflito(false)
    setMensagemSucesso(null)
    setAberto(true)
  }

  function fechar() {
    setAberto(false)
    setErro(null)
    setConflito(false)
  }

  function escolherCategoria(novaCategoria: string) {
    setCategoriaSelecionada(novaCategoria)
    // Categoria escolhida filtra Subcategoria — uma subcategoria da categoria anterior nunca
    // permanece selecionada com uma categoria nova (combinação inválida nunca fica montada).
    const aindaValida = taxonomia.some((t) => t.categoria === novaCategoria && t.subcategoria === subcategoriaSelecionada)
    if (!aindaValida) setSubcategoriaSelecionada('')
  }

  async function recarregar() {
    const atual = await window.aureon.classificacao.obter(entidadeDefinitivaId)
    onAtualizado({ categoria: atual.categoria, subcategoria: atual.subcategoria, versao: atual.versao, origem: (atual.origem ?? null) as 'manual' | 'regra' | null, aprendidaDeDecisaoAnterior: atual.aprendidaDeDecisaoAnterior === true })
    setCategoriaSelecionada(atual.categoria ?? '')
    setSubcategoriaSelecionada(atual.subcategoria ?? '')
    setVersaoAtual(atual.versao)
    setConflito(false)
    setErro(null)
  }

  async function salvar() {
    if (!categoriaSelecionada || !subcategoriaSelecionada) return
    setSalvando(true)
    setErro(null)
    setConflito(false)
    try {
      const resultado = await window.aureon.patrimonio.classificarComAprendizado({
        entidadeDefinitivaId,
        versaoEsperada: versaoAtual,
        categoria: categoriaSelecionada,
        subcategoria: subcategoriaSelecionada
      })
      if (!resultado.sucesso) {
        if (resultado.motivo === 'conflito_versao') setConflito(true)
        setErro(resultado.mensagem)
        return
      }
      // Só reflete a mudança DEPOIS da confirmação real do backend — nunca otimista.
      onAtualizado({ categoria: categoriaSelecionada, subcategoria: subcategoriaSelecionada, versao: resultado.versao, origem: 'manual', aprendidaDeDecisaoAnterior: false })
      setAberto(false)
      const outras = resultado.propagadas ?? 0
      setMensagemSucesso(
        outras > 0
          ? `Classificação atualizada. A mesma correção foi aplicada a ${outras} ${outras === 1 ? 'outra posição' : 'outras posições'} deste ativo que estavam sem classificação, e será usada nos próximos registros semelhantes.`
          : 'Classificação atualizada. O sistema usará essa correção em próximos registros semelhantes.'
      )
    } catch {
      setErro('Não foi possível salvar esta classificação. Tente novamente.')
    } finally {
      setSalvando(false)
    }
  }

  if (!aberto) {
    return (
      <span className="classificacao-acoes classificacao-patrimonial-acoes">
        {origem === 'manual' && aprendidaDeDecisaoAnterior && (
          <span className="badge badge--automatico" data-testid={`classificacao-patrimonial-origem-aprendida-${entidadeDefinitivaId}`}>
            Aprendido da sua decisão anterior
          </span>
        )}
        {origem === 'manual' && !aprendidaDeDecisaoAnterior && (
          <span className="badge badge--automatico" data-testid={`classificacao-patrimonial-origem-manual-${entidadeDefinitivaId}`}>
            Classificado manualmente
          </span>
        )}
        <button
          type="button"
          className="botao-secundario"
          data-testid={`classificacao-patrimonial-editar-${entidadeDefinitivaId}`}
          onClick={abrir}
        >
          {categoria ? 'Corrigir classificação' : 'Classificar'}
        </button>
        {mensagemSucesso && (
          <span className="classificacao-patrimonial-sucesso" data-testid={`classificacao-patrimonial-sucesso-${entidadeDefinitivaId}`}>
            {mensagemSucesso}
          </span>
        )}
      </span>
    )
  }

  return (
    <div className="classificacao-form classificacao-patrimonial-form" data-testid={`classificacao-patrimonial-form-${entidadeDefinitivaId}`} data-navegacao-rapida-bloqueada="true">
      <div className="classificacao-form__campo">
        <label htmlFor={`classificacao-patrimonial-categoria-${entidadeDefinitivaId}`}>Categoria</label>
        <select
          id={`classificacao-patrimonial-categoria-${entidadeDefinitivaId}`}
          data-testid={`classificacao-patrimonial-categoria-${entidadeDefinitivaId}`}
          value={categoriaSelecionada}
          onChange={(evento) => escolherCategoria(evento.target.value)}
        >
          <option value="">Selecione…</option>
          {categoriasDisponiveis.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>
      <div className="classificacao-form__campo">
        <label htmlFor={`classificacao-patrimonial-subcategoria-${entidadeDefinitivaId}`}>Subcategoria</label>
        <select
          id={`classificacao-patrimonial-subcategoria-${entidadeDefinitivaId}`}
          data-testid={`classificacao-patrimonial-subcategoria-${entidadeDefinitivaId}`}
          value={subcategoriaSelecionada}
          onChange={(evento) => setSubcategoriaSelecionada(evento.target.value)}
          disabled={!categoriaSelecionada}
        >
          <option value="">{categoriaSelecionada ? 'Selecione…' : 'Escolha a categoria primeiro'}</option>
          {subcategoriasDisponiveis.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>

      {erro && (
        <div className="classificacao-form__erro" data-testid={`classificacao-patrimonial-erro-${entidadeDefinitivaId}`}>
          <span>{erro}</span>
          {conflito && (
            <button
              type="button"
              className="botao-link"
              data-testid={`classificacao-patrimonial-recarregar-${entidadeDefinitivaId}`}
              onClick={() => void recarregar()}
            >
              Atualizar dados
            </button>
          )}
        </div>
      )}

      <div className="classificacao-form__acoes">
        <button
          type="button"
          className="botao-primario"
          data-testid={`classificacao-patrimonial-salvar-${entidadeDefinitivaId}`}
          disabled={salvando || !categoriaSelecionada || !subcategoriaSelecionada}
          onClick={() => void salvar()}
        >
          {salvando ? 'Salvando…' : 'Salvar'}
        </button>
        <button type="button" className="botao-secundario" data-testid={`classificacao-patrimonial-cancelar-${entidadeDefinitivaId}`} onClick={fechar}>
          Cancelar
        </button>
      </div>
    </div>
  )
}
