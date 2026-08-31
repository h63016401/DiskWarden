!macro customInit
  ; electron-builder already reuses the old InstallLocation and removes the
  ; previous build during an assisted install (installUtil.nsh reads
  ; INSTALL_REGISTRY_KEY itself). What it does NOT do is tell the user this
  ; run is an upgrade, so a re-run of the installer looks like a fresh
  ; install about to overwrite something. Name the installed version and
  ; say the settings survive.
  ReadRegStr $R1 SHCTX "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
  ${If} $R1 != ""
  ${AndIfNot} ${Silent}
    MessageBox MB_OK|MB_ICONINFORMATION "偵測到已安裝的 DiskWarden $R1。$\r$\n將升級至 ${VERSION}，你的設定與每週排程都會保留。"
  ${EndIf}
!macroend
