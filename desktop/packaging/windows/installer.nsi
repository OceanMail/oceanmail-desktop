; OceanMail Desktop installer (Windows, per-user, no admin rights).
;
; Installs OceanMail's own Thunderbird copy, the mandatory extension and
; the OceanMail.exe launcher into %LOCALAPPDATA%\Programs\OceanMail Desktop.
; Registers only OceanMail-owned shortcuts and a per-user (HKCU) uninstall
; entry. Never touches a stock Thunderbird installation, its profiles,
; machine-wide policies or protocol handlers (Decision 0005). The OceanMail
; profile (%LOCALAPPDATA%\OceanMail\Desktop\Profile) holds mail and is kept
; on uninstall.
;
; makensis -DVERSION=x.y.z.build -DSTAGE=<dir> -DART=<dir> -DOUTFILE=<exe> installer.nsi
;
; ART holds the installer bitmaps build-windows.sh renders from
; windows/art/*.svg (sidebar.bmp 164x314, header.bmp 150x57). They are
; embedded in the installer only, not installed.

Unicode true
SetCompressor /SOLID lzma
RequestExecutionLevel user

!define APPNAME "OceanMail Desktop"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\OceanMailDesktop"
!define UNINSTALLER "Uninstall OceanMail Desktop.exe"
; Windows taskbar identity (#126 part 2). Gecko (widget/windows/WinTaskbar.cpp)
; takes its AppUserModelID from HKCU\Software\Mozilla\Thunderbird\TaskBarIDs,
; value name = the folder holding thunderbird.exe. The value is keyed by our
; install path only, so a stock Thunderbird elsewhere keeps its own ID. The
; shortcuts carry the same ID, so the running window should group with them
; (CI checks the value and shortcut property; grouping is not yet seen by eye).
!define AUMID "OceanMail.Desktop"
!define TASKBAR_KEY "Software\Mozilla\Thunderbird\TaskBarIDs"
; The value name must equal the folder GetModuleFileNameW reports for
; thunderbird.exe, so an install path given as an 8.3 short name or with
; ".." (/D=) is made full and long first; see TaskbarValueName.
Var TaskbarName

Name "${APPNAME}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\OceanMail Desktop"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"
BrandingText "OceanMail ${VERSION} (development preview)"

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!define MUI_ICON "${STAGE}\oceanmail.ico"
!define MUI_UNICON "${STAGE}\oceanmail.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ART}\sidebar.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${ART}\sidebar.bmp"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "${ART}\header.bmp"
!define MUI_HEADERIMAGE_UNBITMAP "${ART}\header.bmp"
!define MUI_COMPONENTSPAGE_NODESC
!define MUI_WELCOMEPAGE_TITLE "Install ${APPNAME}"
!define MUI_WELCOMEPAGE_TEXT "OceanMail Desktop is email for boats over HF radio, built on its own copy of Mozilla Thunderbird.$\r$\n$\r$\nIt runs side by side with any Thunderbird you already have and does not change it.$\r$\n$\r$\nThis is an experimental development preview. It is not distress equipment."
!define MUI_FINISHPAGE_RUN "$INSTDIR\OceanMail.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start OceanMail Desktop"
!define MUI_FINISHPAGE_TITLE "OceanMail Desktop is installed"
!define MUI_FINISHPAGE_TEXT "OceanMail Desktop has its own Start menu entry. Your mail and settings live in your OceanMail profile, which stays in place if you uninstall."
!define MUI_UNCONFIRMPAGE_TEXT_TOP "OceanMail Desktop will be removed from this computer. Your OceanMail profile (mail and settings) is kept; delete it yourself if you no longer need it. Any Thunderbird you installed separately is not affected."

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "${STAGE}\README.txt"
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

; Set System.AppUserModel.ID on an existing shortcut. NSIS has no built-in
; for this, so go through COM with the System plugin: IShellLinkW, load the
; .lnk via IPersistFile, set PKEY_AppUserModel_ID ({9F4C2855-...},5) as a
; VT_LPWSTR in its IPropertyStore, commit, save. Errors are reported in the
; install log; the shortcut itself still works without the ID.
!macro SetShortcutAUMID LNK
  Push "${LNK}"
  Call SetShortcutAUMID
!macroend

Function SetShortcutAUMID
  ; $R0 shortcut path, $0 HRESULT, $1 IShellLinkW, $2 IPersistFile,
  ; $3 IPropertyStore, $4 PROPERTYKEY, $5 PROPVARIANT, $6 result text
  Exch $R0
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  StrCpy $6 "failed"
  ; CLSID_ShellLink, IID_IShellLinkW
  System::Call 'ole32::CoCreateInstance(g "{00021401-0000-0000-C000-000000000046}", p 0, i 1, g "{000214F9-0000-0000-C000-000000000046}", *p .r1) i .r0'
  ${If} $0 = 0
    ; QueryInterface(IID_IPersistFile)
    System::Call '$1->0(g "{0000010B-0000-0000-C000-000000000046}", *p .r2) i .r0'
    ${If} $0 = 0
      ; IPersistFile::Load(path, STGM_READWRITE)
      System::Call '$2->5(w R0, i 2) i .r0'
      ${If} $0 = 0
        ; QueryInterface(IID_IPropertyStore)
        System::Call '$1->0(g "{886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99}", *p .r3) i .r0'
        ${If} $0 = 0
          ; PKEY_AppUserModel_ID = {9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}, 5
          System::Call '*(&g16 "{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}", i 5) p .r4'
          ; PROPVARIANT: vt = VT_LPWSTR (31) and reserved words, then pwszVal at offset 8
          System::Call '*(i 31, i 0, w "${AUMID}", p 0) p .r5'
          ; IPropertyStore::SetValue (6), then Commit (7)
          System::Call '$3->6(p r4, p r5) i .r0'
          ${If} $0 = 0
            System::Call '$3->7() i .r0'
          ${EndIf}
          ${If} $0 = 0
            ; IPersistFile::Save(NULL, TRUE): write back to the loaded file
            System::Call '$2->6(p 0, i 1) i .r0'
          ${EndIf}
          ${If} $0 = 0
            StrCpy $6 "ok"
          ${EndIf}
          System::Free $5
          System::Free $4
          System::Call '$3->2()'
        ${EndIf}
      ${EndIf}
      System::Call '$2->2()'
    ${EndIf}
    System::Call '$1->2()'
  ${EndIf}
  ${If} $6 != "ok"
    IntFmt $0 "0x%08X" $0
    StrCpy $6 "failed (HRESULT $0)"
  ${EndIf}
  DetailPrint "AppUserModelID ${AUMID} on $R0: $6"
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  Pop $R0
FunctionEnd

; Set $TaskbarName to "$INSTDIR\thunderbird" as a full, long path
; (GetFullPathNameW, then GetLongPathNameW). Keeps the input if a call fails.
; Uses $0 and $1. The folder must exist (call before removing it).
!macro TaskbarValueName
  StrCpy $TaskbarName "$INSTDIR\thunderbird"
  System::Call 'kernel32::GetFullPathNameW(w "$TaskbarName", i ${NSIS_MAX_STRLEN}, w .r0, p 0) i .r1'
  ${If} $1 > 0
  ${AndIf} $1 < ${NSIS_MAX_STRLEN}
    StrCpy $TaskbarName $0
  ${EndIf}
  System::Call 'kernel32::GetLongPathNameW(w "$TaskbarName", w .r0, i ${NSIS_MAX_STRLEN}) i .r1'
  ${If} $1 > 0
  ${AndIf} $1 < ${NSIS_MAX_STRLEN}
    StrCpy $TaskbarName $0
  ${EndIf}
!macroend

VIProductVersion "${VERSION}"
VIAddVersionKey "ProductName" "${APPNAME}"
VIAddVersionKey "FileDescription" "${APPNAME} installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "AGPL-3.0-only; Thunderbird MPL-2.0"

Section "OceanMail Desktop" SecMain
  SectionIn RO
  ; Upgrade: replace only OceanMail-owned payload directories.
  RMDir /r "$INSTDIR\thunderbird"
  RMDir /r "$INSTDIR\extension"
  RMDir /r "$INSTDIR\theme"
  SetOutPath "$INSTDIR"
  File /r "${STAGE}\*"
  WriteUninstaller "$INSTDIR\${UNINSTALLER}"

  CreateShortCut "$SMPROGRAMS\${APPNAME}.lnk" "$INSTDIR\OceanMail.exe" "" "$INSTDIR\OceanMail.exe" 0
  !insertmacro SetShortcutAUMID "$SMPROGRAMS\${APPNAME}.lnk"
  ; Gecko reads this per-user value for our copy only (see TASKBAR_KEY above).
  !insertmacro TaskbarValueName
  WriteRegStr HKCU "${TASKBAR_KEY}" "$TaskbarName" "${AUMID}"

  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "OceanMail"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\OceanMail.exe"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\${UNINSTALLER}"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\${UNINSTALLER}" /S'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
  ; Size shown in Settings > Apps (KB).
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" "$0"
SectionEnd

Section "Desktop shortcut" SecDesktop
  CreateShortCut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\OceanMail.exe" "" "$INSTDIR\OceanMail.exe" 0
  !insertmacro SetShortcutAUMID "$DESKTOP\${APPNAME}.lnk"
SectionEnd

Section "Uninstall"
  ; Before the thunderbird folder is removed: GetLongPathNameW needs it.
  !insertmacro TaskbarValueName
  Delete "$SMPROGRAMS\${APPNAME}.lnk"
  Delete "$DESKTOP\${APPNAME}.lnk"
  ; Remove only files this installer put there, never the whole folder
  ; recursively (the user may have chosen a shared parent directory).
  RMDir /r "$INSTDIR\thunderbird"
  RMDir /r "$INSTDIR\extension"
  RMDir /r "$INSTDIR\theme"
  RMDir /r "$INSTDIR\icons"
  Delete "$INSTDIR\OceanMail.exe"
  Delete "$INSTDIR\oceanmail-user.js"
  Delete "$INSTDIR\oceanmail-app.ini"
  Delete "$INSTDIR\oceanmail.ico"
  Delete "$INSTDIR\README.txt"
  Delete "$INSTDIR\LICENSE-OceanMail-AGPL-3.0.txt"
  Delete "$INSTDIR\${UNINSTALLER}"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${UNINST_KEY}"
  ; Remove only our TaskBarIDs value; the key goes only if nothing else is in
  ; it (a stock Thunderbird install keeps its own value there).
  DeleteRegValue HKCU "${TASKBAR_KEY}" "$TaskbarName"
  DeleteRegValue HKCU "${TASKBAR_KEY}" "$INSTDIR\thunderbird"
  ; Then each key up to Software\Mozilla, only if nothing else is in it.
  ; Not /ifempty: that ignores values, and a stock Thunderbird keeps values
  ; in Software\Mozilla\Thunderbird.
  DeleteRegKey /ifnosubkeys /ifnovalues HKCU "${TASKBAR_KEY}"
  DeleteRegKey /ifnosubkeys /ifnovalues HKCU "Software\Mozilla\Thunderbird"
  DeleteRegKey /ifnosubkeys /ifnovalues HKCU "Software\Mozilla"
SectionEnd
