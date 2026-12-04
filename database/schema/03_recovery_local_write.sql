-- Run in mysql batch mode without --force as a database admin on Nodes 2 and 3.
-- Stop if SET SESSION sql_log_bin fails. The routine definitions must stay local.
USE mco2_distributed;
SET @previous_sql_log_bin = @@SESSION.sql_log_bin;
SET SESSION sql_log_bin = 0;

-- Replace any copies created under an app login during an incomplete install.
DROP PROCEDURE IF EXISTS commit_recovery_write;
DROP PROCEDURE IF EXISTS mark_recovery_write_applied;

DELIMITER $$
CREATE PROCEDURE commit_recovery_write(
  IN p_tx_id VARCHAR(64),
  IN p_source VARCHAR(5),
  IN p_operation VARCHAR(6),
  IN p_trip JSON
)
SQL SECURITY DEFINER
BEGIN
  DECLARE previous_sql_log_bin BOOLEAN DEFAULT @@SESSION.sql_log_bin;
  DECLARE demo_trip_id BIGINT UNSIGNED;
  DECLARE pickup_at DATETIME(6);
  DECLARE dropoff_at DATETIME(6);
  DECLARE pickup_location INT;
  DECLARE dropoff_location INT;
  DECLARE distance DECIMAL(10,2);
  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    ROLLBACK;
    SET SESSION sql_log_bin = previous_sql_log_bin;
    RESIGNAL;
  END;

  SET demo_trip_id = JSON_VALUE(p_trip, '$.trip_id' RETURNING UNSIGNED);
  SET pickup_at = JSON_VALUE(p_trip, '$.tpep_pickup_datetime' RETURNING DATETIME(6));
  SET dropoff_at = JSON_VALUE(p_trip, '$.tpep_dropoff_datetime' RETURNING DATETIME(6));
  SET pickup_location = JSON_VALUE(p_trip, '$.PULocationID' RETURNING SIGNED);
  SET dropoff_location = JSON_VALUE(p_trip, '$.DOLocationID' RETURNING SIGNED);
  SET distance = JSON_VALUE(p_trip, '$.trip_distance' RETURNING DECIMAL(10,2));

  IF demo_trip_id IS NULL OR demo_trip_id NOT BETWEEN 4611686018427387904 AND 9223372036854775807
      OR pickup_at IS NULL OR p_source IS NULL OR p_source NOT IN ('node2', 'node3')
      OR (p_source = 'node2') <> (pickup_at < '2025-01-17 00:00:00')
      OR p_tx_id IS NULL OR p_tx_id NOT LIKE 'S4-C1-local-%'
      OR p_operation IS NULL OR p_operation NOT IN ('INSERT', 'UPDATE') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Expected a recovery demo trip on its owning fragment';
  END IF;

  -- Only this session and this demo transaction bypass the native replication channels.
  SET SESSION sql_log_bin = 0;
  START TRANSACTION;
  IF p_operation = 'INSERT' THEN
    INSERT INTO taxi_trips (trip_id, tpep_pickup_datetime, tpep_dropoff_datetime,
      PULocationID, DOLocationID, trip_distance)
    VALUES (demo_trip_id, pickup_at, dropoff_at, pickup_location, dropoff_location, distance);
  ELSE
    UPDATE taxi_trips SET trip_distance = distance
    WHERE trip_id = demo_trip_id AND tpep_pickup_datetime = pickup_at;
    IF ROW_COUNT() <> 1 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Expected one changed recovery demo trip';
    END IF;
  END IF;

  INSERT INTO replication_log (tx_id, source_node, target_node, operation, trip_id, payload_json)
  VALUES (p_tx_id, p_source, 'node1', p_operation, demo_trip_id, p_trip);
  COMMIT;
  SET SESSION sql_log_bin = previous_sql_log_bin;
  SELECT LAST_INSERT_ID() AS lsn;
END$$

CREATE PROCEDURE mark_recovery_write_applied(
  IN p_lsn BIGINT UNSIGNED,
  IN p_source VARCHAR(5)
)
SQL SECURITY DEFINER
BEGIN
  DECLARE previous_sql_log_bin BOOLEAN DEFAULT @@SESSION.sql_log_bin;
  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    ROLLBACK;
    SET SESSION sql_log_bin = previous_sql_log_bin;
    RESIGNAL;
  END;

  -- These entries were written only on the fragment and have no native copy on Node 1.
  SET SESSION sql_log_bin = 0;
  UPDATE replication_log
  SET status = 'APPLIED', applied_at = NOW()
  WHERE lsn = p_lsn AND source_node = p_source AND target_node = 'node1'
    AND status = 'PENDING' AND tx_id LIKE 'S4-C1-local-%';
  SET SESSION sql_log_bin = previous_sql_log_bin;
END$$
DELIMITER ;

SET SESSION sql_log_bin = @previous_sql_log_bin;
