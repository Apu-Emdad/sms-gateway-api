# Database Schema

PostgreSQL, managed with Prisma. `prisma/schema.prisma` implements this design. The gateway tables are added in issue #2.

## Conventions

- Table and column names are `snake_case`; tables are plural. Prisma models are `PascalCase` singular and map to them with `@@map` / `@map`.
- Every table has two ids: `id bigserial` (primary key, used by foreign keys and joins) and `uid text default generate_uid()` (a unique 10-character random id from `0-9a-zA-Z`, the only id exposed by the API).
- Timestamps are `timestamp(3)` (no time zone). Prisma always stores them in UTC.
- Fixed value sets are Postgres enums, named in `PascalCase` like their Prisma enums. Values that grow over time are `text`.
- No soft deletes.

## Adding a table

1. Add the model to `prisma/schema.prisma`, following the conventions above.
2. Create the migration with `yarn migrate:dev --create-only --name <name>`, review the SQL, then apply it with `yarn migrate:dev`.
3. Document the table here.
