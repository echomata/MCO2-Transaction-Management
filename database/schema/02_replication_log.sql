-- Step 4 Recovery Log table for mco2_distributed (run on Node 1, Node 2, and Node 3)
USE mco2_distributed;

CREATE TABLE IF NOT EXISTS `replication_log` (
  `lsn` bigint unsigned NOT NULL AUTO_INCREMENT,
  `tx_id` varchar(64) NOT NULL,
  `source_node` enum('node1','node2','node3') NOT NULL,
  `target_node` enum('node1','node2','node3') NOT NULL,
  `operation` enum('INSERT','UPDATE','DELETE') NOT NULL,
  `trip_id` varchar(24) NOT NULL,
  `payload_json` json NOT NULL,
  `status` enum('PENDING','APPLIED','FAILED') NOT NULL DEFAULT 'PENDING',
  `created_at` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `applied_at` datetime(6) DEFAULT NULL,
  -- Each source assigns its own LSNs, and Node 1 receives logs from both fragments.
  PRIMARY KEY (`lsn`, `source_node`),
  UNIQUE KEY `uq_rep_source_target_trip` (`source_node`, `target_node`, `trip_id`),
  KEY `idx_rep_target_status_lsn` (`source_node`, `target_node`, `status`, `lsn`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
