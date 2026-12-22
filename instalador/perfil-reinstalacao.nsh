; Aureon Finance — reinstalação × atualização.
;
; O desinstalador do electron-builder NÃO remove os dados do usuário (correto: uma atualização roda o desinstalador antigo e precisa preservá-los).
; Por isso, a diferença entre ATUALIZAR e REINSTALAR é decidida aqui, no início do instalador, ANTES de qualquer arquivo ser instalado:
;
;  - há uma instalação registrada (chave de desinstalação no registro) → é ATUALIZAÇÃO: nada é tocado, o perfil continua;
;  - não há instalação registrada, mas há perfil de uma instalação anterior → é REINSTALAÇÃO (ou instalação depois de desinstalar):
;    as pastas do perfil são RENOMEADAS (nunca apagadas nem copiadas pela metade) para `<pasta>.anterior-AAAAMMDD-HHMMSS`, ao lado da original,
;    e o Aureon abre com um perfil novo e vazio;
;  - não há nada → primeira instalação: nada a fazer.
;
; Se uma das pastas não puder ser renomeada (arquivo em uso), a outra volta ao nome original e a instalação é CANCELADA sem instalar nada:
; nunca fica meio perfil guardado e meio herdado.
;
; Nomes iguais aos do aplicativo (conferidos por tests/unit/instalador/perfil-reinstalacao-nsh.test.ts):
;  - dados:    %APPDATA%\aureon-finance-portfolio            (app/persistence/db-path.ts, nome do app)
;  - segredos: %LOCALAPPDATA%\AureonFinancePortfolio        (app/secrets/caminhos-segredos.ts, PASTA_SEGREDOS_PRODUCAO: PIN, credenciais, identidades)

!include "FileFunc.nsh"

!define /ifndef AUREON_PASTA_DADOS "aureon-finance-portfolio"
!define /ifndef AUREON_PASTA_SEGREDOS "AureonFinancePortfolio"
!define AUREON_SUFIXO_ANTERIOR ".anterior-"

!macro customInit
  Var /GLOBAL aureonRegistrada
  Var /GLOBAL aureonCarimbo
  Var /GLOBAL aureonDestinoDados
  Var /GLOBAL aureonDestinoSegredos
  Var /GLOBAL aureonMovidoDados
  Var /GLOBAL aureonMovidoSegredos

  ; 1) Há instalação registrada? Usuário atual e máquina, nas duas chaves que o electron-builder usa.
  StrCpy $aureonRegistrada "0"
  ReadRegStr $R0 HKCU "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
  ${If} $R0 != ""
    StrCpy $aureonRegistrada "1"
  ${EndIf}
  ReadRegStr $R0 HKLM "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
  ${If} $R0 != ""
    StrCpy $aureonRegistrada "1"
  ${EndIf}
  !ifdef UNINSTALL_REGISTRY_KEY_2
    ReadRegStr $R0 HKCU "${UNINSTALL_REGISTRY_KEY_2}" "UninstallString"
    ${If} $R0 != ""
      StrCpy $aureonRegistrada "1"
    ${EndIf}
    ReadRegStr $R0 HKLM "${UNINSTALL_REGISTRY_KEY_2}" "UninstallString"
    ${If} $R0 != ""
      StrCpy $aureonRegistrada "1"
    ${EndIf}
  !endif

  ${If} $aureonRegistrada == "1"
    DetailPrint "Aureon: instalação existente encontrada; atualização preserva o perfil."
  ${Else}
    ; 2) Sem instalação registrada: o perfil que estiver no disco é de uma instalação desinstalada. Guardar por RENOMEAÇÃO.
    ;    O Electron sempre usa as pastas do usuário atual.
    SetShellVarContext current
    StrCpy $aureonMovidoDados "0"
    StrCpy $aureonMovidoSegredos "0"

    ${If} ${FileExists} "$APPDATA\${AUREON_PASTA_DADOS}\*.*"
    ${OrIf} ${FileExists} "$LOCALAPPDATA\${AUREON_PASTA_SEGREDOS}\*.*"
      ${GetTime} "" "L" $0 $1 $2 $3 $4 $5 $6
      ; dois dígitos em cada campo (o GetTime não completa a hora): AAAAMMDD-HHMMSS
      IntFmt $0 "%02d" $0
      IntFmt $1 "%02d" $1
      IntFmt $4 "%02d" $4
      IntFmt $5 "%02d" $5
      IntFmt $6 "%02d" $6
      StrCpy $aureonCarimbo "$2$1$0-$4$5$6"
      ; nome livre nas duas raízes (nunca sobrescreve uma guarda anterior)
      StrCpy $R1 ""
      StrCpy $R2 1
      aureonProcurarNome:
        StrCpy $aureonDestinoDados "$APPDATA\${AUREON_PASTA_DADOS}${AUREON_SUFIXO_ANTERIOR}$aureonCarimbo$R1"
        StrCpy $aureonDestinoSegredos "$LOCALAPPDATA\${AUREON_PASTA_SEGREDOS}${AUREON_SUFIXO_ANTERIOR}$aureonCarimbo$R1"
        ${If} ${FileExists} "$aureonDestinoDados\*.*"
        ${OrIf} ${FileExists} "$aureonDestinoSegredos\*.*"
          IntOp $R2 $R2 + 1
          StrCpy $R1 "-$R2"
          Goto aureonProcurarNome
        ${EndIf}

      ClearErrors
      ${If} ${FileExists} "$APPDATA\${AUREON_PASTA_DADOS}\*.*"
        Rename "$APPDATA\${AUREON_PASTA_DADOS}" "$aureonDestinoDados"
        ${If} ${Errors}
          Goto aureonFalhou
        ${EndIf}
        StrCpy $aureonMovidoDados "1"
      ${EndIf}
      ${If} ${FileExists} "$LOCALAPPDATA\${AUREON_PASTA_SEGREDOS}\*.*"
        Rename "$LOCALAPPDATA\${AUREON_PASTA_SEGREDOS}" "$aureonDestinoSegredos"
        ${If} ${Errors}
          Goto aureonFalhou
        ${EndIf}
        StrCpy $aureonMovidoSegredos "1"
      ${EndIf}
      DetailPrint "Aureon: reinstalação; perfil anterior guardado em $aureonDestinoDados e $aureonDestinoSegredos."
      Goto aureonFim

      aureonFalhou:
        ; desfaz o que já foi renomeado: o perfil fica exatamente como estava, e nada foi instalado
        ClearErrors
        ${If} $aureonMovidoDados == "1"
          Rename "$aureonDestinoDados" "$APPDATA\${AUREON_PASTA_DADOS}"
        ${EndIf}
        ${If} $aureonMovidoSegredos == "1"
          Rename "$aureonDestinoSegredos" "$LOCALAPPDATA\${AUREON_PASTA_SEGREDOS}"
        ${EndIf}
        MessageBox MB_OK|MB_ICONEXCLAMATION "O Aureon Finance encontrou os dados de uma instalação anterior e precisa guardá-los antes de instalar, mas os arquivos estão em uso.$\r$\n$\r$\nNada foi apagado nem instalado. Feche o Aureon Finance e outros programas que possam estar usando esses arquivos e execute o instalador novamente." /SD IDOK
        SetErrorLevel 3
        Quit
      aureonFim:
    ${EndIf}
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
  ${EndIf}
!macroend
