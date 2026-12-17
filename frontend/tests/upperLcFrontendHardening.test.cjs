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

// IR042: controlled causal witnesses. Execute the real transpiled consumers;
// model hook scheduling and network settlement explicitly, not a browser or
// a server transaction. No credentials, real timers or external requests.
function controlledHooks() {
  const slots = [];
  let cursor = 0, dirty = false, effects = [], writes = 0, component, props, tree;
  const sameDeps = (a, b) => a && b && a.length === b.length &&
    a.every((value, i) => Object.is(value, b[i]));
  const hooks = {
    useState(initial) {
      const i = cursor++;
      if (!slots[i]) slots[i] = { value: typeof initial === 'function' ? initial() : initial };
      const slot = slots[i];
      return [slot.value, next => {
        writes++;
        const value = typeof next === 'function' ? next(slot.value) : next;
        if (!Object.is(slot.value, value)) { slot.value = value; dirty = true; }
      }];
    },
    useRef(current) {
      const i = cursor++;
      if (!slots[i]) slots[i] = { current };
      return slots[i];
    },
    useCallback(callback, deps) {
      const i = cursor++;
      if (!sameDeps(slots[i]?.deps, deps)) slots[i] = { value: callback, deps };
      return slots[i].value;
    },
    useEffect(effect, deps) {
      const i = cursor++;
      const old = slots[i];
      if (sameDeps(old?.deps, deps)) return;
      const slot = { deps, cleanup: undefined };
      slots[i] = slot;
      effects.push(() => { old?.cleanup?.(); slot.cleanup = effect(); });
    },
  };
  const render = () => {
    cursor = 0; dirty = false; effects = [];
    tree = component(props);
    const pending = effects;
    effects = [];
    for (const effect of pending) effect();
    return tree;
  };
  return {
    hooks,
    mount(fn, input = {}) { component = fn; props = input; return render(); },
    render,
    tree: () => tree,
    writes: () => writes,
    async settle() {
      // Drain the controlled promise chain, then re-render only on state changes.
      // setImmediate is a local event-loop boundary, not a timed race.
      for (let i = 0; i < 20; i++) {
        await new Promise(resolve => setImmediate(resolve));
        if (!dirty) return tree;
        render();
      }
      assert.fail('controlled component did not settle');
    },
    unmount() { for (const slot of slots) slot?.cleanup?.(); },
  };
}

function controlledModule(source, modules, globals = {}) {
  const js = ts.transpileModule(load(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    reportDiagnostics: true,
  });
  assert.equal(js.diagnostics.length, 0);
  const exported = {};
  new Function('require', 'exports', ...Object.keys(globals), js.outputText)(
    name => { assert.ok(Object.hasOwn(modules, name), 'unexpected dependency: ' + name); return modules[name]; },
    exported, ...Object.values(globals),
  );
  return exported;
}

const controlledJsx = (type, props) => ({ type, props });
const controlledJsxRuntime = { jsx: controlledJsx, jsxs: controlledJsx };
const deferredResponse = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const syntheticStorage = (initial = {}) => {
  const values = new Map(Object.entries(initial));
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
    snapshot: () => Object.fromEntries(values),
  };
};
const syntheticUuid = n => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const syntheticSession = (n, role = 'admin') => ({
  access_token: JSON.stringify({ sub: 'synthetic-' + n + '@example.invalid', role,
    sid: syntheticUuid(n), exp: 4102444800 }),
  csrf_token: 'synthetic-csrf-' + n,
});
const pendingStorage = (operation, family) => syntheticStorage({
  fitflow_logout_pending: '1', fitflow_logout_operation: operation, fitflow_logout_family: family,
});

