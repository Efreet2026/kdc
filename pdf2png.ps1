# Renders page 1 of a PDF to PNG with the PDF engine built into Windows. ASCII only: PowerShell 5.1 reads this file as ANSI.
param([string]$In, [string]$Out)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$tasks = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
$ofOp = @($tasks | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
$ofAction = @($tasks | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]
function Wait-Op($op, $type) { $t = $ofOp.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(); $t.Result }
$file = Wait-Op ([Windows.Storage.StorageFile]::GetFileFromPathAsync($In)) ([Windows.Storage.StorageFile])
$doc = Wait-Op ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
$page = $doc.GetPage(0)
$opt = New-Object Windows.Data.Pdf.PdfPageRenderOptions
if ($page.Size.Width -ge $page.Size.Height) { $opt.DestinationWidth = 5000 } else { $opt.DestinationHeight = 5000 }
$mem = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
$ofAction.Invoke($null, @($page.RenderToStreamAsync($mem, $opt))).Wait()
$src = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($mem.GetInputStreamAt(0))
$dst = [IO.File]::Create($Out)
$src.CopyTo($dst); $dst.Close()
