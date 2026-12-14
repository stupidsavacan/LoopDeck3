import { loadBuiltinPacks } from '../packs/builtinLoader';
import { resolveActivePacks, withModuleTitles, type ResolvedPackView } from '../packs/packResolver';
import { createQuestionImageAssetResolver } from '../packs/packAssetResolver';
import { studyStore, type StudyRepository } from '../storage/studyRepository';
import { readLibraryLayout } from '../storage/libraryLayout';
import { renderHomeScreen } from '../screens/homeScreen';
import { renderModuleScreen } from '../screens/moduleScreen';
import { renderTodayScreen } from '../screens/todayScreen';
import { renderExamPlanScreen } from '../screens/examPlanScreen';
import { renderReviewCenter } from '../screens/reviewCenter';
import { renderGraphsScreen } from '../screens/graphsScreen';
import { renderImportScreen } from '../screens/importScreen';
import { renderPdfWorksheetScreen } from '../screens/pdfWorksheetScreen';
import { renderDebugLogScreen } from '../screens/debugLogScreen';
import { disposeInlineQuizzes } from '../screens/inlineQuiz';
import { disposeFlashcardSessions } from '../screens/flashcardSession';
import { isBottomNavSection, renderBottomNav } from '../ui/bottomNav';
import { renderLibraryTree } from '../ui/libraryTree';
import { renderLoading } from '../ui/loading';
import { RouteRenderCoordinator, type RouteRenderLease } from '../ui/routeRenderGuard';
import { navigationFor, parseRoute, routeHash, type AppRoute, type ScreenContext } from './context';
import { renderStartupError } from './errorView';

/** Same breakpoint as wideScreens.css: the sidebar layouts start here. */
const WIDE_LAYOUT_QUERY = '(min-width: 1024px)';

type CatalogLoader = () => Promise<ResolvedPackView>;
interface ApplicationDependencies {
  store?: StudyRepository;
  loadCatalog?: CatalogLoader;
}

async function loadCatalog(store: StudyRepository): Promise<ResolvedPackView> {
  return resolveActivePacks([...loadBuiltinPacks(), ...(await store.getImportedPacks())]);
}

/** Owns one mounted application; route leases prevent late work from publishing. */
export class StudyApplication {
  private readonly coordinator = new RouteRenderCoordinator();
  private readonly timers = new Set<number>();
  private catalog: ResolvedPackView = resolveActivePacks([]);
  private catalogLoaded = false;
  private active = false;
  private currentHash = '';
  private unsubscribeCatalog?: () => void;
  private catalogRefreshTimer?: number;
  private catalogUpdatePending = false;
  private deferredRoute?: AppRoute;

  /** Keep a navigation click from entering study midway through an IDB commit. */
  async applyCatalogUpdate(work: () => Promise<void>): Promise<boolean> {
    if (!this.active || this.catalogUpdatePending || !['home', 'graphs'].includes(parseRoute(location.hash).name)) return false;
    this.catalogUpdatePending = true;
    try {
      await work();
      return true;
    } finally {
      this.catalogUpdatePending = false;
      const next = this.deferredRoute;
      this.deferredRoute = undefined;
      if (next) this.navigate(next);
    }
  }

  private readonly catalogLoader: CatalogLoader;
  private readonly store: StudyRepository;
  constructor(
    private readonly root: HTMLElement,
    dependencies: ApplicationDependencies = {}
  ) {
    this.store = dependencies.store ?? studyStore;
    this.catalogLoader = dependencies.loadCatalog ?? (() => loadCatalog(this.store));
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.unsubscribeCatalog = this.store.subscribePackChanges(this.catalogChanged);
    window.addEventListener('popstate', this.locationChanged);
    window.addEventListener('hashchange', this.locationChanged);
    const route = parseRoute(location.hash);
    history.replaceState(null, '', routeHash(route));
    this.navigate(route);
  }

  dispose(): void {
    if (!this.active) return;
    // The current lease still owns its last visible-time checkpoint here.
    disposeInlineQuizzes(this.root);
    disposeFlashcardSessions(this.root);
    this.active = false;
    this.unsubscribeCatalog?.();
    this.unsubscribeCatalog = undefined;
    this.coordinator.begin();
    window.removeEventListener('popstate', this.locationChanged);
    window.removeEventListener('hashchange', this.locationChanged);
    for (const timer of this.timers) window.clearTimeout(timer);
    this.timers.clear();
    this.catalogRefreshTimer = undefined;
    this.root.inert = false;
    this.root.removeAttribute('aria-busy');
    this.root.replaceChildren();
  }

  private readonly catalogChanged = (): void => {
    if (!this.active) return;
    this.catalogLoaded = false;
    if (this.catalogRefreshTimer !== undefined) return;
    // Let the command's success/navigation callback finish before remounting.
    const timer = window.setTimeout(() => {
      this.timers.delete(timer);
      this.catalogRefreshTimer = undefined;
      if (this.active) this.navigate(parseRoute(location.hash));
    }, 0);
    this.catalogRefreshTimer = timer;
    this.timers.add(timer);
  };

