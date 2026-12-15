# Accept all open native "Save As" dialogs (class #32770) by clicking their Save button.
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class Win2 {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X,int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f,uint dx,uint dy,uint d,UIntPtr e);
  public static IntPtr[] SaveDialogs() {
    var list = new System.Collections.Generic.List<IntPtr>();
    EnumWindows((h,l) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(256); GetClassName(h, sb, 256);
      var tb = new StringBuilder(256); GetWindowText(h, tb, 256);
      if (sb.ToString() == "#32770" && tb.ToString() == "Save As") list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list.ToArray();
  }
}
'@
for ($i = 0; $i -lt 4; $i++) {
  $hwnds = [Win2]::SaveDialogs()
  if ($hwnds.Count -eq 0) { Write-Output "no dialogs left"; break }
  $h = $hwnds[0]
  [Win2]::SetForegroundWindow($h) | Out-Null
  Start-Sleep -Milliseconds 350
  $winEl = [System.Windows.Automation.AutomationElement]::FromHandle($h)
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, 'Save')
  $btn = $winEl.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
  if (-not $btn) { Write-Output "dialog $h has no Save button"; break }
  $r = $btn.Current.BoundingRectangle
  $cx = [int]($r.X + $r.Width/2); $cy = [int]($r.Y + $r.Height/2)
  Write-Output "accepting dialog hwnd=$h at $cx,$cy"
  [Win2]::SetCursorPos($cx, $cy) | Out-Null
  [Win2]::mouse_event(0x0002,0,0,0,[UIntPtr]::Zero)
  [Win2]::mouse_event(0x0004,0,0,0,[UIntPtr]::Zero)
  Start-Sleep -Seconds 2
}
