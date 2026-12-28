# API Endpoints (Optional Lookup)

Relative `/services/*` calls use `withCredentialsInterceptor` + Angular XSRF; Hub calls use `JUPYTER_CONTEXT_PATH` (default `/notebook`) via `hub-http.ts#hubFetch`. Static asset fetches (`assets/tos.md`, `/assets/mip-logo.png` in `pdf-export.service.ts#loadImageData`) and direct Keycloak PKCE token exchange (`cli-token.ts`) also hit HTTP/`fetch`.

## Services

| Method | Path | Params / Body | Notes / Caller |
|---|---|---|---|
| `GET` | `/services/activeUser` | — | `User`; excluded from 401/0 interceptor redirect (`auth.service.ts`) |
| `GET` | `/services/oauth2/authorization/keycloak` | `?frontend_redirect=` | Full-page OAuth login (`auth.service.ts`) |
| `POST` | `/services/logout` | form `_csrf` | Full-page sign-out (`auth.service.ts`) |
| `GET` | `/services/auth-config` | — | `{ issuer, clientId }`; 404 hides CLI token UI (`account-page`, `remote-access-guide`) |
| `POST` | `/services/activeUser/agreeNDA` | `{}` | NDA acceptance (`terms-page.component.ts`) |
| `GET` | `/services/data-models` | — | `DataModel[]` incl. `datasetsVariables` (`analysis-studio.service.ts`) |
| `GET` | `/services/specifications/{inputdata,preprocessing,algorithms}` | — | Inputdata, preprocessing, algorithm catalog; no `/services/algorithms` (`analysis-studio.service.ts`) |
| `GET` | `/services/analyses` | `page,size,mine,notMine,includeShared,orderBy,descending[,algorithm,shared]` | `{ analyses, currentPage, totalPages, totalAnalyses }` (`analyses-dashboard.service.ts`) |
| `POST` | `/services/analyses/runs` | `{ name, analysisRequest }` | Studio Run; result kept 24h under `uuid` (`analysis-studio.service.ts`) |
| `POST` | `/services/analyses` | `{ runId, name }` | Save kept run, no re-run; `201` `result: null`; `404` expired (`analysis-studio.service.ts`) |
| `POST` | `/services/analyses/preview` | `{ name, analysisRequest }` | Transient `histogram`, `describe`, `outlier_report`, `kmeans`, `pca` (`loadTransientReport`/`submitPreviewRequest`) |
| `GET`/`PATCH`/`DELETE` | `/services/analyses/:uuid` | PATCH `{ name }` or `{ shared }` | Detail/result; `analysisRequest` immutable; DELETE cascades studies (`analyses-dashboard.service.ts`) |
| `GET`/`POST` | `/services/studies` | POST `{ name, analysisId? }` | `{ studies }` / `BackendStudy`, `409` dup (`studies.service.ts`) |
| `PATCH`/`DELETE` | `/services/studies/:studyId` | PATCH `{ name }` | `BackendStudy` (`409` dup) / `204` (`studies.service.ts`) |
| `POST`/`DELETE` | `/services/studies/:studyId/members[/:analysisId]` | POST `{ analysisId }` | Add/remove member (`studies.service.ts`) |
| `PATCH` | `/services/studies/:studyId/members/:analysisId/group` | `{ groupId }` or `{ groupId: null }` | Move or ungroup (`studies.service.ts`) |
| `POST`/`PATCH`/`DELETE` | `/services/studies/:studyId/groups[/:groupId]` | POST `{ name, analysisId? }`, PATCH `{ name }` | Group CRUD, `409` dup (`studies.service.ts`) |

## Notebook

- `GET /notebook/hub/home` — scrape `xsrf_token` (`hub-http.ts`)
- `GET /notebook/hub/api/user` — session & server `ready`/`pending` (`hub-session.ts`, `jupyterhub-api.ts`)
- `POST /notebook/hub/api/users/:username/server` — start server, retried once on XSRF (`jupyterhub-api.ts`)
- `GET /notebook/hub/login?next=...` — top-level Hub login (`hub-session.ts`)
- `GET /notebook/user/:username/lab` — Lab iframe URL (`jupyterhub-api.ts`)