  navigate(route: AppRoute): void {
    if (!this.active) return;
    if (this.catalogUpdatePending) {
      this.deferredRoute = route;
      return;
    }
    const hash = routeHash(route);
    if (location.hash !== hash) history.pushState(null, '', hash);
    this.currentHash = hash;
    disposeInlineQuizzes(this.root);
    disposeFlashcardSessions(this.root);
    const lease = this.coordinator.begin();
    this.root.inert = true;
    this.root.setAttribute('aria-busy', 'true');
    void this.render(route, lease).catch((error: unknown) => {
      if (this.active && lease.isCurrent()) renderStartupError(this.root, error);
    });
  }

  private readonly locationChanged = (): void => {
    if (!this.active || location.hash === this.currentHash) return;
    const route = parseRoute(location.hash);
    history.replaceState(null, '', routeHash(route));
    this.navigate(route);
  };

  private context(lease: RouteRenderLease, route: AppRoute): ScreenContext {
    return {
      root: this.root,
      store: this.store,
      // Study screens show the user's own module names. The 教材 tab compares and writes
      // pack-owned modules, so it keeps the packs' titles.
      catalog: route.name === 'import' ? this.catalog : withModuleTitles(this.catalog, readLibraryLayout().moduleTitles),
      navigation: navigationFor((next) => {
        if (this.active && lease.isCurrent()) this.navigate(next);
      }),
      resolveImage: createQuestionImageAssetResolver(this.catalog, this.store),
      isCurrent: () => this.active && lease.isCurrent(),
      refreshCatalog: async () => {
        if (!this.active || !lease.isCurrent()) return;
        this.catalogLoaded = false;
        this.navigate({ name: 'home' });
      }
    };
  }

  private async render(route: AppRoute, lease: RouteRenderLease): Promise<void> {
    const current = () => this.active && lease.isCurrent();
    const timer = window.setTimeout(() => {
      if (current()) renderLoading(this.root, '読み込んでいます…');
    }, 2000);
    this.timers.add(timer);
    try {
      if (route.name !== 'debugLog' && !this.catalogLoaded) {
        const next = await this.catalogLoader();
        if (!current()) return;
        this.catalog = next;
        this.catalogLoaded = true;
      }
      if (!current()) return;
      const context = this.context(lease, route);
      switch (route.name) {
        case 'home':
          renderHomeScreen(context);
          break;
        case 'today':
          await renderTodayScreen(context);
          break;
        case 'exam':
          await renderExamPlanScreen({ ...context, folderId: route.folderId });
          break;
        case 'module':
          await renderModuleScreen({ ...context, moduleId: route.moduleId });
          break;
        case 'review':
          await renderReviewCenter(context);
          break;
        case 'graphs':
          await renderGraphsScreen(context);
          break;
        case 'import':
          await renderImportScreen(context);
          break;
        case 'pdfWorksheet':
          await renderPdfWorksheetScreen(context);
          break;
        case 'debugLog':
          renderDebugLogScreen(context);
          break;
      }
      if (current()) this.appendShell(route, context);
    } finally {
      window.clearTimeout(timer);
      this.timers.delete(timer);
      if (current()) {
        this.root.inert = false;
        this.root.removeAttribute('aria-busy');
      }
    }
  }

  private appendShell(route: AppRoute, context: ScreenContext): void {
    if (route.name === 'today' || route.name === 'exam' || route.name === 'debugLog') return;
    const { navigation } = context;
    const nav = renderBottomNav(isBottomNavSection(route.name) ? route.name : undefined, navigation);
    // A module keeps its own start bar on phones; the sidebar appears from the wide layout up.
    if (route.name === 'module') {
      nav.classList.add('module-nav');
      // Show where the module lives without disabling the way back to it.
      nav.querySelector('.bottom-nav-item')?.classList.add('active', 'is-parent');
    }
    this.root.append(nav);
    this.attachLibraryTree(nav, route, context);
  }

  /** The wide sidebar lists every folder; phones never build it, until the window widens. */
  private attachLibraryTree(nav: HTMLElement, route: AppRoute, context: ScreenContext): void {
    if (typeof matchMedia !== 'function') return;
    const wide = matchMedia(WIDE_LAYOUT_QUERY);
    const attach = () => {
      if (!nav.isConnected) {
        wide.removeEventListener('change', attach);
        return;
      }
      if (!wide.matches || nav.querySelector('.library-tree')) return;
      nav.append(
        renderLibraryTree({
          catalog: context.catalog,
          currentModuleId: route.name === 'module' ? route.moduleId : undefined,
          openModule: context.navigation.module,
          openToday: context.navigation.today,
          loadCards: () => context.store.getReviewCards()
        })
      );
    };
    attach();
    wide.addEventListener('change', attach);
  }
}
