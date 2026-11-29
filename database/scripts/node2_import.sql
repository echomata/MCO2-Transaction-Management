USE mco2_distributed;

LOAD DATA LOCAL INFILE 'C:\Users\Justin Miguel\Downloads\node2_taxi_trips.csv'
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
    trip_distance
);