function controlledAuth({ local = syntheticStorage(), session = syntheticStorage(),
  restore = () => Promise.reject(new Error('synthetic missing cookie')), family = null } = {}) {
  const h = controlledHooks();
  const generation = controlledModule('utils/authSessionGeneration.ts', {});
  const sync = generation.AUTH_SYNC_KEY;
  let uuid = 100000, timerId = 0, cookieFamily = family, clears = 0;
  const listeners = new Map(), timers = new Map(), calls = [];
  const window = {
    addEventListener(type, callback) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(callback);
    },
    removeEventListener(type, callback) { listeners.get(type)?.delete(callback); },
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  const api = {
    defaults: { headers: { common: {} } },
    async get(url) {
      calls.push(['GET', url]);
      if (url === '/auth/browser/session') return { data: await restore() };
      assert.equal(url, '/auth/browser/logout-proof');
      return { data: { sid: cookieFamily, csrf_token: 'synthetic-proof' } };
    },
    async post(url, _data, options) {
      calls.push(['POST', url, cookieFamily]);
      assert.equal(url, '/auth/browser/logout');
      assert.equal(options.headers['X-CSRF-Token'], 'synthetic-proof');
      return { status: 204 }; // Controlled transport ACK, not a real revocation.
    },
  };
  const axios = { isAxiosError: () => false };
  const service = controlledModule('services/classService.ts', {
    axios, './api': api, '../utils/authSessionGeneration': generation,
    '../utils/browserCookieLock': {
      withExclusiveBrowserCookie: operation => operation(new AbortController().signal),
    },
  }, { localStorage: local, sessionStorage: session });
  const queryClient = { clear: () => { clears++; } };
  const provider = controlledModule('context/AuthProvider.tsx', {
    react: h.hooks, 'react/jsx-runtime': controlledJsxRuntime,
    '@tanstack/react-query': { useQuery: () => ({ isLoading: false }), useQueryClient: () => queryClient },
    'jwt-decode': { jwtDecode: JSON.parse }, axios, '../services/api': api,
    '../services/classService': service, './AuthContext': { AuthContext: { Provider: 'Provider' } },
    '../utils/authSessionGeneration': generation,
  }, { localStorage: local, sessionStorage: session, window,
    crypto: { randomUUID: () => syntheticUuid(++uuid) } });
  h.mount(provider.AuthProvider);
  const value = () => { assert.ok(h.tree()); return h.tree().props.value; };
  return {
    ...h, local, session, calls, value, sync,
    setFamily: sid => { cookieFamily = sid; },
    posts: () => calls.filter(call => call[0] === 'POST'),
    emit(epoch) {
      local.setItem(sync, epoch);
      for (const callback of listeners.get('storage') ?? []) callback({ key: sync, newValue: epoch });
    },
    fireRecovery() {
      const pending = [...timers].filter(([, timer]) => timer.delay === 150);
      assert.equal(pending.length, 1, 'exact orphan recovery scheduled');
      const [id, timer] = pending[0]; timers.delete(id); timer.callback();
    },
    snapshot() {
      const v = value();
      return { token: v.token, user: v.currentUser, role: v.userRole,
        confirmation: v.logoutConfirmation, loading: v.isLoadingAuth, generation: generation.getAuthSessionGeneration(),
        bearer: api.defaults.headers.common.Authorization, clears, writes: h.writes(),
        local: local.snapshot(), session: session.snapshot() };
    },
  };
}

test('Receipt history crosses cap128 and reload never treats an evicted receipt as a fresh ACK', async () => {
  const h = controlledAuth();
  await h.settle();
  const operations = [], families = [];
  for (let n = 1; n <= 129; n++) {
    const s = syntheticSession(n);
    const family = syntheticUuid(n);
    h.setFamily(family);
    assert.equal(h.value().login(s.access_token, s.csrf_token), true);
    await h.settle();
    h.value().logout();
    await h.settle();
    assert.equal(h.value().logoutConfirmation, 'confirmed');
    assert.equal(h.posts().length, n);
    assert.equal(h.posts().at(-1)[2], family);
    const operation = h.local.getItem('fitflow_logout_confirmed_operation');
    assert.ok(operation && !operations.includes(operation));
    operations.push(operation); families.push(family);
    const history = JSON.parse(h.local.getItem('fitflow_logout_confirmed_history'));
    assert.deepEqual(history, operations.slice(-128));
  }
  h.unmount();
  const local = h.local;
  const retained = controlledAuth({ local, session: pendingStorage(operations[1], families[1]) });
  await retained.settle();
  assert.equal(retained.value().logoutConfirmation, 'confirmed');
  assert.equal(retained.calls.length, 0, 'non-latest retained ACK recognized without network');
  assert.equal(retained.session.getItem('fitflow_logout_pending'), null);
  retained.unmount();
  // The replacement family is not the owner of the evicted operation.
  const replacement = syntheticUuid(130);
  for (const matchingOldEpoch of [false, true]) {
    if (matchingOldEpoch) local.setItem(h.sync, 'logout-pending|1|' + operations[0] + '|' + families[0]);
    const evicted = controlledAuth({ local, session: pendingStorage(operations[0], families[0]), family: replacement });
    await evicted.settle();
    assert.equal(evicted.value().logoutConfirmation, 'pending');
    assert.equal(evicted.calls.length, 0);
    evicted.fireRecovery();
    await evicted.settle();
    assert.equal(evicted.value().logoutConfirmation, 'expired-unconfirmed');
    assert.equal(evicted.session.getItem('fitflow_logout_pending'), null);
    assert.equal(evicted.posts().length, 0);
    assert.deepEqual(evicted.calls, matchingOldEpoch ? [['GET', '/auth/browser/logout-proof']] : []);
    assert.equal(local.getItem('fitflow_logout_confirmed_operation'), operations[128]);
    assert.deepEqual(JSON.parse(local.getItem('fitflow_logout_confirmed_history')), operations.slice(-128));
    evicted.unmount();
  }
});

