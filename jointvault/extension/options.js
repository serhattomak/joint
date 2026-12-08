import { featureGranted, requestFeature } from './permissions.js';

const DEFAULT_ENDPOINT = 'http://127.0.0.1:48120/collect';

const els = {
  endpoint: document.getElementById('endpoint'),
  token: document.getElementById('token'),
  connectionBadge: document.getElementById('connectionBadge'),
  captureEnabled: document.getElementById('capture-enabled'),
  captureExt: document.getElementById('capture-ext'),
  captureBadge: document.getElementById('captureBadge'),
  capturePermission: document.getElementById('capture-permission'),
  captureLast: document.getElementById('captureLast'),
  menusEnabled: document.getElementById('menus-enabled'),
  menusBadge: document.getElementById('menusBadge'),
  menusPermission: document.getElementById('menus-permission'),
  sniffEnabled: document.getElementById('sniff-enabled'),
  sniffBadge: document.getElementById('sniffBadge'),
  sniffPermission: document.getElementById('sniff-permission'),
  versionChip: document.getElementById('versionChip'),
  aboutBadge: document.getElementById('aboutBadge'),
  permissionSummary: document.getElementById('permissionSummary'),
  optionsStatus: document.getElementById('optionsStatus'),
};

const MENU_KEYS = ['link', 'image', 'media', 'selection', 'pageAsk', 'pageSilent', 'batch'];
const menuInputs = {};
for (const key of MENU_KEYS) {
  menuInputs[key] = document.getElementById(`menu-${key}`);
}

const state = {
  capture: { enabled: false, granted: false },
  menus: { enabled: false, granted: false },
  sniff: { enabled: false, granted: false },
};

function setStatus(message, tone = '') {
  els.optionsStatus.textContent = message;
  if (tone) els.optionsStatus.dataset.tone = tone;
  else delete els.optionsStatus.dataset.tone;
}

function setBadge(el, label, tone = '') {
  el.textContent = label;
  if (tone) el.dataset.tone = tone;
  else delete el.dataset.tone;
}

function notifyBackground() {
  void chrome.runtime
    .sendMessage({ type: 'jv-permissions-changed' })
    .catch(() => {});
}

function paintFeature(name) {
  const feature = state[name];
  const badge = els[`${name}Badge`];
  const toggle = els[`${name}Enabled`];
  const button = els[`${name}Permission`];

  toggle.checked = feature.enabled;
  if (!feature.enabled) {
    setBadge(badge, 'Kapalı');
    button.hidden = true;
    return;
  }
  if (feature.granted) {
    setBadge(badge, 'Açık', 'local');
    button.hidden = true;
  } else {
    setBadge(badge, 'İzin gerekli', 'warn');
    button.hidden = false;
  }
}

function paintMenus() {
  paintFeature('menus');
  const active = state.menus.enabled && state.menus.granted;
  for (const key of MENU_KEYS) {
    if (menuInputs[key]) menuInputs[key].disabled = !active;
  }
}

function paintAll() {
  paintFeature('capture');
  paintMenus();
  paintFeature('sniff');
}

function paintLast(last) {
  if (!last) {
    els.captureLast.textContent = 'Son devralınan: —';
    return;
  }
  const when = new Date(last.at || Date.now()).toLocaleTimeString('tr-TR', {
    hour: '2-digit',
    minute: '2-digit',
  });
  const outcome =
    last.outcome === 'ok'
      ? 'devralındı'
      : last.outcome === 'offline'
        ? 'uygulama kapalıydı'
        : 'devredilemedi';
  els.captureLast.textContent = `Son devralınan: ${last.filename || last.url} · ${outcome} · ${when}`;
}

function captureFromStorage(capture) {
  return {
    enabled: capture ? capture.enabled === true : false,
    extensions:
      capture && Array.isArray(capture.extensions)
        ? capture.extensions.map((s) => String(s)).filter(Boolean)
        : [],
  };
}

