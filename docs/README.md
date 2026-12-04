# Project documentation

Use this directory for the agreed system design, node setup instructions, technical report, diagrams, and presentation materials.

Record design decisions and experiment findings as implementation progresses. Store shareable experiment evidence in `tests/results/`. Each test record should identify the case, run number, isolation level where applicable, procedure, input, expected result, actual result, pass/fail status, and remarks.

Never include credentials in documentation, screenshots, or submitted logs.

## Recovery and isolation evidence

The experiments used three disposable MySQL 8.0.46 instances on one Windows machine. The instances listened on loopback ports 33361–33363 with separate data directories, distinct server IDs, and row-based binary logs. Each used the repository table definitions in `mco2_lab`. Node 1 ran two native inbound channels (`node2` and `node3`), with one synthetic seed trip on each fragment. All trials used disposable rows and left the deployed CCS Cloud databases out of the experiments.

| Evidence | Result |
| --- | --- |
| [Concurrency rerun](../tests/results/concurrency-current-build.tap) | All three concurrency cases passed all three trials on the local lab using the current app source. |
| [Recovery with native replication running before the fix](../tests/results/recovery-native-replication.tap) | Cases 1 and 2 failed all three trials. Node 1 had already changed from 4.50 to 5.25 miles before application replay. Cases 3 and 4 passed all three trials each. |
| [Recovery with an injected replication interruption before the fix](../tests/results/recovery-controlled-outage.tap) | All four cases passed all three trials, plus the MySQL log test. The test paused only the relevant inbound MySQL applier for Cases 1 and 2, verified 4.50 miles before replay, verified 5.25 miles and a cleared pending entry afterward, then resumed the channel. |
| [Recovery after the fix, with both native channels running](../tests/results/recovery-native-fixed.tap) | All 17 checks passed, including three trials per required case, both browser-generated Case 1 inputs, and rollback when queue insertion rejects a duplicate. |
| [Isolation comparison](../tests/results/concurrency-isolation-comparison.tap) | All 24 tests passed: three reader/writer trials and three application Case 3 trials per isolation level. A passing test means the observed behavior matched the expected behavior for that level. |

| Isolation level | Owner read with an uncommitted writer | Same reader transaction after commit | Fresh read after commit |
| --- | --- | --- | --- |
| `READ UNCOMMITTED` | 5.50 miles, the uncommitted value | 5.50 | 5.50 |
| `READ COMMITTED` | 4.50 miles, without waiting for the writer | 5.50 | 5.50 |
| `REPEATABLE READ` | 4.50 miles, without waiting for the writer | 4.50 | 5.50 |
| `SERIALIZABLE` | Reader waited and hit the configured one-second lock timeout | 5.50 | 5.50 |

`READ COMMITTED` suits this workload because readers avoid dirty values and can see newly committed changes on subsequent reads without waiting for an uncommitted writer. The Case 3 runner's application lock and SQL row locks produced 7.50 miles on both copies at all four levels. These single-row trials measure behavior under contention. They do not establish maximum throughput or eliminate replication lag. [MySQL 8.0 isolation levels](https://dev.mysql.com/doc/refman/8.0/en/innodb-transaction-isolation-levels.html)

### Reproducing the checks

Configure `MYSQL_DATABASE=mco2_lab` and `MYSQL_NODE{1,2,3}_HOST=127.0.0.1` in the test process, along with the lab ports and credentials. Apply `database/schema/mco2_distributed_taxi_trips.sql` with `mco2_lab` selected and point the `USE` in `database/schema/02_replication_log.sql`, `database/schema/03_recovery_local_write.sql`, and `database/schema/04_recovery_replay_insert.sql` at `mco2_lab` when loading them. Install the routines on Nodes 2 and 3. Configure the two native inbound channels on Node 1 before inserting seed trips. Run the commands sequentially against an empty pending queue.

```powershell
$env:MCO2_RECOVERY_TEST_ISOLATED = '1'
node --test --test-reporter=tap tests/recovery/failure-recovery.integration.js

node --test --test-reporter=tap tests/concurrency-isolation.integration.js
```

### Design review for the team

- The Case 1 and 2 fix is installed on CCS Cloud. Nodes 2 and 3 have the admin-owned recovery routines. All three app instances served the same updated build, and the three pages responded through each SSH tunnel. The recovery trial results above are from the isolated test cluster.
- Node 1-to-fragment copies in Case 3 and recovery replay are application code. Fragment-to-Node 1 normal replication is native MySQL. The assignment asks for a team-written replication strategy. Describe which direction uses which mechanism and confirm whether the hybrid approach meets the requirement.
- Before the fix, the app's offline flag did not stop native replication. The controlled run confirmed that replay worked when the test paused the applier. The fix uses a session-scoped exception for a synthetic trip and its recovery-log entry. The `sql_log_bin` setting is restored after each routine call, and regular trip changes continue through native replication.
- Each app process has its own in-memory row lock manager. The Case 3 results cover concurrent transactions coordinated by one app instance and do not show that two app instances serialize writes through that same lock. The Trip Browser's normal read path also queries Node 1 directly, while failover reads were demonstrated inside the recovery runner.
- The recovery key and queue changes in `src/lib/server/replication/replicator.js` and `src/lib/server/recovery/recoveryManager.js`, and the new session-scoped recovery routines, were AI-assisted. The replication-log schema was synchronized to the live definition with AI assistance. Review these separately from the AI-assisted test scripts under the brief's different rules for solution code and test code. Record significant prompts and verification steps for the declaration.
