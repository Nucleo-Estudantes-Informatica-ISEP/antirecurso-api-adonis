# PostgreSQL schema audit

Scope and baseline: [#81](https://github.com/Nucleo-Estudantes-Informatica-ISEP/antirecurso-api-adonis/issues/81) against `dev` at `7d3d9b2`. The [schema reference](DATABASE_SCHEMA.md) describes the resulting relationships.

## Integrity and normalization

| Area | Finding and decision |
| --- | --- |
| Question taxonomy | A question carries both a subject and a subject-scoped type. The subject ID is the direct key for bank queries and subject cascades. A composite foreign key now requires the type to belong to that subject. |
| Options and answer details | The grader and importers address a choice by question and stored option key. Enforce one ASCII uppercase letter or digit per option key and unique `(question_id, "order")`. This prevents case collisions in the grader’s normalized lookup. A detail's selected option must belong to its question. Deleting the option clears just `option_id`, preserving the detail and its stored grade. Deleting the question or answer still cascades. |
| Exam-state binding | The previous foreign key checked only owner and attempt UUID. The new key also requires the same subject and mode. An unbound legacy state can still have a null attempt, and deleting an attempt still cascades to its bound state. State revisions must be positive. An attempt can be unfinished with neither replay field or completed with both a request hash and a result object. |
| Event windows | The API already rejects an end date earlier than the start date. A row check also covers concurrent edits and direct writes. The PATCH endpoint returns its existing 400 error if a concurrent edit causes that check to fail. Same-day events remain valid. |
| Per-attempt and cumulative scores | `answers.score` is the rounded historical grade. `scores` stores a cumulative total and per-user/subject visibility. The [scoreboard](../app/controllers/subjects_controller.ts) computes averages from answers and uses the score row for visibility. Keep those different semantics and the existing owner/subject uniqueness. Recomputing either from mutable questions would change historical grades. |
| Snapshots and derived progress | Attempt snapshots and committed results intentionally preserve original content and idempotent replay after bank edits or deletion. Saved-state JSON is versioned, and progress counts are derived when the API saves it. Keep payload shape, answer membership, grading and lifecycle rules in the existing transactional services. A historical answer-detail subject constraint would require duplicating the answer subject or a cross-table trigger on live bank data. The [verification service](../app/services/exams/exam_verification_service.ts) already checks live subjects or grades against the bound snapshot. |
| Existing uniqueness | Per-answer question details, per-user/subject scores, per-user/note likes, question/user reports, import keys and per-owner/subject/mode state already have unique keys. Subject slugs have alias and normalization rules in [exam configuration](../app/services/exams/exam_config.ts). Decide canonical slug identity and reconcile aliases before enforcing slug uniqueness. A note storage key may have legacy shared references. Keep URL and upload ID for source provenance and storage fallback. |
| Identity and deletion | [#76](https://github.com/Nucleo-Estudantes-Informatica-ISEP/antirecurso-api-adonis/issues/76) and [PR #101](https://github.com/Nucleo-Estudantes-Informatica-ISEP/antirecurso-api-adonis/pull/101) own AuthNEI consolidation. Password, persisted admin and remember-token fields are already gone. Name, email and verification state remain synchronized lookup caches. Preserve local owner IDs, nullable AuthNEI subject identifiers on legacy user rows, pending-link records and the unused `password_reset_codes` records retained for [migration verification](SHARED_DATA_DEPLOYMENT.md#production-deployment--completed). Review their retention with the data owner before deleting them. Account deletion explicitly deletes owned answers before the user row. The schema's separate user-FK action remains `SET NULL`, and reviewer deletion still clears reviewer references. |

The three composite foreign keys need unique referenced column sets. The companion keys on `question_types`, `options` and `exam_attempts` provide those targets. Existing primary keys and `exam_attempts(user_id, id)` still enforce their original identities. The stronger foreign keys replace the three previous references.

The admin update and reviewed importer require the configured grading key to identify a choice. Generation excludes questions whose correct key has no matching choice. Verification checks the live bank for legacy submissions and checks the original choices for ungraded snapshots. Ungraded snapshots with ambiguous or invalid keys or no correct choice return 409 and can be discarded. Completed snapshots still replay their recorded result. Applying a reverse foreign key from `questions.correct_option` to `options` would change question-first writes and option deletion. Preserve legacy `random` answer modes and historical scores. Reconcile their meanings before introducing stricter bounds or enumerations.

## Query plans

Compared `EXPLAIN (ANALYZE, BUFFERS)` before and after the two migrations on isolated PostgreSQL 16.15. Synthetic data contained 2,000 users, 17 subjects, 100,000 answers, 800,000 answer details, 34,000 score rows, 5,100 questions, 20,400 options, 29 notes and 100 likes. The planner used normal settings and current statistics. The counts below are shared buffers hit or read at the top execution node, excluding planning. Production selectivity, cache residency and timings may differ.

| Query and caller | Before | After |
| --- | --- | --- |
| Owner exam page, 10 newest, [exams controller](../app/controllers/exams_controller.ts) | Sequential scan and sort, 1,743 buffers | Ordered `answers_owner_history_idx` scan, 13 buffers. The same prefix supports owner deletion and history counts. |
| Subject and mode scoreboard, 30 entries, [subjects controller](../app/controllers/subjects_controller.ts) | Sequential answers scan, 2,053 buffers overall | Index-only answers scan using `answers_subject_scoreboard_idx`, 326 overall. Grouping and sorting by grade still run on the qualifying rows. |
| Subject scoreboard across all modes, 30 entries | Sequential answers scan, 2,047 buffers overall | Index-only answers scan using the same subject prefix, 340 overall. |
| Subject's total submissions, same endpoint | Sequential scan, 1,740 buffers | Index-only scan on the same subject prefix, 33 buffers. |
| Questions for one subject, [exam generation](../app/services/exams/exam_generation_service.ts) | Sequential scan of 5,100 rows, 68 buffers | Bitmap scan via `questions_subject_idx` for 300 matching rows, 70 buffers. The fixture distributes those rows over most heap pages. The index also covers subject cascades. |
| Options for ten questions, exam generation and verification preloads | Sequential scan, 170 buffers | Bitmap scan via `options_question_order_unique`, 28 buffers. |
| Find answer details for a deleted question, or for a deleted option and its question | Parallel sequential scans, 6,612 buffers each | `answer_questions_question_option_idx`, 160 and 147 buffers respectively. |
| Subject notes and their likes, [notes controller](../app/controllers/notes_controller.ts) | One buffer per sequential scan | One buffer per sequential scan. Keep the existing `(user_id, note_id)` key for toggles. Reassess the subject filter and reverse like preload with staging plans if volume grows. |

The existing `scores(user_id, subject_id)` serves point lookups. The sample scoreboard scanned the score visibility rows and the user table, so the benchmark isolates which part the new answers index improves. Consider a separate scoreboard visibility index only if measurements on the deployed workload justify it. Most other unindexed reverse foreign keys belong to lower-volume tables or infrequent maintenance paths. Recheck them against real deletion plans as those tables grow.

## Rollout and rollback

Both migrations are transactional. The first builds the query indexes, the second validates the constraints and replaces the old foreign keys. Each waits at most five seconds for any lock acquisition. The second migration can hold exclusive table locks while PostgreSQL scans and builds keys. Rehearse on an isolated staging copy with production-like data and write traffic drained. Schedule a maintenance window, confirm a restorable backup, and explicitly authorize production execution. If staging lock duration exceeds the available window, prepare a separate rollout with concurrent index builds and staged validation. The option foreign key uses column-specific `SET NULL` and requires PostgreSQL 15 or newer.

Run the following read-only preflight with the API's configured schema first in the search path and with preceding migrations through `1792100000001` applied. Each data query should return zero rows. The option checks list noncanonical keys and collisions after ASCII case normalization. Reconcile those against reviewed source material, keeping option IDs and historical selections. For a case-only correction with an unambiguous canonical key, update the option key and any affected question grading key together. For collisions, pause for review of the affected choices, snapshots, and recorded selections before changing either key. An already completed snapshot or grade remains historical evidence. The last query should show the three original foreign keys with the expected columns and delete actions. If names differ or a key is missing, reconcile the schema with the migration history before deployment. Review nonempty results with the data owner using source data or backed-up records. Preserve history and ownership until there is evidence for a correction.

```sql
SHOW server_version_num;
SHOW search_path;

SELECT q.id
FROM questions q LEFT JOIN question_types t ON t.id = q.question_type_id
WHERE t.subject_id IS DISTINCT FROM q.subject_id;

SELECT id, question_id, "order"
FROM options WHERE "order" COLLATE "C" !~ '^[A-Z0-9]$';

SELECT question_id, upper("order" COLLATE "C") AS normalized_order, array_agg(id ORDER BY id)
FROM options GROUP BY question_id, upper("order" COLLATE "C") HAVING count(*) > 1;

SELECT q.id, q.correct_option
FROM questions q
WHERE NOT EXISTS (
  SELECT 1 FROM options o
  WHERE o.question_id = q.id AND o."order" = upper(q.correct_option COLLATE "C")
);

SELECT aq.id
FROM answer_questions aq LEFT JOIN options o ON o.id = aq.option_id
WHERE aq.option_id IS NOT NULL AND o.question_id IS DISTINCT FROM aq.question_id;

SELECT s.id
FROM exam_states s LEFT JOIN exam_attempts a
  ON a.user_id = s.user_id AND a.id = s.attempt_id
WHERE s.attempt_id IS NOT NULL
  AND (a.subject_id IS DISTINCT FROM s.subject_id OR a.mode IS DISTINCT FROM s.mode);

SELECT id FROM exam_states WHERE revision <= 0;

SELECT row_id FROM exam_attempts
WHERE (result IS NULL) <> (request_hash IS NULL)
   OR (result IS NOT NULL AND jsonb_typeof(result) <> 'object');

SELECT id FROM events WHERE end_date < start_date;

SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid IN ('questions'::regclass, 'answer_questions'::regclass, 'exam_states'::regclass)
  AND conname IN ('questions_question_type_id_foreign', 'answer_questions_option_id_foreign',
                  'exam_states_owner_attempt_foreign');
```

With a schema-owning migrator, run `node ace migration:run --force` from the reviewed image or checkout. Use the existing [shared-data deployment configuration](SHARED_DATA_DEPLOYMENT.md) for a one-off migration and keep the migrator URL out of the running API. The migration itself validates the complete data set and aborts its transaction on a conflict. An index migration that already committed remains applied and can be reused on retry. Inspect `node ace migration:status` after a failure before retrying.

After success, verify the migration status and repeat the plan checks with staging data. Smoke an owned history page, a mode-filtered scoreboard, question generation, an attempt-bound state save and discard, and note listing and signed viewing. For schema rollback, use `node ace migration:rollback --step=2 --force` only if both audit migrations are the latest two applied entries. If only the index migration committed and is latest, use `--step=1`. Rehearse rollback and reapply on staging with writes drained. If later migrations are already installed, prepare a rollback that accounts for their dependencies. These down migrations restore the previous foreign keys and remove the additional checks and indexes.
