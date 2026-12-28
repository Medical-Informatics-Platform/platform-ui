# Auth, Routing, Security & Storage

## Routes
`src/app/app.routes.ts` (all lazy standalone `loadComponent`; prefix helper `core/route-path.utils.ts#isRoutePath`):
- `""`, `**` -> `analyses-dashboard`; legacy aliases `experiments-dashboard` -> `analyses-dashboard`, `experiment-studio` -> `analysis-studio`.
- `/analyses-dashboard`, `/analysis-studio`, `/account`, `/account/remote-access`: `[AuthGuard, TermsGuard]`.
- `/terms`: `[AuthGuard]` only (no `TermsGuard` loop).
- `/notebook`: `canMatch: [notebookEnabledMatch]` (`RuntimeEnvService.notebookEnabled`), `canActivate: [AuthGuard, TermsGuard]`.
- Only two guards exist under `src/app/guards/`: `AuthGuard` and `TermsGuard`.

## Auth
- **Bootstrap**: `AppComponent.ngOnInit()` calls `AuthService.initialize()` -> `GET /services/activeUser` (`User`). Signal `authState` (`'checking' | 'authenticated' | 'unauthenticated'`) + `authState$`.
- **Login**: `AuthGuard` awaits `status !== 'checking'`; unauthenticated calls `AuthService.login(state.url)`. `normalizeRedirectPath()` enforces **same-origin** (cross-origin -> `/analyses-dashboard`), writes `localStorage['redirect_url']`, redirects to `/services/oauth2/authorization/keycloak?frontend_redirect=<encoded>`. First authenticated probe runs `consumeRedirect()` (re-checking same-origin).
- **Logout**: `AuthService.logout()` clears `redirect_url`, sets `unauthenticated`, reads CSRF token via `HttpXsrfTokenExtractor`. If absent, calls `login()`; else submits hidden full-page `POST /services/logout` form (`buildSignOutForm`) with `_csrf`.
- **Interceptor** (`src/app/services/auth.interceptor.ts#withCredentialsInterceptor`):
  - **Bypass rule**: requests already marked `req.withCredentials` OR matching absolute HTTP(S) URLs (`/^https?:\/\//i`) pass straight to `next(req)` — bypassing **both** credential cloning and session-loss handling.
  - Otherwise clones `{ withCredentials: true }`. On `HttpErrorResponse` with `status === 401` OR (`status === 0` while `navigator.onLine`, caused by stale session `302` to IdP failing CORS) on `/services/*` **except `/services/activeUser`**, calls `auth.login(currentPathnameSearchHash)`.
- **XSRF**: configured separately in `src/app/app.config.ts` via `withXsrfConfiguration({ cookieName: 'XSRF-TOKEN', headerName: 'X-XSRF-TOKEN' })`.
- Tests: `auth.service.spec.ts`, `auth.interceptor.spec.ts`, `app.routes.spec.ts`, `e2e/access.spec.ts`.

## Terms
- `TermsGuard` allows if `authenticated && TermsService.hasAgreed(user)`; otherwise awaits `onAuthResolved()`, saves `state.url` in `localStorage['tos_redirect_url']` (if not `/terms`), and routes to `/terms`.
- `TermsPageComponent` fetches static `assets/tos.md` (custom HTML-escaped markdown parser), submits `POST /services/activeUser/agreeNDA` with `{}`, calls `authService.markTermsAccepted()`, and navigates to `TermsService.consumeRedirectUrl() || '/analyses-dashboard'`.

## PKCE
- Files: `src/app/pages/account-page/{account-page.component.ts,cli-token.ts,remote-access-guide/remote-access-guide.component.ts}` (+ `*.spec.ts`).
- `/account` and `/account/remote-access` probe `GET /services/auth-config` (`{ issuer, clientId }`); 404 hides token UI.
- `cliTokenSignInUrl()` stores `{ issuer, clientId, state, verifier }` in `sessionStorage['mip-cli-token-sign-in']` and returns `<issuer>/protocol/openid-connect/auth` (`scope=openid offline_access`, `prompt=login` to force password re-entry even with live SSO, `code_challenge_method=S256`, `redirect_uri=<origin>/account`); `AccountPageComponent` (`account-page.component.ts`) navigates via `window.location.assign()`.
- On return (`isSignInReturn`), `AccountPageComponent` immediately calls `Location.replaceState('/account')` to strip `?code&state`, runs `finishCliTokenSignIn()` (`POST <issuer>/protocol/openid-connect/token`, checks `state`), displays `refresh_token` **once** in `cliToken` signal (never stored), and clears it in `ngOnDestroy()`.
- Requires `crypto.subtle` (HTTPS/localhost) and nginx CSP `${KEYCLOAK_ORIGIN}` in `connect-src`/`frame-src`.

## Hub
- Files: `src/app/pages/notebook/{notebook.component.ts,hub-session.ts,hub-http.ts,jupyterhub-api.ts}` (+ `*.spec.ts`).
- Separate from platform session; Angular never injects platform tokens into the iframe.
- `ensureHubSession(basePath, canRedirect)` probes `GET <basePath>/hub/api/user` (`credentials: 'include'`), polls via `waitForHubSession` (10 retries × 500ms, or 30 when returning from login), and if unauthenticated outside the **15s cooldown** (`HUB_LOGIN_COOLDOWN_MS`), redirects top-level to `<basePath>/hub/login?next=<encoded basePath/hub/home>`.
- `hub-http.ts#hubFetch` reads `_xsrf` cookie or scrapes `xsrf_token: "..."` from `GET /hub/home` (30s cache), sets `X-XSRFToken` (and `?_xsrf=` on GET), and retries once on 400/403 mentioning XSRF.
- `jupyterhub-api.ts#ensureServerRunning()` spawns via `POST /hub/api/users/:username/server` (retried once after XSRF prime), polls every 2s up to 120s, and renders iframe `<basePath>/user/:username/lab`.

## Storage
- **`localStorage`**: `redirect_url` (`AuthService`), `tos_redirect_url` (`TermsService`), `mip.notebook.nav.seen` (`NotebookNavService` — hides header Notebook pill discover glow), `mip.guide.experiment-studio.seen` & legacy `mip.guide.experiment-studio.autostarted` (`GuideOnboardingService`, written together), `mip.guide.experiments-dashboard.autostarted` (`AnalysesDashboardGuideComponent`), `metadata_browser_mode` (`VariablesPanelComponent`: `'tree'|'collapsible'|'bubble'`).
- **`sessionStorage`**: 12 Studio keys via `SessionStorageService` (`selectedVariables`, `selectedFilters`, `filterLogic`, `algorithmY`, `algorithmX`, `selectedDatasets`, `selectedDataModel`, `selectedAlgorithm`, `algorithmConfigurations`, `algorithmPreprocessingConfigurations`, `__applied_transformations__`, `lastUsedAlgorithm` — all cleared in `AnalysisStudioService.resetStudioState()`), `mip-cli-token-sign-in` (`cli-token.ts`), `mip_notebook_hub_login_pending` & `mip_notebook_hub_login_redirect_ts` (`hub-session.ts`).
- **Guides**: active page guide registers `{ label, start }` with `GuideLauncherService`; `unregister()` checks object identity so route exits cannot clear the incoming page's launcher.

**Human-review boundaries**: same-origin redirects, guard order, `withCredentialsInterceptor`, `_csrf` logout, PKCE `prompt=login` & non-persistence, `NOTEBOOK_ENABLED` parity, nginx CSP, `shared`/`delete` mutations.
