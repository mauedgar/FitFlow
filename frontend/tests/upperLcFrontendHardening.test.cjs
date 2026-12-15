const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const load = (p) => fs.readFileSync(path.join(__dirname, '..', 'src', p), 'utf8');

test('Login errors never log the AxiosError or stringify arbitrary response data', () => {
  const page = load('pages/LoginPage.tsx');
  const service = load('services/classService.ts').split('// --- GymClass Endpoints ---')[0];
  assert.doesNotMatch(page, /console\.(log|error|debug|warn|info)\s*\(/);
  assert.doesNotMatch(page, /JSON\.stringify\(error\.response\.data\)/);
  assert.match(page, /error\.response\?\.status === 401/);
  assert.doesNotMatch(page, /error\.response\.data/);
  assert.doesNotMatch(service, /console\.(log|error|debug|warn|info)\s*\(/);
  assert.match(service, /await apiClient\.post<BrowserSessionResponse>\(/);
  assert.match(service, /'\/auth\/browser\/token'/);
  assert.match(service, /withExclusiveBrowserCookie/);
  assert.doesNotMatch(service, /localStorage\.setItem\(/);
});

test('Mobile navigation uses semantic RouterLink destinations rather than inert anchors', () => {
  const source = load('components/layout/Navbar.tsx');
  for (const route of ['/', '/home', '/classes']) {
    assert.ok(source.includes('to="' + route + '" onClick={onClose}'), 'missing semantic route ' + route);
  }
  assert.doesNotMatch(source, /<Link onClick=\{/);
});

test('Carousel pauses autoplay on pointer or focus and respects reduced motion', () => {
  const source = load('components/landing/InfiniteCarousel.tsx');
  for (const token of ['useReducedMotion', 'onMouseEnter', 'onMouseLeave',
      'onFocusCapture', 'onBlurCapture', 'setIsHovered', 'setIsFocusWithin', 'isHovered || isFocusWithin || shouldReduceMotion',
      'shouldReduceMotion ? { duration: 0 }']) {
    assert.ok(source.includes(token), 'missing ' + token);
  }
});


test('Browser login blocks while durable logout is pending and synchronizes tabs without bearer storage', () => {
  const page = load('pages/LoginPage.tsx');
  const provider = load('context/AuthProvider.tsx');
  assert.match(page, /logoutConfirmation === ['"]pending['"]/);
  assert.match(page, /disabled=\{loginMutation\.isPending \|\| logoutConfirmation === ['"]pending['"]\}/);
  assert.match(provider, /window\.addEventListener\("storage", onSharedSession\)/);
  assert.match(provider, /advanceAuthSessionGeneration\(\)/);
  assert.match(provider, /notifyOtherTabs\("logout-pending", operation, family\)/);
  assert.match(provider, /notifyOtherTabs\("logout-confirmed", operation\)/);
  assert.match(provider, /\[2000, 5000, 10000\]/);
  assert.doesNotMatch(provider, /localStorage\.setItem\(LEGACY_ACCESS, accessToken\)\s*;\s*\/\/.*modern/);
});


test('Browser refresh participates in the exclusive login/logout cookie lock', () => {
  const service = load('services/classService.ts');
  const login = service.split('async login(')[1].split('async restoreBrowserSession')[0];
  const refresh = service.split('async refreshBrowserSession')[1].split('async recoverLogoutProof')[0];
  const logout = service.split('async retryBrowserLogoutFromCookie')[1].split('// --- GymClass Endpoints ---')[0];
  for (const op of [login, refresh, logout]) {
    assert.ok(op.includes('withExclusiveBrowserCookie(async (signal) => {'));
  }
  assert.ok(refresh.includes("'/auth/browser/refresh'"));
  assert.ok(!refresh.includes('localStorage.'));
});


test('Missing signed logout cookie unblocks login without inventing PostgreSQL ACK', () => {
  const provider = load('context/AuthProvider.tsx');
  const service = load('services/classService.ts');
  const page = load('pages/LoginPage.tsx');
  assert.ok(provider.includes("error instanceof BrowserLogoutProofUnavailable"));
  assert.ok(provider.includes("setLogoutConfirmation('expired-unconfirmed')"));
  assert.ok(provider.includes('notifyOtherTabs("logout-expired-unconfirmed", operation ?? undefined)'));
  assert.ok(provider.includes('classService.retryBrowserLogoutFromCookie(expectedFamily, canRevoke, () => {'));
  assert.ok(service.includes('expectedFamily: string | null, canRevoke: () => boolean, onConfirmed?: () => void'));
  assert.ok(service.includes('withExclusiveBrowserCookie(async (signal) => {'));
  assert.ok(service.includes("error.response?.status === 401"));
  assert.ok(page.includes("logoutConfirmation === 'expired-unconfirmed'"));
  assert.ok(!page.includes('la revocación quedó confirmada'));
});


test('Browser provider never restores or stores legacy localStorage bearer', () => {
  const provider = load('context/AuthProvider.tsx');
  const context = load('context/AuthContext.tsx');
  const useAuth = load('context/useAuth.tsx');
  assert.ok(provider.includes('localStorage.removeItem(LEGACY_ACCESS);'));
  assert.ok(!provider.includes('localStorage.getItem(LEGACY_ACCESS)'));
  assert.ok(!provider.includes('localStorage.setItem(LEGACY_ACCESS'));
  assert.ok(!provider.includes('legacy-unconfirmed'));
  assert.ok(!provider.includes('notifyOtherTabs("legacy-logout")'));
  assert.ok(provider.includes('if (!csrf || !accessToken) return false;'));
  assert.ok(provider.includes('void retryLogout();'));
  assert.ok(context.includes('csrfToken: string'));
  assert.ok(useAuth.includes('csrfToken: string'));
});

test('Login responses are rejected after newer auth generation; refresh proof is read INSIDE the cookie lock', () => {
  const page = load('pages/LoginPage.tsx');
  const service = load('services/classService.ts');
  const admin = load('components/admin/auth/AdminSessionGate.tsx');
  const provider = load('context/AuthProvider.tsx');
  assert.ok(page.includes('startedGeneration = getAuthSessionGeneration()'));
  assert.ok(page.includes('startedGeneration !== getAuthSessionGeneration()'));
  assert.ok(page.includes('const accepted = login(data.access_token, data.csrf_token);'));
  assert.ok(page.indexOf('startedGeneration !== getAuthSessionGeneration()') <
    page.indexOf('const accepted = login(data.access_token, data.csrf_token);'));
  assert.ok(page.includes('if (!accepted) return;'));
  const refresh = service.split('async refreshBrowserSession()')[1]
    .split('async recoverLogoutProof')[0];
  assert.ok(refresh.includes('withExclusiveBrowserCookie(async (signal) => {'));
  assert.ok(refresh.indexOf("'\/auth/browser/logout-proof'") <
    refresh.indexOf("'\/auth/browser/refresh'"));
  assert.ok(!refresh.includes('csrfToken: string'));
  assert.ok(provider.includes('classService.refreshBrowserSession()'));
  assert.ok(!admin.includes("localStorage.getItem('access_token')"));
});


test('Cookie Web Lock requests cooperative cancellation without forced release; writers propagate AbortSignal', () => {
  const lock = load('utils/browserCookieLock.ts');
  const service = load('services/classService.ts');
  assert.ok(lock.includes('COOKIE_OPERATION_BUDGET_MS = 12_000'));
  assert.ok(lock.includes('setTimeout(() => controller.abort()'));
  assert.ok(lock.includes('signal: controller.signal'));
  assert.ok(lock.includes('() => operation(controller.signal)'));
  assert.ok(lock.includes('clearTimeout(timeoutId)'));
  assert.ok(lock.includes('does NOT force-release a Web Lock'));
  assert.doesNotMatch(lock, /Promise\.race\s*\(/);
  const login = service.split('async login(')[1]
    .split('async restoreBrowserSession')[0];
  const refresh = service.split('async refreshBrowserSession()')[1]
    .split('async recoverLogoutProof')[0];
  const retry = service.split('async retryBrowserLogoutFromCookie(')[1]
    .split('// --- GymClass Endpoints ---')[0];
  for (const op of [login, refresh, retry]) {
    assert.ok(op.includes('withExclusiveBrowserCookie(async (signal) => {'));
    assert.ok(op.includes('signal'));
  }
  const legacy = service.split('async logoutBrowserSession(')[1]
    .split('async retryBrowserLogoutFromCookie')[0];
  assert.ok(legacy.includes('this.retryBrowserLogoutFromCookie(expectedFamily, canRevoke, onConfirmed)'));
  assert.ok(!legacy.includes("X-CSRF-Token"));
});


test('No alternate browser login path may bypass the exclusive cookie Web Lock', () => {
  const srcRoot = path.join(__dirname, '..', 'src');
  const queue = [srcRoot];
  const offenders = [];
  while (queue.length) {
    const folder = queue.pop();
    if (!folder) continue;
    for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
      const absolute = path.join(folder, item.name);
      if (item.isDirectory()) queue.push(absolute);
      else if (item.name.endsWith('.ts') || item.name.endsWith('.tsx')) {
        const relative = path.relative(srcRoot, absolute).split(path.sep).join('/');
        if (relative !== 'services/classService.ts' &&
            fs.readFileSync(absolute, 'utf8').includes('/auth/browser/token')) {
          offenders.push(relative);
        }
      }
    }
  }
  assert.deepEqual(offenders, [], 'Only locked classService may write the browser login cookie');
  assert.doesNotMatch(load('services/api.ts'), /export const loginUser/);
});


test('Queued browser login rechecks the cross-tab epoch inside its Web Lock', () => {
  const page = load('pages/LoginPage.tsx');
  const service = load('services/classService.ts');
  const generation = load('utils/authSessionGeneration.ts');
  const provider = load('context/AuthProvider.tsx');
  assert.ok(generation.includes("AUTH_SYNC_KEY = 'fitflow_browser_auth_epoch'"));
  assert.ok(page.includes('const startedEpoch = localStorage.getItem(AUTH_SYNC_KEY)'));
  assert.ok(page.includes('classService.login(credentials, startedGeneration, startedEpoch)'));
  const login = service.split('async login(')[1].split('async restoreBrowserSession')[0];
  assert.ok(login.indexOf('withExclusiveBrowserCookie(async (signal)') <
    login.indexOf('getAuthSessionGeneration() !== expectedGeneration'));
  assert.ok(login.indexOf('localStorage.getItem(AUTH_SYNC_KEY) !== expectedSharedEpoch') <
    login.indexOf("'/auth/browser/token'"));
  assert.ok(login.includes('throw new BrowserLoginSuperseded()'));
  assert.ok(login.includes("localStorage.getItem(AUTH_SYNC_KEY)?.startsWith('logout-pending|')"));
  assert.ok(provider.includes('retryLogoutInFlight.current'));
});

test('Same-tab logout advances generation; all SPA credential restores compare shared epoch', () => {
  const provider = load('context/AuthProvider.tsx');
  const page = load('pages/LoginPage.tsx');
  const logout = provider.split('const logout = () => {')[1]
    .split('// Bounded retries')[0];
  assert.ok(logout.indexOf('advanceAuthSessionGeneration();') <
    logout.indexOf('setToken(null);'));
  assert.ok(logout.includes("sessionStorage.setItem(PENDING_LOGOUT, '1')"));
  assert.ok(provider.includes('const eventEpoch = event.newValue'));
  assert.ok(provider.includes('localStorage.getItem(SYNC_KEY) !== eventEpoch'));
  assert.ok(provider.includes('localStorage.getItem(SYNC_KEY) !== sharedEpoch'));
  assert.ok(provider.includes("sessionStorage.getItem(PENDING_LOGOUT) === '1'"));
  assert.ok(page.includes('localStorage.getItem(AUTH_SYNC_KEY) !== startedEpoch'));
});

test('Orphaned cross-tab pending logout schedules a bounded signed recovery', () => {
  const provider = load('context/AuthProvider.tsx');
  assert.ok(provider.includes('needsOrphanRecovery.current = true;'));
  assert.ok(provider.includes('window.setTimeout(recover, 150)'));
  assert.ok(provider.includes("window.addEventListener('online', recover)"));
  assert.ok(provider.includes("window.removeEventListener('online', recover)"));
  assert.ok(provider.includes("sessionStorage.getItem(PENDING_LOGOUT) === '1'"));
  assert.ok(provider.includes('if (retryLogoutInFlight.current) return retryLogoutInFlight.current'));
  assert.ok(provider.includes('localStorage.getItem(SYNC_KEY) !== sharedEpoch'));
  assert.ok(provider.includes("sessionStorage.getItem(PENDING_LOGOUT) !== '1'"));
});

test('A real HTTP204 ACK is recorded while the exclusive cookie Web Lock remains held', () => {
  const provider = load('context/AuthProvider.tsx');
  const service = load('services/classService.ts');
  assert.ok(provider.includes('const CONFIRMED_OPERATION = "fitflow_logout_confirmed_operation"'));
  assert.ok(provider.includes('sessionStorage.setItem(PENDING_OPERATION, operation)'));
  assert.ok(provider.includes('localStorage.setItem(CONFIRMED_OPERATION, operation)'));
  assert.ok(provider.includes('recordConfirmedLogout(operation)'));
  assert.ok(provider.includes('confirmedHistory().includes(operation)'));
  assert.ok(provider.includes('isConfirmedLogout(operation)'));
  assert.ok(provider.includes('signalOperation(epoch) === operation'));
  const logout = service.split('async retryBrowserLogoutFromCookie(')[1]
    .split('// --- GymClass Endpoints ---')[0];
  assert.ok(logout.includes('withExclusiveBrowserCookie(async (signal) => {'));
  assert.ok(logout.indexOf('await apiClient.post<void>(') < logout.indexOf('onConfirmed?.();'));
  assert.ok(logout.indexOf('proof.data.sid !== expectedFamily || !canRevoke()') < logout.indexOf('await apiClient.post<void>('));
  assert.ok(logout.indexOf('onConfirmed?.();') < logout.indexOf('    });'));
});

test('Only exact HTTP204 may record a browser logout ACK, even without local pending state', () => {
  const service = load('services/classService.ts');
  const provider = load('context/AuthProvider.tsx');
  const logout = service.split('async retryBrowserLogoutFromCookie(')[1]
    .split('// --- GymClass Endpoints ---')[0];
  assert.ok(logout.includes('response.status !== 204'));
  assert.ok(logout.indexOf('response.status !== 204') < logout.indexOf('onConfirmed?.();'));
  assert.ok(provider.includes('action === "logout-confirmed" && !realAck'));
  assert.ok(provider.includes('setLogoutConfirmation(realAck ? "confirmed" : "expired-unconfirmed")'));
});

test('Rejected login never bumps generation or sends a success toast', () => {
  const hook = load('context/useAuth.tsx');
  const provider = load('context/AuthProvider.tsx');
  const ctx = load('context/AuthContext.tsx');
  const page = load('pages/LoginPage.tsx');
  assert.ok(!hook.includes('advanceAuthSessionGeneration();'));
  assert.ok(ctx.includes('login: (accessToken: string, csrfToken: string) => boolean;'));
  const section = provider.split('const login = (accessToken: string, csrf: string): boolean')[1]
    .split('const retryLogout = useCallback')[0];
  assert.ok(section.indexOf("return false;") < section.indexOf('advanceAuthSessionGeneration();'));
  assert.ok(section.includes('return true;'));
  assert.ok(page.indexOf('if (!accepted) return;') < page.indexOf('title: "Inicio de sesión exitoso"'));
});

test('Terminal logout validates pending identity before clearing a newer bearer', () => {
  const p = load('context/AuthProvider.tsx');
  const eventHandler = p.split('const onSharedSession = (event: StorageEvent) => {')[1]
    .split('window.addEventListener("storage", onSharedSession)')[0];
  assert.ok(eventHandler.indexOf('pendingOperation && pendingOperation !== operation) return') <
    eventHandler.indexOf('const generation = advanceAuthSessionGeneration();'));
  assert.ok(eventHandler.indexOf('action === "logout-confirmed" && !isConfirmedLogout(operation)') <
    eventHandler.indexOf('setToken(null);'));
  const retry = p.split('const retryLogout = useCallback')[1]
    .split("  // A peer's logout-pending signal")[0];
  assert.ok(retry.includes('recordConfirmedLogout(operation)'));
  assert.ok(retry.includes('if (activeOperation() &&'));
  assert.ok(retry.includes('sessionStorage.getItem(PENDING_OPERATION) === operation'));
  assert.ok(p.includes('const MAX_CONFIRMED_HISTORY = 128'));
  assert.ok(p.includes('const operation = storedOperation ?? crypto.randomUUID()'));
  assert.ok(p.includes("if (!storedOperation && sessionStorage.getItem(PENDING_LOGOUT) === '1')"));
  assert.ok(p.includes('confirmedHistory().includes(operation)'));
});


test('Pending logout protects local operation identity before generation changes', () => {
  const provider = load('context/AuthProvider.tsx');
  const handler = provider.split('const onSharedSession = (event: StorageEvent) => {')[1]
    .split('window.addEventListener("storage", onSharedSession)')[0];
  const protect = handler.indexOf('if (localPending && pendingOperation)');
  const generation = handler.indexOf('const generation = advanceAuthSessionGeneration();');
  assert.ok(protect >= 0 && protect < generation);
  assert.ok(handler.indexOf('retryLogoutInFlight.current &&') < generation);
  assert.ok(handler.includes('locallyConfirmedOperation.current !== operation'));
  assert.ok(provider.includes('const operation = sharedOperation ?? crypto.randomUUID()'));
  const retry = provider.split('const retryLogout = useCallback')[1]
    .split("// A peer's logout-pending signal")[0];
  assert.ok(retry.includes('epoch?.startsWith("logout-pending|") && signalOperation(epoch) === operation'));
});

test('Logout checks original operation and signed family before any revocation POST', () => {
  const p = load('context/AuthProvider.tsx');
  const s = load('services/classService.ts');
  const retry = s.split('async retryBrowserLogoutFromCookie(')[1]
    .split('// --- GymClass Endpoints ---')[0];
  const lock = retry.indexOf('withExclusiveBrowserCookie(async (signal) => {');
  const pre = retry.indexOf('if (!expectedFamily || !canRevoke())');
  const get = retry.indexOf("'/auth/browser/logout-proof'");
  const match = retry.indexOf('proof.data.sid !== expectedFamily || !canRevoke()');
  const post = retry.indexOf("'/auth/browser/logout'");
  assert.ok(lock >= 0 && lock < pre && pre < get && get < match && match < post);
  assert.ok(p.includes('!isConfirmedLogout(operation) && signalOperation(epoch) === operation'));
  assert.ok(p.includes('signalFamily(epoch) === expectedFamily'));
  assert.ok(p.includes('storePendingFamily(signalFamily(eventEpoch))'));
  assert.ok(p.includes('storePendingFamily(null)'));
});

test('Unconfirmed logout recovery does not promise a new login or silently adopt a replacement identity', () => {
  const page = load('pages/LoginPage.tsx');
  const provider = load('context/AuthProvider.tsx');
  assert.ok(page.includes('No pudimos confirmar la revocación de la sesión original.'));
  assert.ok(!page.includes('La cookie de sesión ya no está disponible.'));
  assert.ok(page.includes('Comprobar sesión actual'));
  assert.ok(page.includes("window.location.assign('/')"));
  const refresh = provider.split('const refresh = async () => {')[1]
    .split('const onOnline')[0];
  const fence = refresh.indexOf('refreshed.sid !== original.sid');
  assert.ok(fence >= 0 && fence < refresh.indexOf('setToken(session.access_token)'));
  assert.ok(refresh.includes('refreshed.sub !== original.sub'));
  assert.ok(refresh.includes('refreshed.role !== original.role'));
  assert.ok(refresh.indexOf('advanceAuthSessionGeneration()') < refresh.indexOf('setToken(session.access_token)'));
  assert.ok(refresh.includes('queryClient.clear()'));
});

test('Existing role landing is consistent for credentialed login and restored root', () => {
  // Execute the actual transpiled components with synthetic hook boundaries.
  // This is a deterministic frontend routing test, not backend-signed auth.
  const roles = { ADMIN: 'admin', FRONT_DESK: 'front_desk', CLIENT: 'client', TRAINER: 'trainer' };
  const jsx = (type, props) => ({ type, props });
  const Navigate = Symbol('Navigate');
  const LandingPage = Symbol('LandingPage');
  const chakra = new Proxy({}, {
    get: (_target, key) => key === 'Field' ? { Root: 'FieldRoot', Label: 'FieldLabel' } : String(key),
  });
  const compile = (path, modules) => {
    const js = ts.transpileModule(load(path), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    const exported = {};
    const storage = { getItem: () => null };
    new Function('require', 'exports', 'localStorage', 'sessionStorage', js)(
      (name) => {
        assert.ok(Object.hasOwn(modules, name), 'unexpected dependency: ' + name);
        return modules[name];
      }, exported, storage, storage,
    );
    return exported.default;
  };
  for (const [role, expected] of [
    [roles.ADMIN, '/admin'], [roles.FRONT_DESK, '/front-desk'],
    [roles.CLIENT, '/home'], [roles.TRAINER, '/home'],
  ]) {
    const root = compile('components/auth/RootAuthGuard.tsx', {
      'react/jsx-runtime': { jsx, jsxs: jsx }, react: {}, 'react-router-dom': { Navigate },
      '@chakra-ui/react': chakra, '../../context/useAuth': {
        useAuth: () => ({ isAuthenticated: true, userRole: role, isLoadingAuth: false }),
      },
      '../../pages/LandingPage': LandingPage, '../../types': { UserRole: roles },
    });
    assert.equal(root().type, Navigate);
    assert.equal(root().props.to, expected);
    assert.equal(root().props.replace, true);

    let mutation, destination;
    const page = compile('pages/LoginPage.tsx', {
      'react/jsx-runtime': { jsx, jsxs: jsx }, react: { useState: initial => [initial, () => {}] },
      '@chakra-ui/react': chakra,
      'react-router-dom': { Link: 'RouterLink', useNavigate: () => path => { destination = path; } },
      '@tanstack/react-query': { useMutation: options => { mutation = options; return {}; } },
      '../components/ui/toaster-store': { toaster: { create: () => {} } },
      '../context/useAuth': { useAuth: () => ({ login: () => true, logoutConfirmation: 'idle' }) },
      '../services/classService': {},
      '../utils/authSessionGeneration': { AUTH_SYNC_KEY: 'epoch', getAuthSessionGeneration: () => 7 },
      '../types': { UserRole: roles }, 'jwt-decode': { jwtDecode: () => ({ role }) },
      axios: {},
    });
    page();
    mutation.onSuccess({
      session: { access_token: 'synthetic-test-token', csrf_token: 'synthetic-test-proof' },
      startedGeneration: 7, startedEpoch: null,
    });
    assert.equal(destination, expected);
  }
});

test('Refresh 401 and accepted login retire prior local cache without inventing an ACK', () => {
  const provider = load('context/AuthProvider.tsx');
  const refresh = provider.split('const refresh = async () => {')[1].split('const onOnline')[0];
  const failure = refresh.split('error.response?.status === 401')[1].split('if (retries < 3)')[0];
  assert.ok(failure.includes('advanceAuthSessionGeneration()'));
  assert.ok(failure.indexOf('advanceAuthSessionGeneration()') < failure.indexOf('setToken(null)'));
  assert.ok(failure.includes('queryClient.clear()'));
  assert.doesNotMatch(failure, /notifyOtherTabs|recordConfirmedLogout|retryBrowserLogout/);
  const login = provider.split('const login = (accessToken: string, csrf: string): boolean')[1]
    .split('const retryLogout = useCallback')[0];
  assert.ok(login.indexOf('advanceAuthSessionGeneration()') < login.indexOf('queryClient.clear()'));
  assert.ok(login.indexOf('queryClient.clear()') < login.indexOf('setToken(accessToken)'));
  assert.ok(provider.includes('queryKey: ["myBookings", getAuthSessionGeneration()]'));
});

test('Front Desk private work is fenced to its mounted identity and generation', () => {
  const source = load('pages/FrontDeskPage.tsx');
  assert.ok(source.includes('key={sessionGeneration}'));
  assert.ok(source.includes('generation === getAuthSessionGeneration()'));
  assert.ok(source.includes('localStorage.getItem(AUTH_SYNC_KEY) === epoch.current'));
  assert.ok(source.includes('active.current = false'));
  assert.ok(source.includes("['frontDesk', 'today', principal, generation]"));
  assert.ok(source.includes("['frontDesk', 'bookings', principal, generation, sessionId]"));
  assert.equal((source.match(/requireCurrentSession\(\);/g) || []).length, 5);
  assert.equal((source.match(/if \(!isCurrentSession\(\)\) return;/g) || []).length, 6);
  assert.ok(source.includes('queryKey: bookingsKey(request.sessionId)'));
});

test('Public catalogue selects the compact endpoint rather than operational metadata', () => {
  const service = load('services/classService.ts').split('async getAllClasses()')[1]
    .split('async getClassById')[0];
  assert.ok(service.includes("'/gym-classes/public'"));
  assert.ok(!service.includes("'/gym-classes/'"));
});

test('Booking callback effects stay bound to the original mounted session', async () => {
  // Run the actual transpiled component with controlled hooks and network.
  // No real credentials, timers, browser mutation or server rollback.
  const js = ts.transpileModule(load('components/classes/ClassScheduleSection.tsx'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    reportDiagnostics: true,
  });
  assert.equal(js.diagnostics.length, 0);
  let generation = 7, epoch = 'original', cleanup, mutation, dispatched;
  let networkCalls = 0, closed = 0;
  const toasts = [], invalidations = [], navigations = [];
  const jsx = (type, props) => ({ type, props });
  const Button = Symbol('Button');
  const chakra = new Proxy({}, { get: (_target, key) => key === 'Button' ? Button : String(key) });
  const modules = {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: { useRef: current => ({ current }), useEffect: effect => { cleanup = effect(); } },
    '@chakra-ui/react': chakra,
    'react-icons/fa': {},
    '@tanstack/react-query': {
      useMutation: options => { mutation = options; return { isPending: false, mutate: request => { dispatched = request; } }; },
      useQueryClient: () => ({ invalidateQueries: value => { invalidations.push(value); } }),
    },
    'react-router-dom': { useNavigate: () => target => { navigations.push(target); } },
    '../ui/toaster-store': { toaster: { create: value => { toasts.push(value); } } },
    '../../types': { BookingStatus: { CONFIRMED: 'confirmed' } },
    '../../services/classService': { createBooking: async () => { networkCalls++; return { id: 'synthetic' }; } },
    '../../context/useAuth': { useAuth: () => ({
      isAuthenticated: true, isClient: true, userRole: 'client', sessionGeneration: generation,
    }) },
    '../../utils/authSessionGeneration': { AUTH_SYNC_KEY: 'epoch', getAuthSessionGeneration: () => generation },
    '../../utils/formatters': { getFormattedDate: () => 'synthetic' },
  };
  const exported = {};
  new Function('require', 'exports', 'localStorage', js.outputText)(
    name => { assert.ok(Object.hasOwn(modules, name), 'unexpected dependency: ' + name); return modules[name]; },
    exported, { getItem: () => epoch },
  );
  const render = () => exported.default({
    classSchedule: { id: 'schedule', teacher: {}, duration_minutes: 45,
      next_upcoming_session: { available_spots: 3, starts_at: '2026-12-15T12:00:00Z' } },
    gymClassName: 'Synthetic', onCloseModal: () => { closed++; },
  });
  const findButton = node => {
    if (!node || typeof node !== 'object') return undefined;
    if (Array.isArray(node)) return node.map(findButton).find(Boolean);
    if (node.type === Button) return node;
    return findButton(node.props?.children);
  };
  const button = findButton(render());
  assert.ok(button);
  button.props.onClick();
  const original = dispatched;
  assert.equal(original.generation, 7);
  assert.equal(original.epoch, 'original');
  const result = await mutation.mutationFn(original);
  assert.equal(networkCalls, 1);
  // Fresh completion is not suppressed.
  mutation.onSuccess(result, original);
  assert.equal(toasts.length, 1);
  assert.deepEqual(invalidations[0].queryKey, ['myBookings', 7]);
  assert.equal(invalidations.length, 2);
  assert.equal(closed, 1);
  mutation.onError({ response: { status: 401 } }, original);
  assert.deepEqual(navigations, ['/login']);
  const baseline = () => [toasts.length, invalidations.length, closed, navigations.length];
  const settled = baseline();
  // Same generation but changed cross-tab epoch; then different generation;
  // then unmount. All old callbacks and pre-dispatch retries must be inert.
  epoch = 'different';
  mutation.onSuccess(result, original);
  mutation.onError({ response: { status: 401 } }, original);
  assert.throws(() => mutation.mutationFn(original), /superseded/);
  assert.deepEqual(baseline(), settled);
  epoch = 'original'; generation = 8;
  mutation.onSuccess(result, original);
  mutation.onError({ response: { status: 401 } }, original);
  assert.throws(() => mutation.mutationFn(original), /superseded/);
  assert.deepEqual(baseline(), settled);
  generation = 7; cleanup();
  mutation.onSuccess(result, original);
  mutation.onError({ response: { status: 401 } }, original);
  assert.throws(() => mutation.mutationFn(original), /superseded/);
  assert.deepEqual(baseline(), settled);
  assert.equal(networkCalls, 1);
});
