import type { ExperienceDefinition, NavegacaoPayload } from '../experiences'
import { CartaoAviso, ICONE_ESCUDO } from './CartaoAviso'

type Navegar = (id: ExperienceDefinition['id'], payload?: NavegacaoPayload) => void

/**
 * Avisos flutuantes do Aureon: UMA vaga só, no canto inferior direito, hoje com o convite do PIN. Só apresentação: nenhum botão importa, grava ou decide nada.
 * Enquanto houver um aviso imersivo na vez, o do PIN espera e volta depois (nunca dois avisos).
 * Fica dentro do conteúdo (abaixo das gavetas e dos diálogos), nunca por cima da tela de bloqueio: o App só existe depois do desbloqueio.
 */
export function AvisosFlutuantes({ navegar, habilitado, avisoPin, ocupado = false }: { navegar: Navegar; habilitado: boolean; avisoPin?: { aberto: boolean; dispensar: () => void }; ocupado?: boolean }) {
  if (!habilitado) return null
  return (
    <div className="avisos-vaga" aria-live="polite" data-testid="avisos-vaga">
      {!ocupado && avisoPin?.aberto && (
        <CartaoAviso
          id="pin"
          icone={ICONE_ESCUDO}
          tom="verde"
          titulo="Proteja suas informações"
          aoFechar={avisoPin.dispensar}
          acoes={[
            { id: 'fechar', rotulo: 'Fechar', estilo: 'texto' },
            { id: 'depois', rotulo: 'Cadastrar depois', estilo: 'secundario' },
            { id: 'agora', rotulo: 'Cadastrar PIN', estilo: 'primario', aoEscolher: () => navegar('configuracoes', { secaoConfiguracoes: 'seguranca' }) }
          ]}
        >
          <p>Cadastre um PIN para restringir o acesso à interface do Aureon.</p>
        </CartaoAviso>
      )}
    </div>
  )
}
