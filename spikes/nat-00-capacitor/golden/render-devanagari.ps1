# Renders the golden ticket's Devanagari line to a 1-bit PBM (P4) once, with
# Windows' Nirmala UI font. The output (devanagari-raster.pbm) is committed so
# the golden bytes never depend on the machine or the device's fonts.
# Re-run only if the text changes:  pwsh -File golden/render-devanagari.ps1  (PowerShell 7: reads this file as UTF-8)
param(
  [string]$Text = 'मसाला चाय × 2   ₹80.00',
  [int]$Width = 384,
  [int]$Height = 48,
  [string]$Out = (Join-Path $PSScriptRoot 'devanagari-raster.pbm')
)
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap $Width, $Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::White)
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::SingleBitPerPixelGridFit
$font = New-Object System.Drawing.Font 'Nirmala UI', 22, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
$g.DrawString($Text, $font, [System.Drawing.Brushes]::Black, 4, 6)
$g.Dispose()
$rowBytes = [int]($Width / 8)
$header = [System.Text.Encoding]::ASCII.GetBytes("P4`n$Width $Height`n")
$data = New-Object byte[] ($rowBytes * $Height)
for ($y = 0; $y -lt $Height; $y++) {
  for ($x = 0; $x -lt $Width; $x++) {
    $p = $bmp.GetPixel($x, $y)
    if (($p.R + $p.G + $p.B) / 3 -lt 128) {
      $data[$y * $rowBytes + [int][Math]::Floor($x / 8)] = $data[$y * $rowBytes + [int][Math]::Floor($x / 8)] -bor (0x80 -shr ($x % 8))
    }
  }
}
$bmp.Dispose()
$all = New-Object byte[] ($header.Length + $data.Length)
[Array]::Copy($header, 0, $all, 0, $header.Length)
[Array]::Copy($data, 0, $all, $header.Length, $data.Length)
[System.IO.File]::WriteAllBytes($Out, $all)
Write-Output "wrote $Out ($Width x $Height)"
