# Antirecurso API

A robust backend API built with AdonisJS 7 for the Antirecurso platform. It provides RESTful endpoints to manage users, subjects, questions, exams, notes, comments, scores, and admin-managed events, persisting all data to a NEI shared PostgreSQL database.

## Key Features

- **Subject & Question Management**: Endpoints for retrieving, creating, and updating subjects, question types, and multiple-choice options.
- **Exams System**: Generate practice exams, verify answers, and track user scores.
- **Notes & Comments**: Allow users to upload, view, and comment on educational materials.
- **Events Management**: Admin endpoints for listing, creating, and updating platform events.
- **User Engagement**: Track scores, answer history, and content likes.
- **Bearer Authentication**: ZITADEL-issued access tokens protect authenticated and admin routes.
- **Health Check**: Native `/` endpoint to verify application liveness.

---

## Tech Stack

- **Language**: TypeScript 6
- **Framework**: AdonisJS 7
- **Database**: PostgreSQL 16 (NEI shared service)
- **ORM**: Lucid ORM
- **Validation**: VineJS
- **Authentication**: Custom Bearer-token validation for ZITADEL OIDC access tokens
- **Testing**: Japa
- **Linting & Formatting**: ESLint and Prettier

---

## Prerequisites

- Node.js 25
- npm with the committed `package-lock.json`
- Access to PostgreSQL and a private S3 bucket.
- ZITADEL issuer and audience details if you need to exercise authenticated routes locally.

### Node 25 compatibility

Upstream `braces` receives a hash-checked local depth-limit patch during install;
see [dependency security](docs/DEPENDENCY_SECURITY.md) for production exposure,
reported advisories and scheduled audit triage. Keep install scripts enabled.

| Component | Node 24 (previous) | Node 25 (current) |
| --- | --- | --- |
| Build and runtime image | `node:24-alpine` | `node:25-alpine` |
| CI runtime | 24 | 25 |
| Node type definitions | `@types/node` 24 | `@types/node` 25 |
| Verification | Existing CI baseline | Lint, typecheck, tests, migrations, build, audit, Docker build |

---

## Getting Started

### 1. Clone the Repository

```bash
git clone <your-repository-url>
cd antirecurso-api-adonis
```

### 2. Install Dependencies

```bash
npm ci
```

### 3. Environment Setup

Copy .env.example to .env. Set restricted runtime DB credentials, DB schema, private S3 credentials, and AuthNEI issuer/audience. Use a separate migration identity only when applying migrations. Never use PostgreSQL admin or MinIO root credentials in the API.

For Coolify values and deployment order, see [shared data deployment](./docs/SHARED_DATA_DEPLOYMENT.md).

### 4. Database Setup

Once your `.env` file is populated with the database credentials, execute all the existing migrations to materialize the schema:

```bash
node ace migration:run
```

