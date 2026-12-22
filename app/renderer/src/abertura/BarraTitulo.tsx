import './barra-titulo.css'

/**
 * Faixa superior da janela. Com `titleBarStyle: 'hidden'` + `titleBarOverlay` o Electron mantém os botões NATIVOS do Windows
 * (minimizar/maximizar/fechar), pintados à direita por cima desta faixa; o renderer só reserva a altura (`--altura-barra-titulo`, a mesma do processo
 * principal) e a torna arrastável. É a ÚNICA barra de título (não há outra nem botões recriados): ícone + nome à esquerda, nada interativo.
 * A região arrastável cobre só esta faixa — nenhum botão/campo da interface fica dentro dela.
 */
export function BarraTitulo() {
  return (
    <div className="barra-titulo" data-testid="barra-titulo" aria-hidden="true">
      <span className="barra-titulo__icone" />
      <span className="barra-titulo__nome">Aureon Finance</span>
    </div>
  )
}
