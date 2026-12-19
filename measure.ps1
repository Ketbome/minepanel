param(
    [ValidateRange(1, 65535)][int]$Port = 8092,
    [ValidateRange(20, 100000)][int]$Requests = 1000,
    [switch]$Authenticated
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Net.Http
$client = [System.Net.Http.HttpClient]::new()
$client.DefaultRequestHeaders.Host = "minepanel-${Port}.localhost:$Port"
$client.Timeout = [TimeSpan]::FromSeconds(5)
$timer = [System.Diagnostics.Stopwatch]::new()
try {
    $routes = @('/health')
    if ($Authenticated) {
        $account = Get-Credential -Message 'Conta local de teste do painel Rust'
        $payload = @{username=$account.UserName; password=$account.GetNetworkCredential().Password} | ConvertTo-Json
        $content = [System.Net.Http.StringContent]::new($payload, [Text.Encoding]::UTF8, 'application/json')
        $login = $client.PostAsync("http://127.0.0.1:$Port/auth/login", $content).GetAwaiter().GetResult()
        $content.Dispose()
        if ([int]$login.StatusCode -eq 428) {
            $login.Dispose()
            $code = Read-Host 'Codigo de 6 digitos do autenticador'
            if ($code -notmatch '^[0-9]{6}$') { throw 'Codigo invalido' }
            $payload = @{username=$account.UserName; password=$account.GetNetworkCredential().Password; code=$code} | ConvertTo-Json
            $content = [System.Net.Http.StringContent]::new($payload, [Text.Encoding]::UTF8, 'application/json')
            $login = $client.PostAsync("http://127.0.0.1:$Port/auth/login", $content).GetAwaiter().GetResult()
            $content.Dispose()
        }
        $null = $login.EnsureSuccessStatusCode()
        $routes += '/servers'
    }
    foreach ($route in $routes) {
        $uri = "http://127.0.0.1:$Port$route"
        $samples = [double[]]::new($Requests)
        for ($i = -50; $i -lt $Requests; $i++) {
            $timer.Restart()
            $null = $client.GetByteArrayAsync($uri).GetAwaiter().GetResult()
            $timer.Stop()
            if ($i -ge 0) {
                $samples[$i] = $timer.Elapsed.TotalMilliseconds
            }
        }
        [Array]::Sort($samples)
        [pscustomobject]@{
            Route = $route
            Requests = $Requests
            P50_ms = [Math]::Round($samples[[Math]::Ceiling($Requests * 0.50) - 1], 3)
            P95_ms = [Math]::Round($samples[[Math]::Ceiling($Requests * 0.95) - 1], 3)
        }
    }
} finally {
    if ($Authenticated -and $login.IsSuccessStatusCode) {
        $null = $client.PostAsync("http://127.0.0.1:$Port/auth/logout", $null).GetAwaiter().GetResult()
        $login.Dispose()
    }
    $client.Dispose()
}
