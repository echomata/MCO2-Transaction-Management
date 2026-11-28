# Local datasets

Place the original MCO1 dataset in `raw/` and generated datasets or fragments in `processed/`. Their contents are ignored by Git. Create those folders locally if they are absent after cloning.

Record the dataset source, selected columns, row counts, fragmentation criterion, and import procedure here when decided. Commit reproducible import scripts under `database/scripts/`, schema SQL under `database/schema/`, and small sample-data SQL under `database/seeds/`.

Do not commit full database dumps or real credentials.
