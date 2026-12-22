import { useState } from 'react'
import type { PeriodoIpc } from '../../../application/ipc-contract'
import { MESES_COMPLETOS } from '../format'

/**
 * Ano/Mês para declarar competência documental (
 * — decisão explícita do usuário: "o sistema deve perguntar/permitir
 * escolher o mês ao importar"). Dois `<select>` nativos, mesmo padrão já
 * usado em Movimentações/Classificação. Nunca pré-preenchido a partir do
 * nome do arquivo sozinho: o seletor pode vir com um
 * mês SUGERIDO pelo nome, que só é gravado quando a pessoa clica em confirmar.
 */
export function SeletorAnoMesDeclarar({ onConfirmar, desabilitado, sugestao }: { onConfirmar: (periodo: PeriodoIpc) => void; desabilitado?: boolean; sugestao?: PeriodoIpc }) {
  const anoAtual = new Date().getFullYear()
  // `null` = a pessoa não mexeu: o seletor mostra a sugestão, quando houver.
  const [anoEscolhido, setAno] = useState<number | '' | null>(null)
  const [mesEscolhido, setMes] = useState<number | '' | null>(null)
  const ano = anoEscolhido ?? sugestao?.ano ?? ''
  const mes = mesEscolhido ?? sugestao?.mes ?? ''
  const anos = [...new Set([anoAtual - 2, anoAtual - 1, anoAtual, anoAtual + 1, ...(sugestao ? [sugestao.ano] : [])])].sort()

  return (
    <div className="resumo-carteira__declarar-competencia-form" data-navegacao-rapida-bloqueada={(anoEscolhido ?? '') !== '' || (mesEscolhido ?? '') !== ''}>
      <select aria-label="Ano do documento" value={ano} disabled={desabilitado} onChange={(e) => setAno(e.target.value === '' ? '' : Number(e.target.value))}>
        <option value="">Ano…</option>
        {anos.map((a) => (
          <option key={a} value={a}>
            {a}
          </option>
        ))}
      </select>
      <select aria-label="Mês do documento" value={mes} disabled={desabilitado} onChange={(e) => setMes(e.target.value === '' ? '' : Number(e.target.value))}>
        <option value="">Mês…</option>
        {MESES_COMPLETOS.map((nome, indice) => (
          <option key={nome} value={indice + 1}>
            {nome}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="botao-secundario"
        disabled={desabilitado || ano === '' || mes === ''}
        onClick={() => ano !== '' && mes !== '' && onConfirmar({ ano, mes })}
      >
        Confirmar mês
      </button>
      {sugestao && anoEscolhido === null && mesEscolhido === null && <span className="patrimonio__nota-compacta" data-testid="competencia-sugestao">Sugerido pelo nome do arquivo — confira antes de confirmar.</span>}
    </div>
  )
}

/**
 * Declaração inline reutilizável — usada logo após o upload
 * (`AdicionarDocumentos.tsx`) e na lista de "Competência não informada"
 * (`ResumoCarteira.tsx`). `versaoEsperada` é sempre `0` nos dois casos
 * (documento recém-processado ou nunca declarado antes) — correção de uma
 * competência JÁ declarada é sempre feita a partir de `versaoEsperada` real,
 * lida do backend, nunca hardcoded.
 */
export function DeclararCompetenciaInline({
  documentoFisicoId,
  versaoEsperada,
  contexto,
  sugestao,
  onDeclarado
}: {
  sugestao?: PeriodoIpc
  documentoFisicoId: string
  versaoEsperada: number
  /** Texto de contexto (ex.: nome do arquivo) — nunca usado para decidir o valor, só exibido ao lado do seletor. */
  contexto?: string
  /** Chamado só depois da gravação confirmada; recebe o mês gravado (quem não precisa dele pode ignorar). */
  onDeclarado: (periodo: PeriodoIpc) => void
}) {
  const [enviando, setEnviando] = useState(false)
  const [erro, setErro] = useState(false)

  async function declarar(periodo: PeriodoIpc) {
    setEnviando(true)
    setErro(false)
    try {
      const resultado = await window.aureon.patrimonio.declararCompetencia({ documentoFisicoId, versaoEsperada, periodo })
      if (!resultado.sucesso) {
        setErro(true)
        return
      }
      onDeclarado(periodo)
    } catch {
      setErro(true)
    } finally {
      setEnviando(false)
    }
  }

  return (
    <div className="resumo-carteira__declarar-competencia" data-testid={`declarar-competencia-${documentoFisicoId}`} data-navegacao-rapida-bloqueada={enviando}>
      {contexto && <span className="patrimonio__nota-compacta">{contexto} — este documento se refere a qual mês?</span>}
      <SeletorAnoMesDeclarar onConfirmar={declarar} desabilitado={enviando} sugestao={sugestao} />
      {erro && <span className="home__nota">Não foi possível salvar — tente novamente.</span>}
    </div>
  )
}
