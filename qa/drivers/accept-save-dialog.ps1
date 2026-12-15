# Accept the native Windows Save dialog by invoking its Save button via UIA.
# Retries for up to ~20s while the dialog appears. Prints result line.
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$deadline = (Get-Date).AddSeconds(20)
while ((Get-Date) -lt $deadline) {
  $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($w in $wins) {
    try {
      $cls = $w.Current.ClassName
      $name = $w.Current.Name
    } catch { continue }
    if ($cls -ne '#32770') { continue }
    $btnCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, 'Save')
    $saveBtn = $w.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $btnCond)
    if ($saveBtn) {
      try {
        $inv = $saveBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
        $inv.Invoke()
        Write-Output "UIA_SAVE_INVOKED window='$name'"
        exit 0
      } catch {
        Write-Output "UIA_INVOKE_FAILED window='$name' err=$($_.Exception.Message)"
      }
    } else {
      Write-Output "DIALOG_NO_SAVE window='$name'"
    }
  }
  Start-Sleep -Milliseconds 400
}
Write-Output "UIA_DIALOG_NOT_FOUND"
exit 1