Native clients can opt into immutable snapshots, idempotent grading and revision-controlled cloud saves; see [API contract](docs/API.md#exams). Stored UUIDs are scoped to authenticated owners, with an atomic limit of 20 unfinished attempts per owner. At capacity, generation evicts the least recently active unfinished attempt and its linked draft; an owner-only discard endpoint also clears abandoned attempts. Generation reclaims stale unfinished snapshots. Schedule `node ace exams:prune-attempts` daily to remove stale unfinished snapshots and standalone drafts across owners. Both use `EXAM_RETENTION_DAYS` (default 30). Run with `--dry-run` first to preview the counts. See [cleanup and scheduling](docs/DATABASE_SCHEMA.md#scheduled-exam-cleanup). Completed snapshots remain for the account/subject lifetime, preserving exact replay and historical review; there is no time-based trimming. Reviewed corrections affect newly generated attempts; existing snapshots/results and scoreboard contributions keep the original key (no automatic regrade). Deploy all pending migrations before mobile; owner-scope migration preconditions, maintenance-window locks and rollback limits are documented in the [schema reference](docs/DATABASE_SCHEMA.md#immutable-attempt-recovery-and-cloud-revisions). Existing web/installed clients remain compatible.

Completed snapshots require ongoing capacity planning; see the [storage budget and monitoring queries](docs/DATABASE_SCHEMA.md#completed-attempt-storage-budget) for explicit workload assumptions and one/five-year estimates.

This applies the complete, versioned migration history, including pending-account and shared rate-limit state. Do not rely on a hard-coded table count; `node ace migration:status` is authoritative.

You can verify the status of the migrations at any time using:

```bash
node ace migration:status
```

#### Apply academically reviewed question corrections

For a fresh local database, run `node ace migration:run` then `node ace db:seed`
with `NODE_ENV=development` (or `test`). This creates a labelled synthetic subject,
question type and question with options; no academic approval is claimed. Repeats
reuse the same fixture identities. Production seeding is refused. See
[local fixtures](./docs/QUESTION_IMPORT.md)
for the reviewed-content workflow and fixture limits.

Raw question banks are candidates only. The legacy and AI seeders refuse production publication;
use the reviewed importer after migrations and manual subject/type bootstrap. Stable identity updates existing records,
metadata is retained, and full question/option text is stored beyond 255 characters.

```bash
node ace questions:import reviewed-batch.json
node ace questions:import reviewed-batch.json --apply
node ace questions:import reviewed-batch.json
```

First command is a dry-run; apply records recoverable before/after snapshots in one
transaction. Repeat must report only unchanged entries. See [the reviewed import workflow](docs/QUESTION_IMPORT.md)
for separate academic sign-off, manual bootstrap, identity mapping, format, duplicate checks and recovery.
Review fields are unauthenticated operator notes; the importer does not verify approval. Never
apply production changes without explicit authorization and a verified backup.

#### RCOMP candidate question bank

`database/data/ai_generated/rcomp` contains 2,715 AI-generated RCOMP candidates. `rcomp` is excluded from raw-bank discovery, so generic seeding cannot publish it. Academic review and the reviewed-import handoff remain tracked in [#171](https://github.com/Nucleo-Estudantes-Informatica-ISEP/antirecurso-api-adonis/issues/171), under [#123](https://github.com/Nucleo-Estudantes-Informatica-ISEP/antirecurso-api-adonis/issues/123).

#### SCOMP candidate question bank

`database/data/ai_generated/scomp` contains 1,545 AI-generated SCOMP candidates (509 true/false, 1,036 multiple choice). No seeder reads this directory, so these raw candidates are never published by seeding. Academic review is required before any publication through the reviewed import.

### 5. Start Development Server

Run the AdonisJS development server with Hot Module Replacement (HMR) enabled:

```bash
npm run dev
```

Open [http://localhost:3333](http://localhost:3333) in your browser. You should receive a JSON response `{ "status": "ok" }`, confirming the API is running.

---

## Documentation

- [API reference](./docs/API.md)
- [Database schema reference](./docs/DATABASE_SCHEMA.md)

Use these two documents as the source of truth for request contracts, response shapes, relationships, and database constraints.

The events feature is covered by these admin-only routes:

- `GET /events`
- `POST /events/new`
- `PATCH /events/:id`
- `DELETE /events/:id`

---

## Architecture

### Directory Structure

```text
├── app/
│   ├── controllers/      # Route controllers (Exams, Notes, Events, Users, Subjects, etc.)
│   ├── exceptions/       # Custom application exceptions
│   ├── models/           # Lucid ORM models mapping to PostgreSQL tables
│   ├── middleware/       # HTTP middleware (e.g., auth, admin checks)
│   └── validators/       # VineJS validation schemas
├── config/
│   ├── database.ts       # Lucid ORM and PostgreSQL connection configuration
│   ├── auth.ts           # Authentication configuration
│   └── ...
├── database/
│   ├── data/             # Question banks (questions.json, ai_generated/<subject>/*.json)
│   ├── migrations/       # Schema definition files
│   └── seeders/          # Synthetic local fixtures; production uses questions:import
├── start/
│   ├── env.ts            # Environment variable validation
│   ├── routes.ts         # All application endpoint definitions
│   └── kernel.ts         # Global and named middleware registration
├── tests/                # Japa test suite
└── bin/                  # Entry points (server.js, console.js)
```

### Request Lifecycle

1. A request hits the AdonisJS router (`start/routes.ts`).
2. Global and route-specific middleware (`app/middleware/`) execute (e.g., authentication).
3. The specific Controller (`app/controllers/`) processes the request payload, typically validating it using VineJS.
4. Controller invokes Lucid Models (`app/models/`) to interact with the shared PostgreSQL database.
5. The response is serialized to JSON and sent back to the client.

### Key Components

**Database and storage**

- Lucid uses restricted PostgreSQL credentials and the configured schema search path.
- StorageService uses bucket-scoped S3 credentials. API proxies PDF transfers; MinIO remains private.
- Reviewed legacy account approvals and access-token revocation are described in [the database schema](docs/DATABASE_SCHEMA.md#legacy-account-recovery-and-session-revocation).
- Browser upload and download links expire after five minutes and require AuthNEI login.

**Authentication (ZITADEL Bearer Tokens)**

- Authenticated routes use [`app/middleware/auth_middleware.ts`](./app/middleware/auth_middleware.ts), which validates Bearer tokens against the configured ZITADEL issuer.
- Optional-auth routes use [`app/middleware/optional_auth_middleware.ts`](./app/middleware/optional_auth_middleware.ts) so the same endpoint can return user-aware fields like `is_liked`.
- Authenticated routes require a valid access token for the AntiRecurso project audience. They do not require a separate `student` role. Admin-only routes additionally pass through [`app/middleware/admin_middleware.ts`](./app/middleware/admin_middleware.ts) and require the validated shared-project AuthNEI `admin` role.
- Token verification is implemented in [`app/services/auth/zitadel_auth_service.ts`](./app/services/auth/zitadel_auth_service.ts), including normalized issuer, configured audience, RSA signature/JWKS rotation, lifetime, subject, and verified-email checks. If identity fields are loaded from UserInfo, its subject must match the signed access-token subject.

### Database Schema

The full table-by-table schema, constraints, deletion rules, and ER diagram live in [Database schema reference](./docs/DATABASE_SCHEMA.md).

---

## Environment Variables

See [.env.example](./.env.example) and [shared data deployment](./docs/SHARED_DATA_DEPLOYMENT.md). DB_URL is the runtime identity; DB_MIGRATION_URL is a separate schema owner used only for migrations. S3 credentials are server-side only. Preserve existing AuthNEI settings.

## Available Scripts

| Command                  | Description                                |
| ------------------------ | ------------------------------------------ |
| `npm run dev`            | Start the development server with HMR      |
| `npm run build`          | Compile TypeScript into `build/` directory |
| `npm run start`          | Run the compiled application               |
| `npm run test`           | Run the Japa test suite                    |
| `npm run lint`           | Run ESLint                                 |
| `npm run format`         | Run Prettier and format files              |
| `npm run typecheck`      | Validate TypeScript compilation            |
| `node ace migration:run` | Run pending database migrations            |
| `node ace list:routes`   | View all defined API routes                |

---

## Testing

The project uses [Japa](https://japa.dev/) for testing.

### Running Tests

```bash
# Run the entire test suite
npm run test

# Alternatively, using the ace CLI
node ace test
```

Test files are located in the `tests/` directory.

For regressions and security fixes, prefer TDD: add the focused failing Japa test first, implement the smallest correction, then refactor with all suites green. Repository-wide requirements are in [`AGENTS.md`](./AGENTS.md).

---

## Deployment

Follow [shared data deployment](./docs/SHARED_DATA_DEPLOYMENT.md). Review API and web PRs into dev, deploy and verify development, then promote reviewed dev into main. The API uses /compose.yml and the shared-data Docker network.

Legacy account recovery is an exception to the usual API-first order. Deploy the compatible
web release first and verify that a pending account opens the recovery page. Then deploy
this API and verify that the recovery `403` opens the same page. The previous web release
only opens recovery from a successful pending session response. See the [recovery response contract](./docs/API.md#common-response-and-error-rules).

## Troubleshooting

Check the running container DB identity, current_schema(), bucket name, health endpoint, and migration status. Keep source Supabase until data and file verification passes. DB_SSL=false applies only to the private Docker network.

## AuthNEI shared-project authorization

The API treats ZITADEL/AuthNEI as the source of truth for authorization. Bearer tokens must have a
valid signature, normalized configured issuer, unexpired lifetime, and at least one audience from the
required `AUTH_ALLOWED_AUDIENCES` list. Only RSA `RS256`, `RS384`, and `RS512` signatures are
accepted.

The web client must request `urn:zitadel:iam:org:project:id:<AUTH_PROJECT_ID>:aud` (alongside
`openid email profile offline_access`). The API authorizes the resulting signed `aud` claim rather
than trusting a client-supplied scope string.

Only `admin` is retained in normalized application roles. Authenticated application routes accept
valid identities with the AntiRecurso audience and verified email; they do not require a `student`
role. Account-resolution and resource-ownership checks still apply. Admin middleware and controller
checks additionally require `admin` from validated AuthNEI claims. Other role names do not grant
separate application privileges. AuthNEI owns the current name, email, verification state, picture,
and roles. Local name, email, and verification columns are synchronized lookup/search caches,
never authorization inputs.

Roles are read only from the claim selected by `AUTH_ROLE_CLAIM`, which defaults to
`urn:zitadel:iam:org:project:roles`. Set it to the shared NEI Platform project's claim name when
using that project's admin assertions. When a project-specific claim is configured, other project
claims and the generic claim cannot grant admin access.

## CI/CD gate

Every PR to `main` uses `npm ci` and must pass lint, typecheck, Japa tests, migrations against isolated PostgreSQL, production build and dependency audit, a non-root production Docker image, and Gitleaks. Green CI does not prove deployment: confirm the deployed SHA, migration status, `GET /`, exact CORS behavior, shared limits, storage promotion, and owner/admin boundaries after rollout.

Account deletion, comment reporting/blocking, admin moderation and upload-owner rollout: [Mobile safety contracts](docs/MOBILE_SAFETY.md).
