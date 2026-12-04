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

- Browsing of the full dataset through Node 1.
- Inclusive pickup-date filters and exact pickup/drop-off location filters.
- Pages of 20 trips, with a next-page check instead of a full-table count.
- Current-page distance and duration summaries, trip detail viewing, empty/error states, and responsive layouts.
- Open a trip to edit its details or confirm deletion. The server matches the trip ID and original values on the fragment that owns the pickup date. The existing MySQL replication channel forwards changes to Node 1, so the trip list can briefly show older data.
- Pickup before January 17, 2025 belongs to Node 2. Pickups from that date onward belong to Node 3. Editing across that boundary requires a coordinated move between nodes and is rejected by the form endpoint.
- New Trip saves on the fragment that owns the pickup date and returns its trip ID. A 62-bit random draft key stays with the open form for retries. The server prefixes it with two bits identifying Node 2 or 3, reserving separate unsigned BIGINT ranges above the sequential import IDs. Replication carries the same ID to Node 1.

### Checks

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run build
```

`npm.cmd test` includes the three live connection checks plus offline query-validation tests. These are setup and browsing checks, not the final seven distributed-system experiments.

### Concurrency cases

Open **Concurrency cases** from the Trip Browser, choose the owning fragment, and run a case. The browser runs use READ COMMITTED. Case 1 opens overlapping transactions on Node 1 and the selected fragment and compares the same trip by primary key. Case 2 inserts a disposable trip at 4.50 miles and waits for it to reach Node 1. The writer changes it to 5.50 miles and holds the transaction open until both readers finish. The other fragment routes its missing-row read to a separate session on the owner. After commit the runner checks both copies for 5.50, deletes its test row, and checks that the deletion reaches Node 1.

Case 3 opens two write transactions for one disposable trip. Node 1 adds 1.00 mile and copies the update to the chosen fragment before the waiting writer proceeds. The fragment adds 2.00 miles and MySQL replicates the final 7.50 miles back to Node 1. The runner verifies both copies and removes the test trip.

Run the live evaluation from the project root with the three CCS connections configured in `.env`. This executes each case three times across both fragments and prints the observed distances and trip IDs. To save the output in PowerShell:

```powershell
npm.cmd run test:concurrency | Tee-Object -FilePath concurrency-results.txt
```

### Failure and recovery tests

Install [the recovery write routines](database/schema/03_recovery_local_write.sql) as a MySQL administrator on Nodes 2 and 3 before using Recovery Cases 1 and 2. Run `mysql < 03_recovery_local_write.sql` in batch mode without `--force`, using an admin account that can set `sql_log_bin` for a session. The script replaces any copies from an incomplete install after disabling binary logging for the installation session. The app account needs `EXECUTE` permission on both routines. If you need to grant routine-specific `EXECUTE` privileges on an already-replicating fragment, do it in the same administrative session with binary logging disabled for the grant. Node 1 continues to use the existing replication-log schema and does not need the routines.

In Case 1, the fragment commits a synthetic trip change and its recovery-log entry together in a transaction exempt from native replication. Case 2 replays that entry into Node 1, then acknowledges it on the fragment. Older queued entries still use their original acknowledgment path. Normal MySQL replication stays online throughout.

For Case 4 after a Case 3 `INSERT`, install [the recovery insert routine](database/schema/04_recovery_replay_insert.sql) on Nodes 2 and 3 with the same batch setup. Grant the app account `EXECUTE` on `replay_recovery_insert` on both fragments. The routine applies the recovered insert locally so the native channel does not send it back to Node 1.

Run `npm.cmd run test:recovery` with the MySQL connections configured in `.env`. The suite runs cases 1 and 2 as a pair and cases 3 and 4 as a pair, three times each. It seeds its own trips, checks the destination before and after replay, and verifies that replay clears the pending entry. It also checks whether the log is stored in MySQL.

Run the suite against a dedicated test cluster and set `MCO2_RECOVERY_TEST_ISOLATED=1`. Recovery replays a destination's entire pending queue.

### Browser tests

Install Chromium once after installing the project dependencies, then run the browser suite.

```powershell
npx.cmd playwright install chromium --only-shell
npm.cmd run test:ui
```

The suite starts its own SvelteKit server on port 4174 and uses sample trips for repeatable results. It covers searching, paging, viewing details, and creating, editing and deleting sample trips. In the trip dialog, choose **Validate trip** to check the fields or **Save trip** to create the record.

### Build and run a Node server

```powershell
npm.cmd run build
npm.cmd start
```

The production server uses port 3000 by default; configure `HOST`, `PORT`, and `ORIGIN` for the actual deployment. The existing database setup and import scripts are separate from running the website and should not be rerun just to browse existing data.

### Backend integration point

`src/lib/server/database/trips.js` owns the initial read adapter. The page receives `trips`, `filters`, `page`, `pageSize`, and `hasNext`; each trip has a string `tripId`, `pickupAt`, `dropoffAt`, `pickupLocation`, `dropoffLocation`, and `distance`. Keep this contract or coordinate changes when connecting the shared distributed backend.
