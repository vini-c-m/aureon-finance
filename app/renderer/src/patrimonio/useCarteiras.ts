import { useCallback, useEffect, useState } from 'react'
import type { ListagemCarteirasIpc } from '../../../application/ipc-contract'
import { montarChaveAtivoDeclarado } from '../../../domain/chave-ativo-declarado'

/**
 * Carteiras do usuário e declarações por ativo. Falha de leitura vira `erro` (nunca "nenhuma carteira"). A tela de Patrimônio lê uma
 * vez e recarrega depois de cada ação; nenhum cálculo acontece aqui.
 */
export function useCarteiras() {
  const [lista, setLista] = useState<ListagemCarteirasIpc | null>(null)
  const [erro, setErro] = useState(false)
  const recarregar = useCallback(async () => {
    try {
      setLista(await window.aureon.carteiras.listar())
      setErro(false)
    } catch {
      setErro(true)
    }
  }, [])
  useEffect(() => {
    void recarregar()
  }, [recarregar])
  return { lista, erro, recarregar }
}

/**
 * Identificação do ativo nas declarações do usuário: fonte (formato de origem) + titular provado + código de negociação (ou nome).
 * O código sozinho misturaria posições distintas — o mesmo papel em BTG e XP, ou em dois titulares da XP — numa só declaração.
 * Fonte e titular vêm do backend; ausência vira marcador explícito, nunca é preenchida por suposição.
 */
export const chaveAtivoDeclarado = (p: { fonte?: 'BTG' | 'XP' | 'Ativos'; titular: string | null; codigoAtivo: string | null; ativo: string }) => montarChaveAtivoDeclarado(p)

/** Escopo legível da declaração, exibido junto do formulário. */
export const escopoAtivoDeclarado = (p: { fonte?: 'BTG' | 'XP' | 'Ativos'; titular: string | null }) =>
  `${p.fonte ?? 'fonte não identificada'}${p.titular ? ` · ${p.titular}` : ' · sem titular comprovado'}`

export const formatarPercentualDeclarado = (n: number) => `${n.toFixed(2).replace('.', ',')}%`
