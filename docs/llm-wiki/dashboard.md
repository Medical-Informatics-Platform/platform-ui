# Analyses Dashboard & Studies

Owned by `src/app/pages/analyses-dashboard/`, `src/app/services/analyses-dashboard.service.ts`, and `src/app/services/studies.service.ts`.

## Views
`AnalysesDashboardComponent` coordinates 4 child areas under `src/app/pages/analyses-dashboard/`:
- List: `analysis-list/analysis-list.component.ts` + `analysis-search/` + `shared/analysis-status/`.
- Detail: `analysis-detail/analysis-detail.component.ts` (`AlgorithmResultComponent`, rename, share/copy via `core/share.utils.ts`, edit/duplicate to `/analysis-studio`, PDF/ZIP export).
- Study Canvas: `study/study.component.ts`.
- Compare: `analyses-compare/analyses-compare.component.ts` (side-by-side results + `compareDiffRows`, sectioned by Study groups or per-algorithm when Ungrouped).
- Guide: `guide/analyses-dashboard-guide.component.ts` (registers with `GuideLauncherService`, auto-start key `mip.guide.experiments-dashboard.autostarted`).

**URL query state** (`dashboard-query.utils.ts#readDashboardQuery`, `updateDashboardQuery`): uses `window.history.replaceState` + `popstate` listeners so filter/tab/page edits never restart router resolution or spam history:
- `AnalysesDashboardComponent`: `analysis` (legacy `experiment`), `study` (legacy `folder`), `compare` (CSV UUIDs).
- `AnalysesListComponent`: `tab` (`mine|shared`), `page`, `q`, `date`, `algo`, `author`, `variable`, `status`, `shared`, `sort` (`ANALYSIS_SORTS` in `analysis-search/analysis-filter.model.ts`: `created-desc`, `created-asc`, `name-asc`, `name-desc`, `status-desc`, `algorithm-asc`).

## List
`AnalysesDashboardService` (`analyses-dashboard.service.ts`, `analyses-dashboard.service.spec.ts`):
- **Server-paginated vs client-filtered fallback (`getUserAnalyses`)**:
  - Server filters `page, size, mine, notMine, includeShared, orderBy, descending, algorithm, shared`.
  - Any unsupported filter (`query`, `author`, `variable`, `status !== 'any'`, `datePreset !== 'any'`) triggers `needsClientFiltering()` -> `loadAllAnalyses()`: fetches pages of `50` in parallel up to `MAX_FULL_LOAD_PAGES = 50` (**`FULL_LOAD_HISTORY_CAP = 2,500`** runs per `mine|shared` scope) into `allAnalysesCache`.
  - **Cap invariant**: if `serverPages > 50`, `historyTruncated` becomes `true` so UI discloses truncation. Never hide `historyTruncated` without backend filtering. `invalidateListCache()`, `upsertAnalysis()`, `deleteAnalysis()` clear `allAnalysesCache`.
- **Optimistic delete with rollback**: `deleteAnalysis(id, onDeleted)` removes immediately, calls `DELETE /services/analyses/:uuid`, runs `onDeleted` (-> `StudiesService.pruneAnalysis(id)`) on success, or restores previous signals + sets `ErrorService` on failure.
- **Share & rename**: `PATCH /services/analyses/:uuid` with `{ shared }` (`toggleAnalysisShare`) or `{ name }` (`updateAnalysisName`); `analysisRequest` is immutable.
- **Off-page hydration**: `hydrateAnalyses(ids)` fetches study members missing from the loaded page via `forkJoin(fetchAnalysisById)`, drops `404`s (`core/http-error.utils.ts#isNotFoundError`), and **rethrows** other errors.
- **Own-scope creator pickers**: `listKMeansAnalyses()` and `listPcaAnalyses()` force `onlyMine = true` so users never replay another user's clusters/components.
- **Mapping & labels**: `analyses-dashboard.mapper.ts#mapBackendToFrontend` maps `BackendAnalysis` -> `Analysis`; `AnalysisLabelService` caches domain `LabelMap` and `EnumMaps`.

## Studies
`StudiesService` (`studies.service.ts`, `studies.service.spec.ts`, test double `pages/analyses-dashboard/studies.testing.ts`):
- **Server mirror invariant**: PostgreSQL behind `/services/studies` is the sole source of truth (no browser storage). Every write replaces the study in `studies` signal with the returned `BackendStudy`, except `deleteStudy()`, which returns `void` and filters the local signal. `setActiveUser(user)` uses username as cache key + monotonic `loadToken` to drop stale responses.
- **Strict 1-level partition**: inside a study, a run sits in **at most one** `AnalysisGroup`. `PATCH /members/:analysisId/group` moves atomically (`{ groupId }`) or ungroups (`{ groupId: null }`); deleting a group returns members to implicit `Ungrouped` without deleting runs.
- **Name rules**: whitespace collapsed, max 60 chars. HTTP `409` maps to `null` (`createStudy`/`createGroup`) or `false` (`renameStudy`/`renameGroup`); all other errors rethrow.
- **Pruning invariant**: studies hold `analysisIds: string[]` only. Call `pruneAnalysis(id)` **only** on confirmed delete or real `404` — never prune against the visible paginated dashboard page.
- **Drag-and-drop**: `core/analysis-drag.utils.ts` (`ANALYSIS_DRAG_MIME`, `beginAnalysisDrag`, `isAnalysisDrag`, `droppedAnalysisId`, `leavesDragZone`).