test('Initial and shared restore completions cannot adopt or clear a replacement identity', async () => {
  // Positive control: both actual restore consumers can adopt a current response.
  const initial = deferredResponse(), shared = deferredResponse();
  const queue = [initial, shared];
  const positive = controlledAuth({ restore: () => {
    assert.ok(queue.length); return queue.shift().promise;
  } });
  initial.resolve(syntheticSession(1));
  await positive.settle();
  assert.equal(positive.value().token, syntheticSession(1).access_token);
  positive.emit('login|1|' + syntheticUuid(2));
  await positive.settle();
  shared.resolve(syntheticSession(2));
  await positive.settle();
  assert.equal(positive.value().token, syntheticSession(2).access_token);
  assert.equal(queue.length, 0);
  positive.unmount();
  // Hold both actual GETs across a signed pending-family recovery and new login.
  // Exercise both late success and failure on each consumer.
  for (const initialSucceeds of [true, false]) {
    const heldInitial = deferredResponse(), heldShared = deferredResponse();
    const restores = [heldInitial, heldShared];
    const oldFamily = syntheticUuid(3), operation = syntheticUuid(400);
    const h = controlledAuth({ family: oldFamily, restore: () => {
      assert.ok(restores.length); return restores.shift().promise;
    } });
    assert.equal(h.calls.length, 1);
    h.emit('login|2|' + syntheticUuid(3));
    await h.settle();
    assert.equal(restores.length, 0);
    h.emit('logout-pending|3|' + operation + '|' + oldFamily);
    await h.settle();
    assert.equal(h.value().logoutConfirmation, 'pending');
    h.fireRecovery();
    await h.settle();
    assert.deepEqual(h.posts(), [['POST', '/auth/browser/logout', oldFamily]]);
    assert.equal(h.value().logoutConfirmation, 'confirmed');
    const replacement = syntheticSession(4);
    h.setFamily(syntheticUuid(4));
    assert.equal(h.value().login(replacement.access_token, replacement.csrf_token), true);
    await h.settle();
    assert.equal(h.value().token, replacement.access_token);
    assert.equal(h.value().isLoadingAuth, false);
    const before = h.snapshot();
    if (initialSucceeds) {
      heldInitial.resolve(syntheticSession(3)); heldShared.reject(new Error('late shared failure'));
    } else {
      heldInitial.reject(new Error('late initial failure')); heldShared.resolve(syntheticSession(3));
    }
    await h.settle();
    assert.deepEqual(h.snapshot(), before, 'late restore must not write state, bearer, storage or cache');
    assert.equal(h.posts().length, 1);
    h.unmount();
  }
});

