# Print the physical screen size. ASCII only.
# Must declare DPI awareness, otherwise the reported size is the virtualized one.

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class DPI3 {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
[void][DPI3]::SetProcessDPIAware()

Add-Type -AssemblyName System.Windows.Forms
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
Write-Output ("{0}x{1}" -f $b.Width, $b.Height)
