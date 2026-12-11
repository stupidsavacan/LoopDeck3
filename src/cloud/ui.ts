import { el, button } from '../ui/dom';
import { createUiIcon } from '../ui/icons';
import { saveBlob } from '../platform/fileSave';
import { CloudApi, type CloudRevision } from './api';
import { CloudStore } from './store';
import { SyncEngine } from './engine';
import type { StudyRepository } from '../storage/studyRepository';
import { nativeCloud } from '../platform/nativeCloud';
import { isCloudSyncEnabled, CLOUD_SYNC_PAUSED_MESSAGE, DEFAULT_SYNC_API_ORIGIN, isRetiredSyncOrigin } from './availability';
const labels = {
  disabled: '一時停止中',
  offline: '未接続',
  syncing: '同期中',
  ready: '同期済み',
  waiting: '送信・適用待ち',
  error: '同期エラー',
  authentication: '再ログインが必要'
};
const modeLabels = { enabled: '共有', localOnly: 'この端末のみ', excludedByDeletion: '削除済み・自動取得しない' };
export function mountCloudSync(store: CloudStore, repository: StudyRepository, engine: SyncEngine): () => void {
  const host = el('div', 'cloud-sync-control'),
    open = button('', 'cloud-sync-icon'),
    dialog = el('dialog', 'cloud-sync-dialog'),
    content = el('div'),
    close = button('閉じる', 'cloud-sync-close');
  open.setAttribute('aria-label', 'クラウド教材同期の設定');
  open.append(createUiIcon('cloud', 'cloud-sync-svg'));
  dialog.append(content, close);
  host.append(open, dialog);
  document.body.append(host);
  // The trigger belongs to the home hero and scrolls away with it; the dialog stays on <body> so a hero
  // re-render never closes it. Outside home the trigger rests (hidden) in its host.
  const placeTrigger = () => {
    const hero = document.querySelector<HTMLElement>('.home-screen > .hero');
    const target = hero ?? host;
    if (open.parentElement === target) return;
    target.append(open);
    open.classList.toggle('in-hero', !!hero);
    hero?.classList.add('has-cloud-trigger');
  };
  const appRoot = document.getElementById('app') ?? document.body;
  const triggerObserver = new MutationObserver(placeTrigger);
  triggerObserver.observe(appRoot, { childList: true, subtree: true });
  placeTrigger();
  close.onclick = () => dialog.close();
  let active = true;
  const update = () => {
    open.title = labels[engine.status];
    open.dataset.status = engine.status;
    open.setAttribute('aria-label', `クラウド教材同期: ${labels[engine.status]}`);
  };
  const unwatch = engine.subscribe(update);
  update();
  const run = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (e) {
      if (active) content.append(el('p', 'cloud-error', e instanceof Error ? e.message : '処理に失敗しました。'));
    }
  };
  async function show() {
    if (!isCloudSyncEnabled()) {
      if (active) content.replaceChildren(
        el('h2', 'cloud-sync-title', 'クラウド教材同期'),
        el('p', 'cloud-sync-note', CLOUD_SYNC_PAUSED_MESSAGE)
      );
      return;
    }
    const settings = await store.settings();
    if (!active) return;
    content.replaceChildren(
      el('h2', 'cloud-sync-title', 'クラウド教材同期'),
      el('p', 'cloud-sync-lead', '教材と画像だけを共有します。回答・復習・ブックマークは送信しません。')
    );
    if (!settings?.token) {
      const native = nativeCloud();
      if (native && !native.origin()) {
        content.append(
          el(
            'p',
            'cloud-sync-note',
            'このAPKは本番API未設定の検証ビルドです。公開URL確定後、接続先を固定して再ビルドします。オフライン学習は利用できます。'
          )
        );
        return;
      }
      content.append(
        el('p', 'cloud-sync-note', '合言葉でログインすると、選んだ教材をほかの端末と共有できます。共有する教材はログイン後に選べます。')
      );
      const url = el('input', 'cloud-sync-input'),
        name = el('input', 'cloud-sync-input'),
        phrase = el('input', 'cloud-sync-input');
      url.type = 'url';
      url.placeholder = 'https://sync.loopdeck3.workers.dev';
      // Android pins the API origin at build time; a new APK may point at a new server.
      url.value = native?.origin() || (isRetiredSyncOrigin(settings?.apiUrl) ? '' : settings?.apiUrl) || DEFAULT_SYNC_API_ORIGIN;
      url.disabled = !!native;
      url.setAttribute('aria-label', 'API URL');
      name.placeholder = 'この端末の名前';
      name.value = settings?.deviceName ?? '';
      name.setAttribute('aria-label', '端末名');
      phrase.type = 'password';
      phrase.autocomplete = 'current-password';
      phrase.placeholder = '合言葉';
      phrase.setAttribute('aria-label', '合言葉');
      const login = button('ログイン', 'cloud-sync-primary');
      login.onclick = () =>
        void run(async () => {
          login.disabled = true;
          try {
            const api = new CloudApi(url.value.trim());
            const moving = !!settings?.setupComplete && api.base !== settings.apiUrl;
            if (
              moving &&
              !confirm(
                '共有中の教材を新しい接続先へ移します。新しい接続先にない共有教材はこの端末から送信し、ある教材はクラウド側を優先します。未送信の変更は新しい接続先へ送ります。続けますか？'
              )
            )
              return;
            const token = await api.login(phrase.value, name.value.trim() || 'LoopDeck3');
            phrase.value = '';
            if (moving) {
              await store.switchServer(api.base, token, name.value.trim() || 'LoopDeck3', await new CloudApi(api.base, token).heads());
              await show();
              void engine.tick();
              return;
            }
            await store.configure({
              key: 'settings',
              apiUrl: api.base,
              token,
              deviceName: name.value.trim() || 'LoopDeck3',
              setupComplete: settings?.setupComplete ?? false
            });
            await show();
            void engine.tick();
          } finally {
            login.disabled = false;
          }
        });
      // The endpoint is fixed for almost everyone, so it stays folded away instead of leading the form.
      const endpoint = el('details', 'cloud-sync-endpoint disclosure');
      endpoint.append(el('summary', '', '接続先を変更'), url);
      if (!url.value || (settings?.setupComplete && url.value !== settings.apiUrl)) endpoint.open = true;
      content.append(field('端末名', name), field('合言葉', phrase), login, endpoint);
      return;
    }
    const api = new CloudApi(settings.apiUrl, settings.token);
    if (!settings.setupComplete) {
      content.append(
        el(
          'p',
          'cloud-sync-note',
          '初回設定：既存教材は選んだものだけ共有します。同じ教材がクラウドにある場合はクラウド最新版を優先します。選ばない教材は、今後編集してもローカル専用です。設定後の新規インポートは自動共有されます。変更された設問の復習状態は従来どおり整理されます。'
        )
      );
      const backup = button('設定前のバックアップを保存', 'btn cloud-sync-secondary');
      backup.onclick = () =>
        void run(async () => {
          const snapshot = await repository.exportSnapshot();
          await saveBlob(new Blob([JSON.stringify(snapshot)], { type: 'application/json' }), 'loopdeck-before-cloud.json');
        });
      content.append(backup);
      const heads = await api.heads(),
        packs = await repository.getImportedPacks(),
        selected = new Map<string, HTMLInputElement>(),
        excluded = new Map<string, HTMLInputElement>();
      for (const pack of packs) {
        const label = el('label', 'cloud-sync-check'),
          check = el('input');
        check.type = 'checkbox';
        label.append(check, document.createTextNode(`共有する: ${pack.title} (${pack.packId})`));
        content.append(label);
        selected.set(pack.packId, check);
      }
      const local = new Set(packs.map((p) => p.packId));
      for (const head of heads)
        if (!local.has(head.packId)) {
          const label = el('label', 'cloud-sync-check'),
            check = el('input');
          check.type = 'checkbox';
          label.append(check, document.createTextNode(`この端末への取り込みを除外: ${head.title}`));
          content.append(label);
          excluded.set(head.packId, check);
        }
      const finish = button('この設定で自動同期を開始', 'cloud-sync-primary');
      finish.onclick = () =>
        void run(async () => {
          finish.disabled = true;
          try {
            await store.setup(
              [...selected].filter(([, c]) => c.checked).map(([id]) => id),
              [...excluded].filter(([, c]) => c.checked).map(([id]) => id),
              await api.heads()
            );
            await engine.tick();
            await show();
          } finally {
            finish.disabled = false;
          }
        });
      content.append(finish);
      return;
    }
    content.append(
      el('p', `cloud-sync-status is-${engine.status}`, `${labels[engine.status]}${engine.error ? ' — ' + engine.error : ''}`),
      el(
        'p',
        'cloud-sync-note',
        settings.lastSuccess ? `最終同期成功: ${new Date(settings.lastSuccess).toLocaleString()}` : '完全な同期はまだ成功していません。'
      )
    );
    const retry = button('今すぐ再試行', 'btn cloud-sync-secondary');
    retry.onclick = () =>
      void run(async () => {
        await store.retry();
        await engine.tick();
        await show();
      });
    content.append(retry);
    const heads = await api.heads(),
      packs = await repository.getImportedPacks(),
      ids = new Set([...packs.map((p) => p.packId), ...heads.map((h) => h.packId)]);
    for (const id of ids) {
      const head = heads.find((h) => h.packId === id),
        pack = packs.find((p) => p.packId === id),
        state = await store.state(id),
        row = el('section', 'cloud-sync-pack');
      row.append(
        el('h3', '', pack?.title ?? head?.title ?? id),
        el('p', 'cloud-sync-note', `同期: ${modeLabels[state?.mode ?? 'enabled']}${state?.dirty ? ' / 送信待ち' : ''}`)
      );
      const enabled = !state || state.mode === 'enabled',
        toggle = button(enabled ? 'この端末で同期OFF' : 'この端末で同期ON', 'btn cloud-sync-secondary');
      toggle.onclick = () =>
        void run(async () => {
          await store.setEnabled(
            id,
            !enabled,
            (await api.heads()).some((h) => h.packId === id)
          );
          await engine.tick();
          await show();
        });
      row.append(toggle);
      if (head) {
        const history = button('クラウド履歴', 'btn cloud-sync-secondary');
        history.onclick = () =>
          void run(async () => {
            const area = el('div', 'cloud-sync-history');
            for (const revision of await api.history(id)) area.append(revisionRow(api, revision));
            row.append(area);
            history.disabled = true;
          });
        row.append(history);
      }
      content.append(row);
    }
    const logout = button('この端末をログアウト', 'btn cloud-sync-secondary'),
      all = button('全端末をログアウト', 'btn cloud-sync-secondary cloud-sync-danger');
    logout.onclick = () =>
      void run(async () => {
        await api.request('/auth/logout', { method: 'POST' });
        await store.clearToken();
        await show();
      });
    all.onclick = () =>
      void run(async () => {
        if (!confirm('全端末のセッションを無効化します。教材と未送信キューは残ります。')) return;
        await api.request('/auth/logout-all', { method: 'POST' });
        await store.clearToken();
        await show();
      });
    const accountActions = el('div', 'cloud-sync-actions');
    accountActions.append(logout, all);
    content.append(accountActions);
  }
  function revisionRow(api: CloudApi, revision: CloudRevision): HTMLElement {
    const row = el('p', 'cloud-sync-revision'),
      restore = button('この版を新しい最新版として復元', 'btn cloud-sync-secondary');
    row.append(document.createTextNode(`版${revision.revision} · ${revision.committedAt} `), restore);
    restore.onclick = () =>
      void run(async () => {
        restore.disabled = true;
        try {
          await store.restore(api, revision.packId, revision.revision);
          await store.setEnabled(revision.packId, true);
          await engine.tick();
          await show();
        } finally {
          restore.disabled = false;
        }
      });
    return row;
  }
  open.onclick = () => {
    if (!dialog.open) dialog.showModal();
    void run(show);
  };
  return () => {
    active = false;
    unwatch();
    triggerObserver.disconnect();
    open.remove();
    host.remove();
  };
}

/** A visible field label; the input keeps its aria-label, so the accessible name does not change. */
function field(label: string, input: HTMLInputElement): HTMLLabelElement {
  const wrap = el('label', 'cloud-sync-field');
  wrap.append(el('span', 'cloud-sync-label', label), input);
  return wrap;
}