function controlledFrontDesk(kind) {
  const h = controlledHooks();
  const generation = controlledModule('utils/authSessionGeneration.ts', {});
  const local = syntheticStorage({ [generation.AUTH_SYNC_KEY]: 'original' });
  const lookup = controlledModule('utils/frontDeskLookupIntent.ts', {});
  const client = { id: 'client-owned', full_name: 'Synthetic', document_number: '123', email: 'synthetic@example.invalid' };
  const booking = { id: 'booking-owned', client_id: client.id, client_name: 'Synthetic', status: 'confirmed' };
  const session = { id: 'session-owned', starts_at: 'synthetic', ends_at: 'synthetic' };
  const held = deferredResponse(), dispatched = [], calls = [], toasts = [], invalidations = [];
  const queryClient = { invalidateQueries: async value => { invalidations.push(value.queryKey); } };
  const chakra = new Proxy({ Card: { Root: 'CardRoot', Body: 'CardBody' }, Field: { Root: 'FieldRoot', Label: 'FieldLabel' } },
    { get: (target, key) => Object.hasOwn(target, key) ? target[key] : String(key) });
  const source = controlledModule('pages/FrontDeskPage.tsx', {
    react: h.hooks, 'react/jsx-runtime': controlledJsxRuntime, '@chakra-ui/react': chakra,
    '../components/ui/toaster-store': { toaster: { create: value => toasts.push(value) } },
    '@tanstack/react-query': {
      useQueryClient: () => queryClient,
      useQuery: options => ({ isSuccess: true, data: options.queryKey[1] === 'today'
        ? { sessions: [session] } : kind === 'check-in' ? [booking] : [] }),
      useMutation: options => ({ isPending: false, mutate: request => {
        const promise = options.mutationFn(request);
        dispatched.push({ options, request, promise });
      } }),
    },
    '../types': { BookingStatus: { CONFIRMED: 'confirmed', CANCELLED: 'cancelled' } },
    '../context/useAuth': { useAuth: () => ({ currentUser: { email: 'original@example.invalid' },
      sessionGeneration: generation.getAuthSessionGeneration() }) },
    '../utils/authSessionGeneration': generation,
    '../utils/businessTimezone': { businessTimeLabel: () => 'synthetic' },
    '../utils/frontDeskLookupIntent': lookup,
    '../services/frontDeskService': {
      getClientByDocument: async document => { calls.push(['lookup', document]); return client; },
      ensureFallbackBooking: (sessionId, clientId) => { calls.push(['fallback', sessionId, clientId]); return held.promise; },
      checkIn: (sessionId, bookingId) => { calls.push(['check-in', sessionId, bookingId]); return held.promise; },
    },
  }, { localStorage: local });
  const root = source.default();
  h.mount(root.type, root.props);
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (Array.isArray(node)) return node.map(item => find(item, predicate)).find(Boolean);
    if (predicate(node)) return node;
    return find(node.props?.children, predicate);
  };
  const node = predicate => { const result = find(h.tree(), predicate); assert.ok(result); return result; };
  const click = label => node(n => n.type === 'Button' && n.props.children === label).props.onClick();
  return {
    ...h, generation, local, held, dispatched, calls, booking, toasts, invalidations,
    async dispatch() {
      node(n => n.type === 'Input').props.onChange({ target: { value: '123' } });
      await h.settle();
      node(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
      const request = dispatched.shift();
      assert.deepEqual(calls, [['lookup', '123']]);
      request.options.onSuccess(await request.promise, request.request);
      await h.settle();
      click('Seleccionar sesión');
      await h.settle();
      click(kind === 'fallback' ? 'Crear reserva ordinaria' : 'Registrar check-in');
      assert.equal(dispatched.length, 1);
      assert.deepEqual(calls.at(-1), [kind, session.id, kind === 'fallback' ? client.id : booking.id]);
      return dispatched.shift();
    },
    snapshot: () => ({ writes: h.writes(), toasts: toasts.slice(), invalidations: invalidations.slice(), calls: calls.slice() }),
  };
}

test('Actual FrontDesk fallback and check-in callbacks retire across session supersession', async () => {
  for (const kind of ['fallback', 'check-in']) {
    for (const mode of ['fresh-success', 'fresh-error', 'generation-success', 'generation-error', 'epoch-success', 'unmount-error']) {
      const h = controlledFrontDesk(kind);
      const original = await h.dispatch();
      if (mode.startsWith('generation')) h.generation.advanceAuthSessionGeneration();
      if (mode.startsWith('epoch')) h.local.setItem(h.generation.AUTH_SYNC_KEY, 'replacement');
      if (mode.startsWith('unmount')) h.unmount();
      const before = h.snapshot();
      const fresh = mode.startsWith('fresh');
      const failed = mode.endsWith('error');
      if (!fresh) assert.throws(() => original.options.mutationFn(original.request), /superseded/);
      if (failed) h.held.reject(new Error('controlled mutation failure'));
      else h.held.resolve(kind === 'fallback' ? { created: true, booking: h.booking } : h.booking);
      const outcome = await original.promise.then(
        result => ({ ok: true, result }), error => ({ ok: false, error }),
      );
      assert.equal(outcome.ok, !failed, 'exact controlled transport outcome');
      if (outcome.ok) original.options.onSuccess(outcome.result, original.request);
      else original.options.onError(outcome.error, original.request);
      if (!fresh) {
        assert.deepEqual(h.snapshot(), before, 'obsolete actual callback must not write, invalidate, toast or redispatch');
      } else if (failed) {
        assert.equal(h.toasts.length, 1);
        assert.equal(h.toasts[0].type, 'error');
        assert.equal(h.invalidations.length, 0);
      } else {
        assert.equal(h.toasts.length, 1);
        assert.equal(h.toasts[0].type, 'success');
        assert.equal(h.writes(), before.writes + 1);
        assert.deepEqual(h.invalidations.slice().sort((a,b) => a.length-b.length), [
          ['frontDesk', 'today', 'original@example.invalid', 0],
          ['frontDesk', 'bookings', 'original@example.invalid', 0, 'session-owned'],
        ]);
      }
      if (!mode.startsWith('unmount')) h.unmount();
    }
  }
});
