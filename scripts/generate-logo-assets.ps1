param(
  [string]$Source = "assets/logos/padabuddylogo3.png",
  [string]$BrandColor = "#00ABA9"
)

# Regenerates the app icon assets from the canonical PADA Buddy logo.
# Usage: powershell -ExecutionPolicy Bypass -File scripts/generate-logo-assets.ps1

Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$sourcePath = Join-Path $root $Source
if (-not (Test-Path $sourcePath)) {
  throw "Logo source not found: $sourcePath"
}

$logo = [System.Drawing.Image]::FromFile($sourcePath)
$brand = [System.Drawing.ColorTranslator]::FromHtml($BrandColor)

function New-Canvas {
  param(
    [int]$Size,
    [System.Drawing.Color]$Background,
    [bool]$Transparent
  )
  $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  if ($Transparent) {
    $g.Clear([System.Drawing.Color]::Transparent)
  } else {
    $g.Clear($Background)
  }
  return @($bmp, $g)
}

function Write-Logo {
  param(
    [int]$Size,
    [double]$HeightRatio,
    [string]$OutputPath,
    [bool]$Transparent,
    [System.Drawing.Color]$Background
  )
  $canvas = New-Canvas -Size $Size -Background $Background -Transparent $Transparent
  $bmp = $canvas[0]
  $g = $canvas[1]

  $targetH = [int][math]::Round($Size * $HeightRatio)
  $targetW = [int][math]::Round($targetH * $logo.Width / $logo.Height)
  $x = [int](($Size - $targetW) / 2)
  $y = [int](($Size - $targetH) / 2)
  $g.DrawImage($logo, $x, $y, $targetW, $targetH)

  $g.Dispose()
  $fullPath = Join-Path $root $OutputPath
  $bmp.Save($fullPath, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Write-Output "wrote $OutputPath ($Size x $Size)"
}

Write-Logo -Size 1024 -HeightRatio 0.7 -OutputPath "assets/icon.png" -Transparent $false -Background $brand
Write-Logo -Size 1024 -HeightRatio 0.5 -OutputPath "assets/adaptive-icon.png" -Transparent $true -Background $brand
Write-Logo -Size 1024 -HeightRatio 0.55 -OutputPath "assets/splash-icon.png" -Transparent $true -Background $brand
Write-Logo -Size 48 -HeightRatio 0.82 -OutputPath "assets/favicon.png" -Transparent $false -Background $brand

$logo.Dispose()