function menusFromStorage(menus) {
  const value = menus || {};
  return {
    enabled: value.enabled === true,
    link: value.link !== false,
    image: value.image !== false,
    media: value.media !== false,
    selection: value.selection !== false,
    pageAsk: value.pageAsk !== false,
    pageSilent: value.pageSilent !== false,
    batch: value.batch !== false,
  };
}

async function saveCapture() {
  const extensions = els.captureExt.value
    .split(',')
    .map((s) => s.trim().replace(/^\./, '').toLowerCase())
    .filter(Boolean);
  await chrome.storage.local.set({
    capture: { enabled: state.capture.enabled, extensions },
  });
}

async function saveMenus() {
  const menus = { enabled: state.menus.enabled };
  for (const key of MENU_KEYS) {
    menus[key] = menuInputs[key] ? menuInputs[key].checked : true;
  }
  await chrome.storage.local.set({ menus });
}

async function refreshGrants() {
  const [capture, menus, sniff] = await Promise.all([
    featureGranted('capture'),
    featureGranted('menus'),
    featureGranted('sniff'),
  ]);
  state.capture.granted = capture;
  state.menus.granted = menus;
  state.sniff.granted = sniff;
  paintAll();

  const granted = [];
  if (capture) granted.push('tüm sitelerde devral');
  if (menus) granted.push('sağ tık menüleri');
  if (sniff) granted.push('sayfa kaynağı koklama');
  els.permissionSummary.textContent =
    granted.length > 0
      ? `Verilen isteğe bağlı izinler: ${granted.join(', ')}.`
      : 'İsteğe bağlı izin verilmedi; yalnız zorunlu izinler etkin.';
}

async function load() {
  const cfg = await chrome.storage.local.get({
    endpoint: DEFAULT_ENDPOINT,
    token: '',
    capture: null,
    menus: null,
    sniff: null,
    lastCapture: null,
  });

  els.endpoint.value = cfg.endpoint || DEFAULT_ENDPOINT;
  els.token.value = cfg.token || '';

  const capture = captureFromStorage(cfg.capture);
  state.capture.enabled = capture.enabled;
  els.captureExt.value = capture.extensions.join(', ');

  const menus = menusFromStorage(cfg.menus);
  state.menus.enabled = menus.enabled;
  for (const key of MENU_KEYS) {
    if (menuInputs[key]) menuInputs[key].checked = menus[key];
  }

  state.sniff.enabled = cfg.sniff ? cfg.sniff.enabled === true : false;
  paintLast(cfg.lastCapture);

  const version = chrome.runtime.getManifest().version;
  els.versionChip.textContent = `v${version}`;
  els.aboutBadge.textContent = `v${version}`;

  await refreshGrants();
  // Güncelleme bildirimi ayarlar sayfası görülünce düşer.
  if (cfg.extPermissionsNotice) {
    await chrome.storage.local.set({ extPermissionsNotice: false });
  }
}

els.endpoint.addEventListener('change', async () => {
  const endpoint = els.endpoint.value.trim() || DEFAULT_ENDPOINT;
  els.endpoint.value = endpoint;
  await chrome.storage.local.set({ endpoint });
  setBadge(els.connectionBadge, 'Kaydedildi', 'local');
  setStatus('Köprü adresi kaydedildi.', 'ok');
});

els.token.addEventListener('change', async () => {
  await chrome.storage.local.set({ token: els.token.value.trim() });
  setBadge(els.connectionBadge, 'Kaydedildi', 'local');
  setStatus('Eşleşme anahtarı kaydedildi.', 'ok');
});

els.captureEnabled.addEventListener('change', async () => {
  const want = els.captureEnabled.checked;
  if (want) {
    const granted = await requestFeature('capture');
    state.capture.granted = granted;
    if (!granted) {
      state.capture.enabled = false;
      paintFeature('capture');
      setStatus(
        'İzin verilmedi: tüm sitelerde devralma için tarayıcı izni gerekli.',
        'error',
      );
      return;
    }
  }
  state.capture.enabled = want;
  await saveCapture();
  paintFeature('capture');
  notifyBackground();
  setStatus(want ? 'Tarayıcıdan devralma açıldı.' : 'Tarayıcıdan devralma kapatıldı.', 'ok');
});

