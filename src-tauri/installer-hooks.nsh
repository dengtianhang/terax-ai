; "Open in Terax" shell verbs for folders, folder backgrounds, and drives.
; HKCU matches installer currentUser scope. %V = clicked path.
; NoWorkingDirectory keeps Explorer from overriding %V (System32 on Drive).

!define TERAX_APP_PATH_KEY "Software\Microsoft\Windows\CurrentVersion\App Paths\terax.exe"

Var TeraxDesktopLink

; Explorer can resolve the address-bar command through a Terax shortcut.
Function TeraxPreserveCallerDirectory
  Exch $R0
  Push $0
  Push $1
  Push $2
  Push $3
  !insertmacro IsShortcutTarget "$R0" "$INSTDIR\terax.exe"
  Pop $3
  ${If} $3 = 1
    !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
    ${If} $0 P<> 0
      ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
      ${If} $1 P<> 0
        ${IPersistFile::Load} $1 '("$R0", ${STGM_READWRITE}).r2'
        ${If} $2 = 0
          ${IShellLink::SetWorkingDirectory} $0 '("").r2'
          ${If} $2 = 0
            ${IPersistFile::Save} $1 '("$R0",1)'
          ${EndIf}
        ${EndIf}
        ${IUnknown::Release} $1 ""
      ${EndIf}
      ${IUnknown::Release} $0 ""
    ${EndIf}
  ${EndIf}
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  Pop $R0
FunctionEnd

; The optional desktop shortcut is created on the finish page.
Function .onGUIEnd
  ${If} $TeraxDesktopLink != ""
    Push $TeraxDesktopLink
    Call TeraxPreserveCallerDirectory
  ${EndIf}
FunctionEnd

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "${TERAX_APP_PATH_KEY}" "" "$INSTDIR\terax.exe"

  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenInTerax" "" "Open in Terax"
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenInTerax" "Icon" '"$INSTDIR\terax.exe",0'
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenInTerax" "NoWorkingDirectory" ""
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenInTerax\command" "" '"$INSTDIR\terax.exe" "%V"'

  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenInTerax" "" "Open in Terax"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenInTerax" "Icon" '"$INSTDIR\terax.exe",0'
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenInTerax" "NoWorkingDirectory" ""
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenInTerax\command" "" '"$INSTDIR\terax.exe" "%V"'

  WriteRegStr HKCU "Software\Classes\Drive\shell\OpenInTerax" "" "Open in Terax"
  WriteRegStr HKCU "Software\Classes\Drive\shell\OpenInTerax" "Icon" '"$INSTDIR\terax.exe",0'
  WriteRegStr HKCU "Software\Classes\Drive\shell\OpenInTerax" "NoWorkingDirectory" ""
  WriteRegStr HKCU "Software\Classes\Drive\shell\OpenInTerax\command" "" '"$INSTDIR\terax.exe" "%V"'

  Push "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  Call TeraxPreserveCallerDirectory
  ${If} $AppStartMenuFolder != ""
    Push "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
    Call TeraxPreserveCallerDirectory
  ${EndIf}
  StrCpy $TeraxDesktopLink "$DESKTOP\${PRODUCTNAME}.lnk"
  Push $TeraxDesktopLink
  Call TeraxPreserveCallerDirectory
  !insertmacro UPDATEFILEASSOC
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ReadRegStr $0 HKCU "${TERAX_APP_PATH_KEY}" ""
  ${If} $0 == "$INSTDIR\terax.exe"
    DeleteRegValue HKCU "${TERAX_APP_PATH_KEY}" ""
    DeleteRegKey /ifempty HKCU "${TERAX_APP_PATH_KEY}"
  ${EndIf}

  DeleteRegKey HKCU "Software\Classes\Directory\shell\OpenInTerax"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\OpenInTerax"
  DeleteRegKey HKCU "Software\Classes\Drive\shell\OpenInTerax"

  !insertmacro UPDATEFILEASSOC
!macroend
