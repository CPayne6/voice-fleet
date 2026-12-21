$ErrorActionPreference = 'Stop'
$dir = New-Item -ItemType Directory -Force -Path 'artifacts/pg-check'
$file = Join-Path $dir.FullName 'postgres.jar'
if (!(Test-Path -LiteralPath $file)) {
    curl.exe -fsSL --max-time 120 -o $file 'https://repo.maven.apache.org/maven2/io/zonky/test/postgres/embedded-postgres-binaries-windows-amd64/17.12.0/embedded-postgres-binaries-windows-amd64-17.12.0.jar'
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL download failed' }
}
if ((Get-FileHash $file -Algorithm SHA256).Hash -ne 'BEBADBE868ED53ADB1C12033A381E41005915205EA9FEDAA2349F5467FA7016B') {
    throw 'PostgreSQL checksum mismatch'
}
tar.exe -xf $file -C $dir.FullName postgres-windows-x86_64.txz
if ($LASTEXITCODE -ne 0) { throw 'Unable to unpack PostgreSQL archive' }
tar.exe -xf (Join-Path $dir.FullName 'postgres-windows-x86_64.txz') -C $dir.FullName
if ($LASTEXITCODE -ne 0) { throw 'Unable to extract PostgreSQL binaries' }
