-- Run in mysql batch mode without --force as a database admin on Nodes 2 and 3.
USE mco2_distributed;
SET @previous_sql_log_bin = @@SESSION.sql_log_bin;
SET SESSION sql_log_bin = 0;

DROP PROCEDURE IF EXISTS replay_recovery_insert;

DELIMITER $$
CREATE PROCEDURE replay_recovery_insert(IN p_target VARCHAR(5), IN p_trip JSON)
SQL SECURITY DEFINER
BEGIN
  DECLARE previous_sql_log_bin BOOLEAN DEFAULT @@SESSION.sql_log_bin;
  DECLARE replay_trip_id BIGINT UNSIGNED;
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

  SET replay_trip_id = JSON_VALUE(p_trip, '$.trip_id' RETURNING UNSIGNED);
  SET pickup_at = JSON_VALUE(p_trip, '$.tpep_pickup_datetime' RETURNING DATETIME(6));
  SET dropoff_at = JSON_VALUE(p_trip, '$.tpep_dropoff_datetime' RETURNING DATETIME(6));
  SET pickup_location = JSON_VALUE(p_trip, '$.PULocationID' RETURNING SIGNED);
  SET dropoff_location = JSON_VALUE(p_trip, '$.DOLocationID' RETURNING SIGNED);
  SET distance = JSON_VALUE(p_trip, '$.trip_distance' RETURNING DECIMAL(10,2));

  IF replay_trip_id IS NULL OR pickup_at IS NULL OR p_target IS NULL
      OR p_target NOT IN ('node2', 'node3')
      OR (p_target = 'node2') <> (pickup_at < '2025-01-17 00:00:00') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Expected a recovery insert on its owning fragment';
  END IF;

  SET SESSION sql_log_bin = 0;
  START TRANSACTION;
  INSERT INTO taxi_trips (trip_id, tpep_pickup_datetime, tpep_dropoff_datetime,
    PULocationID, DOLocationID, trip_distance)
  VALUES (replay_trip_id, pickup_at, dropoff_at, pickup_location, dropoff_location, distance)
  ON DUPLICATE KEY UPDATE trip_id = replay_trip_id;

  IF NOT EXISTS (
    SELECT 1 FROM taxi_trips
    WHERE trip_id = replay_trip_id AND tpep_pickup_datetime = pickup_at
      AND tpep_dropoff_datetime = dropoff_at AND PULocationID = pickup_location
      AND DOLocationID = dropoff_location AND trip_distance = distance
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Recovery insert conflicts with an existing trip';
  END IF;
  COMMIT;
  SET SESSION sql_log_bin = previous_sql_log_bin;
END$$
DELIMITER ;

SET SESSION sql_log_bin = @previous_sql_log_bin;