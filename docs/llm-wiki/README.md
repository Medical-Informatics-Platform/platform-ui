# LLM Wiki — Task Router

Stop at a row if its source anchor answers your task. Otherwise read **only the linked `#section`** (never preload whole files). `rg` symbols before reading large files (`statistic-analysis-panel`, `analysis-studio.service`, `algorithm-panel`, `algorithm-table-registry`, `histogram-chart`, `variables-panel`, `src/styles.css`). Paths sit under `src/app/` unless rooted.

| Task | Section | Source anchor |
|---|---|---|
| Routes, guards, auth, XSRF | [Routes](auth.md#routes) · [Auth](auth.md#auth) | `app.routes.ts`, `services/auth.interceptor.ts` |
| Terms / NDA | [Terms](auth.md#terms) | `pages/terms-page/terms-page.component.ts` |
| Account PKCE CLI token | [PKCE](auth.md#pkce) | `pages/account-page/cli-token.ts` |
| JupyterHub `/notebook` | [Hub](auth.md#hub) | `pages/notebook/hub-session.ts` |
| Storage & onboarding | [Storage](auth.md#storage) | `services/guide-onboarding.service.ts` |
| Studio 4-step shell | [Shell](studio.md#shell) | `pages/analysis-studio/analysis-studio.component.ts` |
| Variables, browser, histogram empty | [Variables](studio.md#variables) | `pages/analysis-studio/visualisations/histogram/histogram-data.ts#histogramEmptyReason` |
| Filters & preprocessing | [Filters](studio.md#filters) | `pages/analysis-studio/shared/filter-config-modal/filter-config-modal.component.ts#exportFilterLogic` |
| Derived columns (Cat/K-means/PCA) | [Derived](studio.md#derived) | `services/analysis-studio.service.ts#requestableTransformations` |
| Algo roles, params, Run/Save | [Execution](studio.md#execution) | `services/algorithm-rules.service.ts`, `pages/analysis-studio/execution-panel/` |
| Result pipeline, mappers, charts | [Pipeline](algorithms.md#pipeline) · [Registries](algorithms.md#registries) | `core/algorithm-mappers.ts`, `pages/analysis-studio/algorithm-panel/algorithm-result/` |
| PDF / CSV / ZIP exports | [Exports](algorithms.md#exports) | `services/pdf-export.service.ts#analysisTables`, `services/csv-export.service.ts#exportAnalysisZip` |
| Dashboard views, query, cap | [Views](dashboard.md#views) · [List](dashboard.md#list) | `pages/analyses-dashboard/dashboard-query.utils.ts#updateDashboardQuery`, `services/analyses-dashboard.service.ts#hydrateAnalyses` |
| Studies & Groups | [Studies](dashboard.md#studies) | `services/studies.service.ts`, `pages/analyses-dashboard/study/` |
| Styling, tokens, dead-code CSS | [Styling](ops.md#styling) | `DESIGN.md`, `src/styles.css`, `scripts/check-dead-code.mjs` |
| Runtime flags & proxy | [Env](ops.md#env) | `services/runtime-env.service.ts`, `src/assets/env.js` |
| Docker, Nginx & CSP | [Docker](ops.md#docker) | `Dockerfile`, `docker-entrypoint.sh`, `nginx.conf.template` |
| Vitest, Playwright E2E, CI | [Testing](ops.md#testing) | `e2e/fixtures.ts`, `e2e/analysis-studio-api.ts` |

Optional lookups (only when browsing unknown names): [Endpoints](ref/endpoints.md#services) · [Services/models/`core`](ref/symbols.md#services) · [31-algo map](ref/symbols.md#algorithm-registry-map) · [45 components](ref/components.md#shell-account-terms-notebook)
