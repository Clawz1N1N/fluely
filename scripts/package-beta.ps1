#requires -Version 7.0
# Assemble a previously downloaded beta.yml artifact set on the signing workstation.
# gh run download <run-id> -R Clawz1N1N/fluely -D _research/temp/packages-<run-id>
param(
    [string]$Artifacts,
    [string]$Output,
    [string]$Version,
    [switch]$VerifyOnly,
    [string]$Tools = "$env:LOCALAPPDATA\Android\build-tools\36.0.0",
    [string]$SigningDirectory = "$HOME\.android\fluely-beta"
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content -Raw -LiteralPath (Join-Path $repo 'package.json') | ConvertFrom-Json
if (!$Version) { $Version = $manifest.version }
if ($Version -notmatch '^\d+\.\d+\.\d+$' -or (!$VerifyOnly -and $Version -ne $manifest.version)) {
    throw 'Unexpected package version'
}
if (!$Output) { $Output = Join-Path (Split-Path -Parent $repo) "RELEASE\$Version-beta.1" }
$Output = [IO.Path]::GetFullPath($Output)
$prefix = "Fluely_$Version"
$apk = Join-Path $Output "$($prefix)_android-arm64.apk"
$sums = Join-Path $Output 'SHA256SUMS.txt'
$aapt = Join-Path $Tools 'aapt.exe'
$zipalign = Join-Path $Tools 'zipalign.exe'
$signer = Join-Path $Tools 'lib\apksigner.jar'
$certificate = '470e3a801604e49967a6cc2a7c1a04b72fae5d2e2bfcdd5a4f5cf25fc2d48959'
$packages = @{
    'fluely.exe' = 'windows-x64\fluely.exe'
    "$($prefix)_x64-setup.exe" = "windows-x64\$($prefix)_x64-setup.exe"
    "$($prefix)_x64_en-US.msi" = "windows-x64\$($prefix)_x64_en-US.msi"
    "$($prefix)_windows-x64-portable.zip" = "windows-x64\$($prefix)_windows-x64-portable.zip"
    "$($prefix)_amd64.deb" = "linux-x64\$($prefix)_amd64.deb"
    "$($prefix)_macos-arm64.app.zip" = 'macos-arm64\Fluely_macos-arm64.app.zip'
    "$($prefix)_macos-x64.app.zip" = 'macos-x64\Fluely_macos-x64.app.zip'
}
function Confirm-FluelyApk([string]$Path) {
    $badging = & $aapt dump badging $Path
    if ($LASTEXITCODE -or !($badging -match "^package: name='com\.clawz1n1n\.fluely' .*versionName='$([regex]::Escape($Version))'") -or
        !($badging -match "^native-code: 'arm64-v8a'")) { throw 'Unexpected APK identity, version or ABI' }
    Write-Host ($badging -match '^package:')
}
function Confirm-FluelyPortable {
    $zip = [IO.Compression.ZipFile]::OpenRead((Join-Path $Output "$($prefix)_windows-x64-portable.zip"))
    try {
        foreach ($name in @('RELEASE_NOTES.md','START_FLUELY.cmd','fluely.exe')) {
            if (!$zip.GetEntry($name)) { throw "Portable archive missing $name" }
        }
        $stream = $zip.GetEntry('fluely.exe').Open()
        try { $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
        finally { $stream.Dispose() }
        if ($hash -ne (Get-FileHash -LiteralPath (Join-Path $Output 'fluely.exe')).Hash) {
            throw 'Windows portable and standalone executables differ'
        }
    } finally { $zip.Dispose() }
}
if (!$VerifyOnly) {
    if (!$Artifacts) { throw 'Pass -Artifacts pointing to the output directory of gh run download' }
    $unsigned = Join-Path $Artifacts 'android-arm64\Fluely_android-arm64-unsigned.apk'
    $keystore = Join-Path $SigningDirectory 'fluely-beta.p12'
    $protected = Join-Path $SigningDirectory 'password.dpapi'
    foreach ($item in @($unsigned,$keystore,$protected,$aapt,$zipalign,$signer)) {
        if (!(Test-Path -LiteralPath $item -PathType Leaf)) { throw "Missing $item" }
    }
    if ((Test-Path -LiteralPath $Output) -and (Get-ChildItem -LiteralPath $Output -Force)) {
        throw 'Choose a new or empty release directory'
    }
    Confirm-FluelyApk $unsigned
    New-Item -ItemType Directory -Force -Path $Output | Out-Null
    foreach ($entry in $packages.GetEnumerator()) {
        Copy-Item -LiteralPath (Join-Path $Artifacts $entry.Value) -Destination (Join-Path $Output $entry.Key)
    }
}
foreach ($name in $packages.Keys) {
    $file = Get-Item -LiteralPath (Join-Path $Output $name)
    if ($file.Length -lt 1MB) { throw "Suspiciously small artifact $name" }
    if ($name.EndsWith('.exe') -and $file.VersionInfo.FileVersion -ne $Version) { throw "Wrong PE version in $name" }
}
Confirm-FluelyPortable
foreach ($arch in @('arm64','x64')) {
    $mac = Join-Path $Output "$($prefix)_macos-$arch.app.zip"
    $plist = & tar.exe -xOf $mac Fluely.app/Contents/Info.plist
    if ($LASTEXITCODE -or ($plist -join '') -notmatch "<key>CFBundleShortVersionString</key>\s*<string>$([regex]::Escape($Version))</string>") {
        throw "Invalid macOS $arch archive"
    }
}
$deb = & tar.exe -tf (Join-Path $Output "$($prefix)_amd64.deb")
if ($LASTEXITCODE -or $deb -notcontains 'debian-binary' -or !($deb -match '^data\.tar')) { throw 'Invalid Debian package' }
if (!$VerifyOnly) {
    $aligned = Join-Path $Artifacts "aligned-$([guid]::NewGuid().ToString('N')).apk"
    & $zipalign -P 16 4 $unsigned $aligned
    if ($LASTEXITCODE) { throw 'APK alignment failed' }
    # Do not put the password in arguments, an environment variable or a plaintext file.
    $secure = ConvertTo-SecureString (Get-Content -Raw -LiteralPath $protected).Trim()
    try {
        [Net.NetworkCredential]::new('', $secure).Password |
            & java.exe -jar $signer sign --ks $keystore --ks-type PKCS12 --ks-pass stdin --v4-signing-enabled false --out $apk $aligned
        if ($LASTEXITCODE) { throw 'APK signing failed' }
    } finally { $secure.Dispose() }
}
Confirm-FluelyApk $apk
& $zipalign -c -P 16 4 $apk
if ($LASTEXITCODE) { throw 'Signed APK alignment check failed' }
$verification = & java.exe -jar $signer verify --print-certs $apk
if ($LASTEXITCODE -or !($verification -match "^Signer #1 certificate SHA-256 digest: $certificate$")) {
    throw 'Invalid APK signature or signer differs from the published 0.2.6 Android beta'
}
$assets = @($packages.Keys) + (Split-Path -Leaf $apk)
$lines = foreach ($name in ($assets | Sort-Object)) {
    $hash = (Get-FileHash -LiteralPath (Join-Path $Output $name) -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $name"
}
if (!$VerifyOnly) { Set-Content -LiteralPath $sums -Encoding ascii -Value $lines }
if (Compare-Object $lines (Get-Content -LiteralPath $sums)) { throw 'Checksum verification failed' }
Write-Host "Verified $($assets.Count) assets and signed APK identity in $Output"
