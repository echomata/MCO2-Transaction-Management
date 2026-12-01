# MCO2 Transaction Management

## MySQL connection details for the web developer

Use Standard TCP/IP with schema `mco2_distributed` and username `mco2_app`. The forwarded CCS Cloud endpoints are listed below. Obtain the passwords separately and store them in your local environment.

| Node | Host | Port | Pickup dates in `taxi_trips` |
| --- | --- | --- | --- |
| 1 | `103.231.240.136` | `61057` | Full dataset |
| 2 | `103.231.240.136` | `61058` | Before `2025-01-17 00:00:00` |
| 3 | `103.231.240.136` | `61059` | From `2025-01-17 00:00:00` onward |

## Test all three connections

Use Node.js 22.17 or newer. In PowerShell, install dependencies and copy the environment template if you do not already have a local `.env`.

```powershell
npm.cmd ci
if (-not (Test-Path -LiteralPath .env)) { Copy-Item .env.example .env }
```

Fill in each node's host, port, and password in `.env`. Then run the test.

```powershell
npm.cmd test
```

Each test authenticates to its node, selects the expected schema, and runs `SELECT 1`. A missing setting or unsuccessful connection makes the test command exit with a nonzero status.

## Run the website locally

Use Node.js 22.17 or newer. The website uses SvelteKit with server-side MySQL access; browser code never receives the database credentials.

```powershell
cd "D:\Downloads\STADVDB\MCO2-Transaction-Management"
npm.cmd ci
npm.cmd run dev
```

Open the local URL printed by Vite (normally http://localhost:5173). The application uses the same local `.env` as the connection test. Do not commit that file.

### What works now

- Read-only browsing of the full dataset through Node 1.
- Inclusive pickup-date filters and exact pickup/drop-off location filters.
- Pages of 20 trips, with a next-page check instead of a full-table count.
- Current-page distance and duration summaries, trip detail viewing, empty/error states, and responsive layouts.
- New-trip and edit-field previews. Saving and deletion are intentionally unavailable until the shared write API, concurrency/replication behavior, and unique record identity are agreed on.

The live table currently has no indexes or unique trip key. Queries are parameterized and time-limited; filtering large portions of the dataset may time out. The first browser uses the table's current storage order without promising stable ordering while records are modified. It does not implement cross-node failover, replication, or recovery. Coordinate indexes and a unique key with the database owner rather than changing the cloud schema from the UI.

### Checks

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run build
```

`npm.cmd test` includes the three live connection checks plus offline query-validation tests. These are setup and browsing checks, not the final seven distributed-system experiments.

### Browser tests

Install Chromium once after installing the project dependencies, then run the browser suite.

```powershell
npx.cmd playwright install chromium --only-shell
npm.cmd run test:ui
```

The suite starts its own SvelteKit server on port 4174 and uses sample trips for repeatable results. It covers searching, paging, viewing details, and checking trip drafts. In the trip dialog, choose **Validate trip** to check the fields before saving is available.

### Build and run a Node server

```powershell
npm.cmd run build
npm.cmd start
```

The production server uses port 3000 by default; configure `HOST`, `PORT`, and `ORIGIN` for the actual deployment. The existing database setup and import scripts are separate from running the website and should not be rerun just to browse existing data.

### Backend integration point

`src/lib/server/database/trips.js` owns the initial read adapter. The page receives `trips`, `filters`, `page`, `pageSize`, and `hasNext`; each trip has `pickupAt`, `dropoffAt`, `pickupLocation`, `dropoffLocation`, and `distance`. Keep this contract or coordinate changes when connecting the shared distributed backend.
