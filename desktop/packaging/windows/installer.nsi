; OceanMail Desktop installer (Windows, per-user, no admin rights).
;
; Installs OceanMail's own Thunderbird copy, the mandatory extension and
; the OceanMail.exe launcher into %LOCALAPPDATA%\Programs\OceanMail Desktop.
; Registers only OceanMail-owned shortcuts and a per-user (HKCU) uninstall
; entry. Never touches a stock Thunderbird installation, its profiles,
; machine-wide policies or protocol handlers (Decision 0005). The OceanMail
; profile (%LOCALAPPDATA%\OceanMail\Desktop\Profile) holds mail and is kept
; on uninstall, and so is Gecko's own app-data folder
; (%APPDATA%\OceanMail\Desktop: crash-report and ping markers only).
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

Name "${APPNAME}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\OceanMail Desktop"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"
BrandingText "OceanMail ${VERSION} (development preview)"

!include "MUI2.nsh"
!include "FileFunc.nsh"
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
SectionEnd

Section "Uninstall"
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
SectionEnd
