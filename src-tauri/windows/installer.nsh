; Registers the app as an email app, so it can open mailto: links and shows
; in Settings > Apps > Default apps (src/mail_handler.rs). Per user, as the
; installer installs per user (to %LOCALAPPDATA%\<product name>). Windows
; doesn't let an app make itself the default: the owner picks it there.
; Tauri runs these macros around its own install and uninstall steps
; (bundle > windows > nsis > installerHooks in tauri.windows.conf.json).
; PRODUCTNAME and MAINBINARYNAME are Tauri's, from tauri.conf.json (which
; a test keeps in step with brand.json); the ProgID matches
; mail_handler::prog_id.

!macro NSIS_HOOK_POSTINSTALL
  ; What a mailto: link runs: this copy, with the link as its argument.
  WriteRegStr HKCU "Software\Classes\${MAINBINARYNAME}.mailto" "" "${PRODUCTNAME} email link"
  WriteRegStr HKCU "Software\Classes\${MAINBINARYNAME}.mailto\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\${MAINBINARYNAME}.mailto\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  ; The Default apps entry: the app, and the links it can open.
  WriteRegStr HKCU "Software\${PRODUCTNAME}\Capabilities" "ApplicationName" "${PRODUCTNAME}"
  WriteRegStr HKCU "Software\${PRODUCTNAME}\Capabilities" "ApplicationDescription" "A keyboard-first Gmail client."
  WriteRegStr HKCU "Software\${PRODUCTNAME}\Capabilities\URLAssociations" "mailto" "${MAINBINARYNAME}.mailto"
  WriteRegStr HKCU "Software\RegisteredApplications" "${PRODUCTNAME}" "Software\${PRODUCTNAME}\Capabilities"
  ; Tells Explorer the associations changed.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ; How to uninstall without a window. Tauri writes only UninstallString,
  ; so winget (and other package managers) ran the interactive uninstaller.
  ; /S keeps the app's data: it goes only with /DELETEAPPDATA (see
  ; DELETE_SAVED_CREDENTIALS below). UNINSTKEY and
  ; SHCTX are Tauri's (the key and root its UninstallString uses), and its
  ; uninstaller deletes that whole key, this value with it.
  WriteRegStr SHCTX "${UNINSTKEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
!macroend

; Deletes what the app keeps in Windows Credential Manager: the sign-ins,
; mail servers' passwords, the license key and the mail cache's key. The
; `keyring` crate names an entry "<key>.<service>", and the service is the
; bundle ID (auth/tokens.rs, where a test checks the name), so these are the
; generic credentials whose names end in ".${BUNDLEID}". Windows can only
; search by how a name starts, so this goes through all of the user's.
; Best effort: an entry that can't be read or deleted is left.
!macro DELETE_SAVED_CREDENTIALS
  StrLen $R0 ".${BUNDLEID}"
  ; An output alone is ".r0". "0 .r0" would drop it: the dot skips a slot, and
  ; after the input 0 that slot is the output's.
  System::Call 'advapi32::CredEnumerateW(p 0, i 0, *i .r0, *p .r1) i .r2'
  ${If} $2 <> 0
    ${If} $0 > 0
      IntOp $0 $0 - 1
      ${ForEach} $3 0 $0 + 1
        IntOp $4 $3 * ${NSIS_PTR_SIZE}
        IntPtrOp $4 $1 + $4
        System::Call '*$4(p .r5)'
        ; CREDENTIALW starts with Flags, Type and TargetName.
        System::Call '*$5(i, i .r6, w .r7)'
        StrCpy $8 $7 "" -$R0
        ${If} $6 = 1 ; CRED_TYPE_GENERIC
        ${AndIf} $8 == ".${BUNDLEID}"
          System::Call 'advapi32::CredDeleteW(w r7, i 1, i 0)'
        ${EndIf}
      ${Next}
    ${EndIf}
    System::Call 'advapi32::CredFree(p r1)'
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; The same condition as Tauri's own step, which deletes the app's folders
  ; just before this: the check box or /DELETEAPPDATA, and never an update.
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    !insertmacro DELETE_SAVED_CREDENTIALS
  ${EndIf}
  DeleteRegKey HKCU "Software\Classes\${MAINBINARYNAME}.mailto"
  DeleteRegKey HKCU "Software\${PRODUCTNAME}"
  DeleteRegValue HKCU "Software\RegisteredApplications" "${PRODUCTNAME}"
  ; Which part of the app a pressed notification reaches; the app writes it at
  ; every start (src/notifications.rs).
  DeleteRegKey HKCU "Software\Classes\AppUserModelId\${BUNDLEID}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
