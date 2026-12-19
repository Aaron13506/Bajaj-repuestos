param(
    [Parameter(Mandatory)][string]$Carpeta,
    [Parameter(Mandatory)][int]$Desde,
    [Parameter(Mandatory)][int]$Hasta,
    [Parameter(Mandatory)][string]$Salida,
    [string]$Idiomas = 'spa+eng'
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Globalization.Language,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]

$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1

function Read-OcrOperation($Operation, $ResultType) {
    $task = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
    $task.GetAwaiter().GetResult()
}

$supported = @{spa = 'es'; eng = 'en'}
$installed = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
$primary = ($Idiomas -split '\+')[0]
$language = $installed | Where-Object { ($_.LanguageTag -split '-')[0] -eq $supported[$primary] } | Select-Object -First 1
if ($null -eq $language) {
    throw 'Windows has no OCR language installed for this scan.'
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
if ($null -eq $engine) {
    throw 'Windows could not start its OCR engine.'
}

$writer = [IO.StreamWriter]::new($Salida, $false, [Text.UTF8Encoding]::new($false))
try {
    for ($number = $Desde; $number -le $Hasta; $number++) {
        $imagePath = Join-Path $Carpeta ('pagina-{0:d3}.png' -f $number)
        $file = Read-OcrOperation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imagePath)) ([Windows.Storage.StorageFile])
        $stream = Read-OcrOperation ($file.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
        try {
            $decoder = Read-OcrOperation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
            $bitmap = Read-OcrOperation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
            try {
                $result = Read-OcrOperation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
                $lines = @(foreach ($line in $result.Lines) {
                    $words = @(foreach ($word in $line.Words) {
                        $bounds = $word.BoundingRect
                        @{text = $word.Text; x = $bounds.X; y = $bounds.Y; w = $bounds.Width; h = $bounds.Height}
                    })
                    @{words = $words}
                })
                $page = @{page = $number; width = $bitmap.PixelWidth; height = $bitmap.PixelHeight;
                          angle = $result.TextAngle; text = $result.Text; lines = $lines}
                $writer.WriteLine(($page | ConvertTo-Json -Depth 7 -Compress))
                if ($number % 10 -eq 0 -or $number -eq $Hasta) {
                    Write-Output "OCR Windows: $number/$Hasta"
                }
            } finally { $bitmap.Dispose() }
        } finally { $stream.Dispose() }
    }
} finally { $writer.Dispose() }
