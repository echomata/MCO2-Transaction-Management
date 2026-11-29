
import pandas as pd

source = r"C:\Users\Justin Miguel\Documents\mco2\taxi_trips.csv"

node2_file = "node2_taxi_trips.csv"
node3_file = "node3_taxi_trips.csv"

first_chunk = True

for chunk in pd.read_csv(source, chunksize=100000):
    chunk["tpep_pickup_datetime"] = pd.to_datetime(
        chunk["tpep_pickup_datetime"]
    )

    node2 = chunk[
        chunk["tpep_pickup_datetime"] < "2025-01-17"
    ]

    node3 = chunk[
        chunk["tpep_pickup_datetime"] >= "2025-01-17"
    ]

    node2.to_csv(
        node2_file,
        mode="w" if first_chunk else "a",
        header=first_chunk,
        index=False
    )

    node3.to_csv(
        node3_file,
        mode="w" if first_chunk else "a",
        header=first_chunk,
        index=False
    )

    first_chunk = False

print("Partitioning complete!")
