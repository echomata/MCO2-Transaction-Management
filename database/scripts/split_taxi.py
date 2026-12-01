import argparse
import csv
from contextlib import ExitStack
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory


COLUMNS = (
    "tpep_pickup_datetime",
    "tpep_dropoff_datetime",
    "PULocationID",
    "DOLocationID",
    "trip_distance",
)
CUTOFF = date(2025, 1, 17)
DEFAULT_SOURCE = Path.home() / "Documents" / "mco2" / "taxi_trips.csv"


def split(source, output_dir):
    filenames = {node: f"node{node}_taxi_trips.csv" for node in (1, 2, 3)}
    counts = dict.fromkeys(filenames, 0)
    output_dir.mkdir(parents=True, exist_ok=True)

    with TemporaryDirectory(dir=output_dir) as temp_dir:
        with ExitStack() as files:
            input_file = files.enter_context(source.open(encoding="utf-8-sig", newline=""))
            rows = csv.reader(input_file, strict=True)
            if next(rows, None) != list(COLUMNS):
                raise ValueError("Expected the five taxi trip columns in the original order")

            writers = {}
            for node, name in filenames.items():
                output = files.enter_context(
                    (Path(temp_dir) / name).open("w", encoding="utf-8", newline="")
                )
                writers[node] = csv.writer(output, lineterminator="\n")
                writers[node].writerow([*COLUMNS, "trip_id"])

            for trip_id, row in enumerate(rows, start=1):
                if len(row) != len(COLUMNS) or not all(row):
                    raise ValueError(f"Missing or extra trip fields on CSV line {rows.line_num}")
                try:
                    pickup_date = date.fromisoformat(row[0][:10])
                except ValueError as error:
                    raise ValueError(f"Invalid pickup date on CSV line {rows.line_num}") from error
                fragment = 2 if pickup_date < CUTOFF else 3
                keyed_row = [*row, trip_id]
                writers[1].writerow(keyed_row)
                writers[fragment].writerow(keyed_row)
                counts[1] += 1
                counts[fragment] += 1

        for name in filenames.values():
            (Path(temp_dir) / name).replace(output_dir / name)

    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Assign shared trip IDs and split the taxi CSV.")
    parser.add_argument("source", nargs="?", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--output-dir", type=Path)
    args = parser.parse_args()
    counts = split(args.source, args.output_dir or args.source.parent)
    for node, count in counts.items():
        print(f"Node {node}: {count:,} trips")
