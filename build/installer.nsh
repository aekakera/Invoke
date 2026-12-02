; Close only the installed copy. NSIS then runs its normal uninstall and install
; sections, including its retry dialog if Windows keeps a file locked.
!macro closeInstalledAssistant executable
  ${If} ${FileExists} "$INSTDIR\${executable}"
    System::Call 'kernel32::SetEnvironmentVariableW(w "JARVIS_UPGRADE_EXE", w "$INSTDIR\${executable}") i.r0'
    nsExec::Exec /TIMEOUT=7000 `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$$apps = @(Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($$env:JARVIS_UPGRADE_EXE)) -ErrorAction SilentlyContinue | Where-Object { $$_.Path -eq $$env:JARVIS_UPGRADE_EXE }); foreach ($$p in $$apps) { if ($$p.MainWindowHandle -ne 0) { [void]$$p.CloseMainWindow() } }; if ($$apps.Count) { Start-Sleep -Milliseconds 500 }; foreach ($$p in $$apps) { if (!$$p.HasExited) { $$p.Kill(); [void]$$p.WaitForExit(1500) } }"`
    Pop $0
    System::Call 'kernel32::SetEnvironmentVariableW(w "JARVIS_UPGRADE_EXE", p 0)'
  ${EndIf}
!macroend

!macro customInit
  !insertmacro closeInstalledAssistant "${APP_EXECUTABLE_FILENAME}"
  !insertmacro closeInstalledAssistant "Assistant.exe"
  !insertmacro closeInstalledAssistant "Jarvis ASCII.exe"
!macroend
