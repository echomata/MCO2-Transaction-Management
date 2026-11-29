# MCO2 Transaction Management

## MySQL connection details for the web developer

Use Standard TCP/IP with schema `mco2_distributed` and username `mco2_app`. The forwarded CCS Cloud endpoints are listed below. Obtain the passwords separately and store them in your local environment.

| Node | Host | Port | Pickup dates in `taxi_trips` |
| --- | --- | --- | --- |
| 1 | `103.231.240.136` | `61057` | Full dataset |
| 2 | `103.231.240.136` | `61058` | Before `2025-01-17 00:00:00` |
| 3 | `103.231.240.136` | `61059` | From `2025-01-17 00:00:00` onward |

## Test all three connections

Use Node.js 22.12 or newer. In PowerShell, install dependencies and copy the environment template if you do not already have a local `.env`.

```powershell
npm.cmd ci
if (-not (Test-Path -LiteralPath .env)) { Copy-Item .env.example .env }
```

Fill in each node's host, port, and password in `.env`. Then run the test.

```powershell
npm.cmd test
```

Each test authenticates to its node, selects the expected schema, and runs `SELECT 1`. A missing setting or unsuccessful connection makes the test command exit with a nonzero status.
