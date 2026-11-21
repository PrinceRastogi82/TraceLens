# Sends 2 hand-made traces (5 spans) in real OTLP JSON shape.
# Timestamps are "now", so TTL (7 days) will not delete them.
$ErrorActionPreference = "Stop"

function NowNs { [string]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() * 1000000) }
function Ns($offsetMs) { [string](([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + $offsetMs) * 1000000) }

$traceA = [guid]::NewGuid().ToString("N")                      # 32 hex chars
$traceB = [guid]::NewGuid().ToString("N")
function SpanId { [guid]::NewGuid().ToString("N").Substring(0, 16) }  # 16 hex chars

$a1 = SpanId; $a2 = SpanId; $a3 = SpanId; $b1 = SpanId; $b2 = SpanId

$payload = @{
  resourceSpans = @(@{
    resource = @{ attributes = @(
      @{ key = "service.name"; value = @{ stringValue = "frontend" } },
      @{ key = "service.version"; value = @{ stringValue = "1.2.3" } }
    ) }
    scopeSpans = @(@{
      scope = @{ name = "shape-test" }
      spans = @(
        # Trace A: root has NO parentSpanId field (real SDKs usually omit it)
        @{ traceId = $traceA; spanId = $a1; name = "GET /cart"; kind = 2
           startTimeUnixNano = (Ns -300); endTimeUnixNano = (Ns 0)
           attributes = @(
             @{ key = "http.status_code"; value = @{ intValue = "200" } },
             @{ key = "http.url"; value = @{ stringValue = "/cart" } },
             @{ key = "app.cached"; value = @{ boolValue = $true } },
             @{ key = "app.score"; value = @{ doubleValue = 0.75 } }
           )
           status = @{ code = 1 } },
        @{ traceId = $traceA; spanId = $a2; parentSpanId = $a1; name = "grpc getCart"; kind = 3
           startTimeUnixNano = (Ns -280); endTimeUnixNano = (Ns -20)
           attributes = @( @{ key = "rpc.system"; value = @{ stringValue = "grpc" } } )
           status = @{ code = 0 } },
        # Error span with message
        @{ traceId = $traceA; spanId = $a3; parentSpanId = $a2; name = "valkey HGET"; kind = 3
           startTimeUnixNano = (Ns -250); endTimeUnixNano = (Ns -40)
           attributes = @( @{ key = "db.system"; value = @{ stringValue = "redis" } } )
           status = @{ code = 2; message = "timeout" } },
        # Trace B: root with EXPLICIT empty parentSpanId (other SDKs do this)
        @{ traceId = $traceB; spanId = $b1; parentSpanId = ""; name = "POST /checkout"; kind = 2
           startTimeUnixNano = (Ns -200); endTimeUnixNano = (Ns 0)
           status = @{ code = 2; message = "boom" } },
        @{ traceId = $traceB; spanId = $b2; parentSpanId = $b1; name = "charge"; kind = 3
           startTimeUnixNano = (Ns -150); endTimeUnixNano = (Ns -10)
           status = @{ } }
      )
    })
  })
}

$json = $payload | ConvertTo-Json -Depth 20
$path = Join-Path $PSScriptRoot "shape-test.json"
[System.IO.File]::WriteAllText($path, $json, (New-Object System.Text.UTF8Encoding($false)))  # UTF-8 without BOM

Write-Host "traceA=$traceA"
Write-Host "traceB=$traceB"
curl.exe -s -i -X POST http://localhost:4318/v1/traces -H "Content-Type: application/json" --data-binary "@$path"