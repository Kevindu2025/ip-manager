$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

# Kill any existing server on port 3000
Get-NetTCPConnection -LocalPort 3000 -ErrorAction SilentlyContinue | ForEach-Object {
    Stop-Process -Id $_.OwningProcess -Force
}
Start-Sleep 1

# Start server as a background job
$scriptBlock = {
    param($dir)
    Set-Location $dir
    npx ts-node src/server/server.ts
}

$job = Start-Job -ScriptBlock $scriptBlock -ArgumentList $ProjectRoot

# Wait for server to be ready (up to 15 seconds)
$ready = $false
for ($i = 0; $i -lt 15; $i++) {
    Start-Sleep 1
    try {
        $response = Invoke-WebRequest -Uri "http://localhost:3000/api/v1/hosts" -UseBasicParsing -TimeoutSec 2
        if ($response.StatusCode -eq 200) {
            $ready = $true
            break
        }
    } catch {
        # not ready yet
    }
}

if ($ready) {
    Write-Host "Server is running on http://localhost:3000"
    # Keep job running - it will be terminated when shell exits
} else {
    Write-Host "Server failed to start within timeout"
    Stop-Job $job
    Remove-Job $job
    exit 1
}