els.captureExt.addEventListener('change', async () => {
  await saveCapture();
  setStatus('Devralınacak uzantı listesi kaydedildi.', 'ok');
});

els.capturePermission.addEventListener('click', async () => {
  const granted = await requestFeature('capture');
  state.capture.granted = granted;
  if (!granted) {
    paintFeature('capture');
    setStatus('İzin verilmedi: tüm sitelerde devralma için tarayıcı izni gerekli.', 'error');
    return;
  }
  state.capture.enabled = true;
  await saveCapture();
  paintFeature('capture');
  notifyBackground();
  setStatus('İzin verildi: tarayıcıdan devralma açık.', 'ok');
});

els.menusEnabled.addEventListener('change', async () => {
  const want = els.menusEnabled.checked;
  if (want) {
    const granted = await requestFeature('menus');
    state.menus.granted = granted;
    if (!granted) {
      state.menus.enabled = false;
      paintMenus();
      setStatus('İzin verilmedi: sağ tık menüleri için platform erişimi gerekli.', 'error');
      return;
    }
  }
  state.menus.enabled = want;
  await saveMenus();
  paintMenus();
  notifyBackground();
  setStatus(want ? 'Sağ tık menüleri açıldı.' : 'Sağ tık menüleri kapatıldı.', 'ok');
});

for (const key of MENU_KEYS) {
  menuInputs[key]?.addEventListener('change', async () => {
    await saveMenus();
    setStatus('Sağ tık menüsü tercihi kaydedildi.', 'ok');
  });
}

els.menusPermission.addEventListener('click', async () => {
  const granted = await requestFeature('menus');
  state.menus.granted = granted;
  if (!granted) {
    paintMenus();
    setStatus('İzin verilmedi: sağ tık menüleri için platform erişimi gerekli.', 'error');
    return;
  }
  state.menus.enabled = true;
  await saveMenus();
  paintMenus();
  notifyBackground();
  setStatus('İzin verildi: sağ tık menüleri açık.', 'ok');
});

els.sniffEnabled.addEventListener('change', async () => {
  const want = els.sniffEnabled.checked;
  if (want) {
    const granted = await requestFeature('sniff');
    state.sniff.granted = granted;
    if (!granted) {
      state.sniff.enabled = false;
      paintFeature('sniff');
      setStatus('İzin verilmedi: sayfa kaynağı koklama için tüm sitelerde ağ erişimi gerekli.', 'error');
      return;
    }
  }
  state.sniff.enabled = want;
  await chrome.storage.local.set({ sniff: { enabled: want } });
  paintFeature('sniff');
  notifyBackground();
  setStatus(want ? 'Sayfa kaynağı koklama açıldı.' : 'Sayfa kaynağı koklama kapatıldı.', 'ok');
});

els.sniffPermission.addEventListener('click', async () => {
  const granted = await requestFeature('sniff');
  state.sniff.granted = granted;
  if (!granted) {
    paintFeature('sniff');
    setStatus('İzin verilmedi: sayfa kaynağı koklama için tüm sitelerde ağ erişimi gerekli.', 'error');
    return;
  }
  state.sniff.enabled = true;
  await chrome.storage.local.set({ sniff: { enabled: true } });
  paintFeature('sniff');
  notifyBackground();
  setStatus('İzin verildi: sayfa kaynağı koklama açık.', 'ok');
});

if (chrome.permissions && chrome.permissions.onAdded) {
  chrome.permissions.onAdded.addListener(() => void refreshGrants());
  if (chrome.permissions.onRemoved) {
    chrome.permissions.onRemoved.addListener(() => void refreshGrants());
  }
}

void load().catch((error) => {
  setStatus('Ayarlar yüklenemedi: ' + (error && error.message ? error.message : error), 'error');
});
