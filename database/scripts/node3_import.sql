USE mco2_distributed;

-- Use only on a fresh seed table before enabling replication.
LOAD DATA LOCAL INFILE 'C:/Users/Justin Miguel/Documents/mco2/node3_taxi_trips.csv'
INTO TABLE taxi_trips
FIELDS TERMINATED BY ','
ENCLOSED BY '"'
LINES TERMINATED BY '\n'
IGNORE 1 ROWS
(
    tpep_pickup_datetime,
    tpep_dropoff_datetime,
    PULocationID,
    DOLocationID,
    trip_distance,
    trip_id
);
SHOW COUNT(*) WARNINGS;
