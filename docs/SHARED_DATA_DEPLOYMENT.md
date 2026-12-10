# Antirecurso shared-data deployment

Status: **development and production completed on 24 September 2026**. Both API and web applications run on the NEI shared PostgreSQL and MinIO services. Both old Antirecurso Supabase stacks and their exact obsolete volumes were deleted. All four Coolify applications are healthy and auto deployments are enabled. Backup setup and write freezes were excluded at the user's request.

Reviewed implementation PRs: [API dev #106](https://github.com/Nucleo-Estudantes-Informatica-ISEP/antirecurso-api-adonis/pull/106), [web dev #186](https://github.com/Nucleo-Estudantes-Informatica-ISEP/antirecurso/pull/186), [API conflict fix #109](https://github.com/Nucleo-Estudantes-Informatica-ISEP/antirecurso-api-adonis/pull/109), [API dev to main #107](https://github.com/Nucleo-Estudantes-Informatica-ISEP/antirecurso-api-adonis/pull/107), [web dev to main #187](https://github.com/Nucleo-Estudantes-Informatica-ISEP/antirecurso/pull/187). All merged. No implementation PR remains to merge.

This final guide is in [documentation PR #112](https://github.com/Nucleo-Estudantes-Informatica-ISEP/antirecurso-api-adonis/pull/112) into `dev`; normal review and subsequent reviewed `dev` to `main` promotion remain for the documentation only.

## Private environment files

Complete, separate files are on the VPS at `/data/nei-shared/antirecurso-migration/`: `api-dev.env`, `web-dev.env`, `api-prod.env`, `web-prod.env`. They are root-readable only (mode 0600). Retrieve each privately from your machine, outside any Git checkout:

```sh
umask 077
mkdir -p "$HOME/antirecurso-private-env"
for name in api-dev web-dev api-prod web-prod; do
  ssh -o PasswordAuthentication=no -i ~/.ssh/ovh-dinis ubuntu@92.222.128.99 \
    "sudo cat /data/nei-shared/antirecurso-migration/$name.env" \
    > "$HOME/antirecurso-private-env/$name.env"
done
```

Never paste these files into chat or a PR. API files retain `APP_KEY`, AuthNEI/ZITADEL, CORS, limiter and session settings. Web files retain AuthNEI client and signing settings. Dev and production use different DB and S3 credentials.

| Setting | Scope | Current value or action |
| --- | --- | --- |
| `DB_URL` | API runtime | Environment's restricted `antirecurso_*_runtime` connection to shared PostgreSQL. |
| `DB_SCHEMA` | API runtime | `antirecurso`. |
| `DB_SSL`, `DB_SSL_REJECT_UNAUTHORIZED` | API runtime | `false`, `true`; private Docker network has SSL disabled. |
| `S3_ENDPOINT` | API runtime | `http://minio-gbheij1ljds8nrhfgdf9teeo:9000`. |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | API runtime | Environment's bucket-scoped identity. Never put these in web variables or browser code. |
| `S3_BUCKET` | API runtime | Dev `antirecurso-dev-notes`; production `antirecurso-prod-notes`. Both private. |
| `SHARED_DATA_NETWORK` | API Compose interpolation | `gbheij1ljds8nrhfgdf9teeo`. |
| `RUN_MIGRATIONS` | API runtime | `false` after one-time migration; currently `false` in both environments. |
| `DB_MIGRATION_URL` | API runtime during migration only | Schema-owning migrator connection was used for first deployment. Now empty/removed; never expose it to the running API. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET` | Old API runtime | Removed. |
| `NEXT_PUBLIC_BASE_URL`, `NEXT_PUBLIC_PROTECTED_API_BASE_URL` | Web build time and runtime | Use the environment-specific values in its web file. Rebuild web after changing either. |
| `API_BASE_URL`, AuthNEI variables | Web runtime | Preserve environment-specific values in its web file. |
| `NODE_ENV` | Web runtime | `production`; do not set as a Coolify build-time variable, because pnpm otherwise omits required Tailwind build dependencies. |

Both repositories deploy from `/compose.yml`. API Compose joins existing external network `gbheij1ljds8nrhfgdf9teeo`; web Compose needs no shared-data network change. No shared service Compose edit was needed. The shared PostgreSQL host is `postgres-gbheij1ljds8nrhfgdf9teeo:5432`.

## Development deployment — completed

1. Reviewed API #106 and web #186 merged into `dev`. Auto deployment was held until Coolify variables and shared-data network were ready.
2. Coolify API `n720pqanpld76hs83cfiph9q` and web `k6voaig2rin9tjbcmxve7lnf` received their respective `api-dev.env` and `web-dev.env` values. API used the `antirecurso_dev` DB, `antirecurso` schema, and `antirecurso-dev-notes` bucket. API `dev` deployed before web `dev`.
3. Source app tables and Adonis migration history were copied; logical Supabase Storage was empty. Schema migrator ran once, then `RUN_MIGRATIONS=false` and the migrator URL was removed from the API runtime.
4. Counts of all 19 app tables matched source. Authenticated dev flows passed per user, as did public 200/protected 401, private-object 403, S3 put/get/delete and cross-bucket denial. Temporary test data was removed.
5. Old service `ku1xccoddzlol2fverxgfnpv`, its 14 stack containers (including Auth, Realtime, PostgREST, Studio, Storage, Analytics/Logflare and Vector), network, route, and `/data/coolify/services/ku1xccoddzlol2fverxgfnpv` directory were removed. Deleted exact volumes: `ku1xccoddzlol2fverxgfnpv_deno-cache`, `ku1xccoddzlol2fverxgfnpv_supabase-db-config`, `ku1xccoddzlol2fverxgfnpv_supabase-db-data`. Post-retirement health and S3 put/get/delete passed. Auto deployments are enabled.

Running revisions: API `a14a56d`, web `d9eb8b4`. Direct rollback to old dev Supabase ended when its volumes were deleted.

## Production deployment — completed

1. Reviewed API #109 resolved newer AuthNEI changes, then reviewed API #107 and web #187 promoted `dev` into `main`. Production auto deployments stayed disabled while configuration and data refresh finished.
2. Coolify API `z4eyxsfkuk2xmdw0hyauncy5` and web `fwv5qhmkgez0xsigjg84sbzd` received `api-prod.env` and `web-prod.env`. API uses `antirecurso_prod.antirecurso` as `antirecurso_prod_runtime` and private bucket `antirecurso-prod-notes`. API `main` deployed before web `main`.
3. Source changes after staging (two users, one pending-account row, one exam-state row, two note updates) were reconciled before deployment. All 19 table counts and ordered row SHA-256 streams matched immediately before cutover (891,195 rows total), as did all 17 sequence values. The one-time migration added the 20th Adonis migration record and removed legacy user auth columns. The API then ran with `RUN_MIGRATIONS=false` and no usable migrator URL.
4. Supabase RLS copied with the app tables denied access to the restricted runtime role; RLS was disabled **only** on the 19 target app tables. Runtime then read 1,952 users, 20 migrations and 283 retained password-reset records. Runtime lacks schema CREATE and dev DB access. The production web build required `NODE_ENV` to be runtime-only.
5. User confirmed authenticated production login, PDF upload, invalid-PDF rejection, promotion, signed download, deletion, and study/exam/review passed. Final source/target check found 17 unchanged tables byte-equivalent by ordered CSV SHA-256; users matched on all retained columns. The extra target migration and two advanced sequences reflected the schema change and cleaned-up smoke tests. No test rows/files remained.
6. Source bucket `notes` and target bucket `antirecurso-prod-notes` each held `RCOMP.pdf`: 2,754,323 bytes, `application/pdf`, SHA-256 `f8f3b25659ed6c71eacdd8c7fe083368461603ab09ad18fa7d4a10b2a2d1d5ae`. Twelve note rows (IDs 17, 19–29) already lacked files at source and were preserved. Sixteen note URLs point to external SharePoint/Drive resources; none points to Supabase. No production app or old-service scheduled tasks used Supabase.
7. Old service `t4kck0w4w4kg404w84swc0o8`, its Auth, Realtime, PostgREST, Studio, Storage, Vector, and other stack containers, route, network, and `/data/coolify/services/t4kck0w4w4kg404w84swc0o8` directory were removed. Coolify's deletion job left stopped containers and volumes, so those exact resources were removed manually. Deleted volumes: `t4kck0w4w4kg404w84swc0o8_supabase-db-config` and `t4kck0w4w4kg404w84swc0o8_supabase-db-data`.
8. After retirement, web/API/public subjects returned HTTP 200, protected API returned 401, anonymous private S3 read returned 403, and authorized read of `RCOMP.pdf` still matched SHA-256. API/web and shared PostgreSQL/MinIO containers were healthy. Production auto deployments are enabled.

Running revisions: API `2f344716`, web `7bcb7df0`. Deleting the production source volumes ended direct rollback to old Supabase. For future application rollback, deploy a reviewed earlier application revision against the shared services and reconcile any data written since that revision; the deleted source stack cannot serve as a rollback target. No deployment or configuration step remains for the user.

## Post-migration note preservation inventory (Issue #161)

Reconciled on **9 December 2026** against production `antirecurso_prod.antirecurso.notes` (28 rows; `antirecurso_dev` has 0 rows) and private MinIO bucket `antirecurso-prod-notes`. A root-readable (`0600`) pre-write snapshot of `antirecurso.notes` (all 28 rows) was saved in the restricted VPS migration directory (`/data/nei-shared/antirecurso-migration/`).

### Preservation rules and serving behavior

- `POST /notes/:id/view` prefers a verified private S3 object (`distribution/notes/<upload_id>`) and issues a five-minute signed same-origin URL when present, while retaining `notes.url` as external source provenance and falling back to `notes.url` when no private object exists or storage is unconfigured.
- Every preserved note receives its own distinct `upload_id` and matching `note_uploads` ownership record (so future `PATCH /notes/:id` replacements and account deletion clean up every owned copy without false shared-asset conflicts); `notes.url`, `user_id`, `subject_id`, `views`, and `created_at` remain untouched.
- Original surviving assets are never deleted: `antirecurso-prod-notes/RCOMP.pdf` was copied (not moved) to Note `#24`'s distribution key and remains intact at the bucket root.

### Preserved and recovered private copies (7 rows)

All seven objects in `antirecurso-prod-notes` were verified by re-download for exact byte length, `Content-Type: application/pdf`, PDF header signature (`%PDF-1.4` / `%PDF-1.7`), `%%EOF` trailer, SHA-256 digest, and HTTP `403` on anonymous bucket access. Corresponding ownership rows were recorded in `antirecurso.note_uploads` for all seven `upload_id` values.

- **Approval and permissions basis**: Note `#24` was recovered directly from NEI's own previously uploaded `RCOMP.pdf` object in `antirecurso-prod-notes`. Notes `#9`–`#14` are author-submitted Google Drive PDFs already published in the Antirecurso catalogue with link sharing enabled; preservation into NEI private storage was explicitly approved by the NEI repository maintainer on **9 December 2026** (recorded in restricted NEI operator records alongside the pre-write snapshot and author contact mapping), retaining each note's original `notes.url` provenance, author attribution, and `note_uploads` ownership so the author's removal/account-deletion rights remain enforceable.

| Note ID | Subject | Title | Source & provenance | Target `distribution/notes/<upload_id>` | Bytes | SHA-256 |
| --- | --- | --- | --- | --- | --- | --- |
| `9` | `amata` | Resumos de AMATA | Google Drive PDF (`notes.url` retained) | `148ca153-f5e5-42a2-a72b-f0bcbccbd9e8` | `28307321` | `da9feb345e2d1f8dc16d8ed46027583c4285308eb8a75b8c2c4333468b0d8408` |
| `10` | `prcmp` | Resumos de PRCMP | Google Drive PDF (`notes.url` retained) | `347f4d59-16c9-4a6f-891d-e2b451f9e64e` | `1211208` | `2e5cc9c2681a16a846afab8792d18e7af3f67547e3504a01dfba4375f4cb148a` |
| `11` | `algan` | Resumos de ALGAN | Google Drive PDF (`notes.url` retained) | `b62af91a-a3ab-42a7-8128-0c90bf415b3b` | `15768965` | `5531f385e46173d333e6c26a7d723962ac4292d2ae8ac958a2f8b34ef860fd8c` |
| `12` | `mdisc` | Resumos Exame Parcial MDISC | Google Drive PDF (`notes.url` retained) | `cc3049a2-de75-4aae-aa43-28bc7ec1281b` | `6838255` | `18052233f698c5fd6c0390a16f89e1fc2801f530946320423b246f0788ddf002` |
| `13` | `mdisc` | Resumos Teste MDISC | Google Drive PDF (`notes.url` retained) | `850d0a38-fc4b-449f-a44b-df827e6350b9` | `626258` | `d3a77ec7dc48f07c023f09af5b03fb43d3c1feeda970e0c89aca018ae2b9a6d8` |
| `14` | `pprog` | Resumos Teste PPROG | Google Drive PDF (`notes.url` retained) | `55e2dcce-8bfe-4938-81c7-b84c69d90437` | `452898` | `15d3fe8a0f4f6683bd0d96a9c21038ac3805b8055ddd1e5e2407c893e89ee575` |
| `24` | `rcomp` | Resumos de RCOMP [PDF] | Recovered from surviving `antirecurso-prod-notes/RCOMP.pdf` (146 pages, Microsoft Word export, original kept) | `ff291af2-db82-4bd8-b717-761d38d92311` | `2754323` | `f8f3b25659ed6c71eacdd8c7fe083368461603ab09ad18fa7d4a10b2a2d1d5ae` |

Note `#24` serves immediately in production (no `notes.url` precedence conflict). Notes `#9`–`#14` continue serving via their retained `notes.url` until the `POST /notes/:id/view` precedence change is promoted to `main` and deployed, at which point they switch automatically to private signed URLs while keeping `notes.url` intact.

### External SharePoint Word sources pending owner/ISEP export (10 rows)

All ten external SharePoint rows point to ISEP tenant Word documents (`myisepipp-my.sharepoint.com/:w:`). Rows `#3`–`#8`, `#15`, and `#16` also carry legacy missing Supabase `upload_id` values; `POST /notes/:id/view` falls back to `notes.url` whenever no object exists at `distribution/notes/<upload_id>`. Owner account mapping stays in restricted operator records (look up `notes.user_id` in production when following up).

| Note ID | Subject | Title | Existing `upload_id` (stale/missing) | Probe result (2026-12-09) | Follow-up |
| --- | --- | --- | --- | --- | --- |
| `2` | `scomp` | Resumos de SCOMP | _none_ | Redirects to ISEP Microsoft 365 login (`login.microsoftonline.com`) | Confirm permission and obtain PDF export from the note owner (or authorized ISEP tenant session); store under a fresh unique `upload_id` + `note_uploads` row while retaining `notes.url` (paired with `#23`). |
| `3` | `rcomp` | Resumos de RCOMP | `e8c04c11-b9f7-49c3-b72a-2c1b245e68dd` | Redirects to ISEP Microsoft 365 login | Keep linked SharePoint Word provenance (`notes.url`); PDF counterpart is already recovered on Note `#24` (do not share `upload_id`). |
| `4` | `sgrai` | Resumos de SGRAI | `6e93eb76-efa4-4b6c-9667-c8feedc5e063` | Redirects to ISEP Microsoft 365 login | Same as `#2`; store PDF export under row's own `upload_id` + `note_uploads` row or keep paired with `#22` once recovered. |
| `5` | `algav` | Resumos de ALGAV | `e44aab83-0180-49fe-82d0-4044f8979ad8` | Redirects to ISEP Microsoft 365 login | Same as `#4` (paired with `#28`). |
| `6` | `asist` | Resumos de ASIST | `1017357e-9a6a-487b-80f6-2eeebf91d113` | Redirects to ISEP Microsoft 365 login | Same as `#4` (paired with `#27`). |
| `7` | `lprog` | Resumos de LPROG | `01d10dba-e533-43b9-8630-8e4291449b65` | Redirects to ISEP Microsoft 365 login | Same as `#4` (paired with `#25`). |
| `8` | `arqsi` | Resumos de ARQSI | `7ef0b335-3bba-455f-9cbb-63f50e15889e` | Redirects to ISEP Microsoft 365 login | Same as `#4` (paired with `#20`). |
| `15` | `infor` | Resumos de INFOR | `e1c90e7c-f17d-4f70-b02e-aade7008dcb0` | SharePoint error: `Sorry, you cannot access this document. Please contact the person who shared it with you.` | Contact the note owner to restore sharing or supply approved PDF export (paired with `#21`). |
| `16` | `corga` | Resumos de Corga | `71b12a51-7550-4623-87a2-7ad45d272fd3` | SharePoint error: `Sorry, you cannot access this document. Please contact the person who shared it with you.` | Contact the note owner to restore sharing or supply approved PDF export (paired with `#26`). |
| `18` | `gesta` | Resumos de GESTA | _none_ | Redirects to ISEP Microsoft 365 login | Same as `#2` (paired with `#29`). |

### Unresolved missing private PDFs pending owner recovery (11 rows)

These eleven rows had no object in Supabase Storage before migration and no external `notes.url`. Their metadata rows and original `upload_id` values remain intact; no record was deleted. When any PDF is recovered from its original owner, validate with `application/pdf` + `%PDF-` + `<= 64 MiB`, upload to `distribution/notes/<upload_id>`, verify the downloaded SHA-256, and backfill its `note_uploads` ownership row.

| Note ID | Subject | Title | Expected `distribution/notes/<upload_id>` | Pages | Follow-up |
| --- | --- | --- | --- | --- | --- |
| `17` | `corga` | Resumos 2ª Parte | `0601eb0d-bb38-4750-8eef-6e41ba2ec689` | `10` | Contact original author of Note `#17` (via restricted production record) to recover PDF and upload to existing `upload_id`. |
| `19` | `prcmp` | Resumos PRCMP | `e2a2dab7-cc99-4d10-b343-69af30f444b5` | `17` | Contact original author of Note `#19` (via restricted production record) to recover scanned PDF and upload to existing `upload_id`. |
| `20` | `arqsi` | Resumos de ARQSI [PDF] | `2abec841-4c13-4b55-a8f3-ad89fd8d412b` | `40` | Paired with SharePoint Note `#8`; request PDF export from note owner and upload to existing `upload_id`. |
| `21` | `infor` | Resumos de INFOR [PDF] | `b40b6b4b-cdc4-4c3d-acbf-cf6639af132c` | `13` | Paired with SharePoint Note `#15` (currently access-denied); request PDF from note owner. |
| `22` | `sgrai` | Resumos de SGRAI [PDF] | `78cc9adb-7288-4867-a49f-00faf35365c4` | `13` | Paired with SharePoint Note `#4`; request PDF export from note owner. |
| `23` | `scomp` | Resumos de SCOMP [PDF] | `f05534f9-bc80-4104-9378-f62dfdd64976` | `112` | Paired with SharePoint Note `#2`; request PDF export from note owner. |
| `25` | `lprog` | Resumos de LPROG [PDF] | `669d9f64-032f-4599-b78e-3f0085756bec` | `39` | Paired with SharePoint Note `#7`; request PDF export from note owner. |
| `26` | `corga` | Resumos de Corga [PDF] | `e336a4af-6565-42ed-b182-4f3287b6a4dc` | `19` | Paired with SharePoint Note `#16` (currently access-denied); request PDF from note owner. |
| `27` | `asist` | Resumos de ASIST [PDF] | `7f6c548c-3f77-40b6-9042-8835be392308` | `131` | Paired with SharePoint Note `#6`; request PDF export from note owner. |
| `28` | `algav` | Resumos de ALGAV [PDF] | `4355d065-1eef-478c-bf34-68a5f863caf1` | `39` | Paired with SharePoint Note `#5`; request PDF export from note owner. |
| `29` | `gesta` | Resumos de GESTA [PDF] | `3b338b3f-4181-4f48-b37c-d5be27774a6c` | `100` | Paired with SharePoint Note `#18`; request PDF export from note owner. |

### Post-deploy production smoke checklist

After promoting the `POST /notes/:id/view` change from `dev` to `main`:

1. Call `POST /notes/9/view` through `POST /notes/14/view` with an authenticated session and confirm each returns `/api/protected/notes/:id/file?expires=...&signature=...`, streams `application/pdf` (via the web proxy `/api/protected/notes/:id/file?...` or directly against the API at `GET /notes/:id/file?...` with the same query string), and retains its original Google Drive `url` on `GET /subjects/:subject_id/notes`.
2. Call `POST /notes/24/view` and confirm signed download streams the 146-page `RCOMP.pdf` copy while `antirecurso-prod-notes/RCOMP.pdf` remains present.
3. Call `POST /notes/3/view` (stale `upload_id` + SharePoint `url`) and confirm HTTP `200` external SharePoint fallback.

## Course-unit catalogue verification and rename record (Issue #163)

Verified on **10 December 2026** against the authoritative public ISEP curriculum pages and both deployed PostgreSQL catalogues (`antirecurso_prod` and `antirecurso_dev`).

### Authoritative curriculum sources

- **LEI — Licenciatura em Engenharia Informática (ISEP)**: [`https://www.isep.ipp.pt/Course/Course/26`](https://www.isep.ipp.pt/Course/Course/26) (Registo DGES `R/A-EF 840/2011/AL02`, Processo A3ES `ACEF/2425/0213022`, valid `2025-07-31` to `2031-08-31`; 30 course units).
- **ALGAV rename and credit transfer**. The ISEP accreditation submission explicitly names the change on [PDF page 7](https://portal.isep.ipp.pt/intranet/info/PublicDocumentDownload.aspx?f=1765269#page=7) and records ALGAV credit transfer to IARTI on [PDF page 126](https://portal.isep.ipp.pt/intranet/info/PublicDocumentDownload.aspx?f=1765269#page=126). The [DGES study plan](https://www.dges.gov.pt/simges/public/www/cursos/18353) lists IARTI in the first semester of year three for 5 ECTS.
- **MEI — Mestrado em Engenharia Informática (ISEP)**: [`https://www.isep.ipp.pt/Course/Course/87`](https://www.isep.ipp.pt/Course/Course/87) (41 course units across branches/semesters).

### Production catalogue map (`antirecurso_prod.antirecurso.subjects`, 17 rows)

Sixteen of seventeen production rows already matched the authoritative ISEP LEI/MEI course-unit names character-for-character. Only `id = 1` (`Algoritmia Avançada`, `slug = 'algav'`) changed in the current LEI 3.º Ano / 1.º Semestre curriculum (`modal85528`: **Inteligência Artificial**, acronym `IARTI`, 5 ECTS, 1T/1TP/2PL, RUC Carlos Ramos).

Before modifying either database, root-readable (`0600`) CSV snapshots of `antirecurso.subjects` were saved on the VPS at `/data/nei-shared/antirecurso-migration/subjects-prod-pre-163-2026-12-10.csv` (17 rows) and `/data/nei-shared/antirecurso-migration/subjects-dev-pre-163-2026-12-10.csv` (8 rows). With repository maintainer authorization on **10 December 2026**, `id = 1` was updated transactionally in place (`UPDATE subjects SET name = 'Inteligência Artificial', slug = 'iarti', updated_at = now() WHERE id = 1 AND slug = 'algav'`). Every `subjects.id` and every dependent row count remained unchanged.

| Subject ID | Slug | Official ISEP Name | Curricular Programme & Placement | `year` | Associations Preserved (`Q / QT / Notes / Answers / Scores / States / Attempts`) | Status |
| ---: | --- | --- | --- | ---: | --- | --- |
| `1` | `iarti` _(was `algav`)_ | Inteligência Artificial _(was Algoritmia Avançada)_ | LEI — 3.º Ano, 1.º Semestre (`modal85528`) | `2022` | `41 / 1 / 2 / 4058 / 441 / 7 / 0` | Renamed in place; verified live |
| `2` | `arqcp` | Arquitetura de Computadores | LEI — 2.º Ano, 1.º Semestre (`modal85515`) | `2022` | `360 / 1 / 0 / 4681 / 335 / 14 / 0` | Verified exact match |
| `3` | `asist` | Administração de Sistemas | LEI — 3.º Ano, 1.º Semestre (`modal85525`) | `2022` | `778 / 1 / 2 / 16213 / 575 / 4 / 0` | Verified exact match |
| `4` | `odsoft` | Organização do Desenvolvimento de Software | MEI — 1.º Ano, 1.º Semestre (`modal88865`) | `2022` | `88 / 1 / 0 / 68 / 23 / 2 / 0` | Verified exact match |
| `5` | `prcmp` | Princípios da Computação | LEI — 1.º Ano, 1.º Semestre (`modal85509`) | `2022` | `122 / 1 / 2 / 5210 / 494 / 18 / 0` | Verified exact match |
| `6` | `rcomp` | Redes de Computadores | LEI — 2.º Ano, 2.º Semestre (`modal80762`) | `2022` | `600 / 1 / 2 / 11767 / 629 / 19 / 0` | Verified exact match |
| `7` | `scomp` | Sistemas de Computadores | LEI — 2.º Ano, 2.º Semestre (`modal80763`) | `2022` | `127 / 1 / 2 / 10694 / 566 / 23 / 0` | Verified exact match |
| `8` | `sgrai` | Sistemas Gráficos e Interação | LEI — 3.º Ano, 1.º Semestre (`modal85530`) | `2022` | `302 / 1 / 2 / 6799 / 438 / 3 / 0` | Verified exact match |
| `9` | `lprog` | Linguagens e Programação | LEI — 2.º Ano, 2.º Semestre (`modal80761`) | `2023` | `0 / 0 / 2 / 0 / 0 / 0 / 0` | Verified exact match |
| `10` | `arqsi` | Arquitetura de Sistemas | LEI — 3.º Ano, 1.º Semestre (`modal85526`) | `2023` | `0 / 0 / 2 / 0 / 0 / 0 / 0` | Verified exact match |
| `11` | `amata` | Análise Matemática | LEI — 1.º Ano, 1.º Semestre (`modal85507`) | `2023` | `0 / 0 / 1 / 0 / 0 / 0 / 0` | Verified exact match |
| `12` | `algan` | Álgebra Linear e Geometria Analítica | LEI — 1.º Ano, 1.º Semestre (`modal85505`) | `2023` | `0 / 0 / 1 / 0 / 0 / 0 / 0` | Verified exact match |
| `13` | `mdisc` | Matemática Discreta | LEI — 1.º Ano, 2.º Semestre (`modal80752`) | `2023` | `0 / 0 / 2 / 0 / 0 / 0 / 0` | Verified exact match |
| `14` | `pprog` | Paradigmas da Programação | LEI — 1.º Ano, 2.º Semestre (`modal80753`) | `2023` | `0 / 0 / 1 / 0 / 0 / 0 / 0` | Verified exact match |
| `15` | `infor` | Informática nas Organizações | LEI — 3.º Ano, 2.º Semestre (`modal80771`) | `2023` | `0 / 0 / 2 / 0 / 0 / 0 / 0` | Verified exact match |
| `16` | `corga` | Comportamento Organizacional | LEI — 3.º Ano, 2.º Semestre (`modal80770`) | `2023` | `0 / 0 / 3 / 0 / 0 / 0 / 0` | Verified exact match |
| `17` | `gesta` | Gestão | LEI — 3.º Ano, 1.º Semestre (`modal85527`) | `2023` | `0 / 0 / 2 / 0 / 0 / 0 / 0` | Verified exact match |

### Development catalogue alignment (`antirecurso_dev.antirecurso.subjects`, 8 rows)

`antirecurso_dev` previously stored lowercase slugs (`algav`, `asist`, `odsoft`, `rcomp`, `scomp`, `sgrai`, `arqcp`, `prcmp`) as display `name` values across its 8 question-bearing rows (`id = 1..8`, `year = 2024`). All eight rows were updated transactionally in place to their official ISEP display names (and `id = 1` `slug` updated from `algav` to `iarti`), preserving every ID and question/question-type count (`21, 717, 87, 429, 63, 89, 119, 56`).

### API, web, and mobile reference audit

- **API (`antirecurso-api-adonis`)**: All foreign keys (`question_types`, `questions`, `notes`, `answers`, `scores`, `exam_states`, `exam_attempts`) reference `subjects.id`. Display names in `GET /subjects`, `GET /subjects/:id`, `GET /subjects/:id/notes`, `GET /notes/:id`, `GET /subjects/:id/scoreboard/:mode`, `GET /exams`, `GET /exams/:id`, `GET /exams/pending`, `GET /user/scores`, `GET /user/answers`, and `GET /admin/exams` are resolved dynamically from `subjects`.
  - Updated `app/services/exams/exam_config.ts` and `app/services/stats_service.ts` to share `normalizeSubjectSlug()` with `algav -> iarti` aliasing so realistic-exam rules and subject stats (`exam_weight`, `min_grade`) work identically for both `iarti` and legacy `algav`.
  - Updated `SubjectsController.index()` to order deterministically by `id ASC` so in-place PostgreSQL updates do not reorder catalogue responses, and updated `GET /admin/exams` to group by `(subjects.id, subjects.name)` ordered by `subjects.id ASC`.
- **Web (`antirecurso`)**: Exam, note, scoreboard, stats, and admin note pages (`/exams`, `/notes`, `/scoreboard`, `/stats/[id]`, `/admin/notes`, `NoteModal`, `/admin`) fetch subjects dynamically from the API, display `{subject.name}` and `{subject.slug}`, and key routes, dropdown values, shuffle seeds, and local exam-state storage on numeric `subject.id`. No web code change is required. Historical release notes in `src/app/(guest)/changelog/page.tsx` intentionally keep `ALGAV` as historical provenance.
- **Mobile (`antirecurso-mobile`)**: Subject study, notes, and rankings screens fetch `/subjects` dynamically, filter by `subject.name`, and route by numeric `subject.id`. No mobile code change is required.

### Unresolved academic-owner decisions and rollout notes

1. **Question bank scope & mis-tagged `exam` labels for `id = 1` (`iarti`)**: Production `subject_id = 1` holds 41 questions (`21` tagged `exam = 'algav'`, `20` tagged `exam = 'scomp'`), covering legacy ALGAV/Prolog/search material rather than the newly added `Inteligência Artificial` modules (neural networks/deep learning, computer vision, robotics, NLP, generative AI/LLMs, ethics). Content verification, `exam` tag cleanup, and syllabus expansion remain for the academic owner under `#136`, `#120`, and `#119`.
2. **Legacy note titles on `id = 1`**: Notes `#5` (`Resumos de ALGAV`) and `#28` (`Resumos de ALGAV [PDF]`) retain their author-submitted titles (pending owner/SharePoint recovery under `#161`); confirm with the academic owner whether to keep historical titles or update them after recovery.
3. **Realistic-exam and grade parameters for `iarti`**: `iarti` retains the prior `algav` configuration (`5` questions, `1/4` penalty, `5` minimum options, `exam_weight: 0.5`, `min_grade: 7.5`) until the academic owner confirms whether `Inteligência Artificial` uses different grading/exam parameters.
4. **Catalogue `year` column semantics**: Stored `subjects.year` values (`2022`/`2023` in production, `2024` in dev) reflect catalogue-entry creation year rather than curricular year (`1.º–3.º Ano`) and were left untouched.

### Production realistic-exam cutover

The production slug changed at **08:17:46 UTC on 10 December 2026**, before the API rollout. Until the new API is deployed, the older API asks for 10 questions with zero penalty and uses the default minimum grade (9.5). A five-answer ALGAV draft submitted to that version can fail count validation.

A read-only PostgreSQL audit at **08:29:17 UTC** found zero realistic attempt snapshots, zero active realistic saved states, one completed realistic saved state from before the rename, and zero realistic submissions for subject 1 since the rename. The production API request log contained 34 completed requests since the rename and no exam generation, submission, or state-save requests at the time of inspection. No persisted scores or exam records required correction at that point. The database audit cannot see progress held only in a browser or mobile client.

The updated API grades owner-scoped 10-question snapshots from the fallback window using the original zero-penalty rule and replays completed results without applying the scoreboard contribution again. Five-question generation and submissions use the restored IARTI rule. Clients with 10-question progress and no attempt ID need to start a new realistic exam after rollout because the API cannot verify which rule generated their questions.

### Post-deploy production smoke checklist (Issue #163)

After promoting from `dev` to `main`:

1. Call `GET /subjects` and `GET /subjects?with_questions=true` and confirm `id = 1` appears first (`id` ascending) as `{"id": 1, "name": "Inteligência Artificial", "slug": "iarti", "year": 2022}`.
2. Call `GET /exams/generate/1?mode=realistic` and confirm 5 questions are returned.
3. Call `GET /subjects/1/stats` with an authenticated session and confirm `exam_weight: 0.5` and `min_grade: 7.5`.
4. Confirm `/exams`, `/notes`, `/scoreboard`, and `/admin/notes` on the web app display `Inteligência Artificial` / `IARTI` with all existing notes, questions, and scoreboard totals (`4058+` answers) intact.
5. Recheck realistic `exam_attempts`, `exam_states`, and `answers` for subject 1 from the recorded slug change through the production deployment time. Record snapshot lengths, pending/completed status, and counts of new submissions grouped by detail-row count and whether they contribute to the scoreboard. Review aggregate API generation, submission, and state-save logs for the same interval. Keep existing results and scoreboard totals as graded and document any affected record that requires a separately reviewed correction.
