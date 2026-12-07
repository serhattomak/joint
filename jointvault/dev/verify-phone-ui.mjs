/*
 * Telefon erişimi ARAYÜZ sondası — üretim kodu DEĞİL.
 *
 * NE KANITLAR (masaüstü):
 *   1. Ayarlar → Telefon erişimi bölümü kapalıyken açıklama + anahtar + 3 adımlı rehber + uyarı çizer.
 *   2. Anahtar açılınca QR, mDNS/IP adresleri, kopyalama, 8 haneli kod ve geri sayım görünür.
 *   3. Telefon eşleşmesi elle yenileme olmadan "Eşleşti" gösterir; cihaz kendiliğinden listeye düşer.
 *   4. Cihaz satır içi yeniden adlandırılır, ad kalıcıdır; iptal onay ister ve cihaz listeden düşer.
 *   5. Telefon yüklemesi İndirme Yöneticisi'nde "Telefon · <cihaz>" kaynağıyla görünür.
 *   6. Telefon erişimi açıkken pencere kapatma (close_behavior=quit olsa bile) gizler.
 *
 * NE KANITLAR (mobil sayfa, 360px):
 *   6. /pair#kod otomatik, /pair formu elle eşleşir; token yokken sekmeler kilitli.
 *   7. Gönder: link formatları, koleksiyon seçimi, çoklu dosya, parçalı yükleme,
 *      kopmada HEAD ile devam (offset), dosya başına yüzde/iptal, "Arşive eklendi".
 *   8. Kütüphane: arama, tür/kategori/koleksiyon çipleri, kapak ızgarası,
 *      404 küçük resimde yer tutucu, detayda <img>/<audio>/<video>, Range (206).
 *   9. Transferler: Tümü / Süren / Tamamlanan filtreleri, tamamlananı telefona indirme.
 *  10. Bağlantı bandı, 5 sn'lik yeniden deneme, çevrimdışı eylemlerin pasifliği.
 *  11. 360px'te yatay taşma 0, açık/koyu tema, ≥44px dokunma hedefleri, odak.
 *
 *   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"
 *   npx tauri dev
 *   node dev/verify-phone-ui.mjs
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  OUT_DIR,
  endProbe,
  ensureOutDir,
  findAppPage,
  launchEvidenceBrowser,
  waitForCdp,
} from './lib/browser.mjs';

const CDP = process.env.JV_CDP ?? 'http://127.0.0.1:9222';
const BRIDGE = 'http://127.0.0.1:48120';
const DEVICE_NAME = 'verify-phone-ui';
const RENAMED_DEVICE = 'verify-phone-ui-yeni';
const MANUAL_DEVICE = 'verify-phone-ui-elle';
const FILE_NAME = 'verify-phone-ui.txt';
const STAMP = Date.now();
const PREFIX = `jv-phone-ui-${STAMP}`;
const VIEW = { width: 360, height: 740 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (value) => createHash('sha256').update(value).digest('hex');

const waitFor = async (fn, timeout = 15_000, interval = 250) => {
  const end = Date.now() + timeout;
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {
      /* yeniden dene */
    }
    if (Date.now() > end) return null;
    await sleep(interval);
  }
};

const main = async () => {
  const browser = await waitForCdp(CDP);
  if (!browser) {
    console.error(`Uygulamaya bağlanılamadı (${CDP}).`);
    return endProbe(2);
  }
  const page = findAppPage(browser);
  if (!page) {
    console.error('Uygulama penceresi bulunamadı.');
    return endProbe(2);
  }
  await page.waitForLoadState('load');
  await sleep(1500);
  console.log(`bağlandı: ${page.url()}`);

  const results = [];
  const report = (label, ok, detail) => {
    results.push({ label, ok, detail: detail ?? null });
    console.log(`${ok ? 'GEÇTİ' : 'KALDI'}  ${label}${detail ? ` — ${detail}` : ''}`);
  };

  const invoke = (cmd, args) =>
    page.evaluate(
      async ({ c, a }) => {
        try {
          return { ok: true, value: await window.__TAURI_INTERNALS__.invoke(c, a) };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
      { c: cmd, a: args },
    );

  const windowCmd = (cmd, args = {}) =>
    page.evaluate(
      async ({ c, a }) => window.__TAURI_INTERNALS__.invoke(c, { label: 'main', ...a }),
      { c: cmd, a: args },
    );

  const sqlSelect = async (query, values = []) => {
    const out = await invoke('plugin:sql|select', { db: 'sqlite:jointvault.db', query, values });
    return out.ok ? out.value : null;
  };

  const downloadDir = await invoke('get_download_dir');
  if (!downloadDir.ok) {
    console.error('İndirme klasörü okunamadı.');
    return endProbe(1);
  }
  const phoneDir = join(downloadDir.value, 'Telefon');

  const before = await invoke('phone_access_status');
  if (!before.ok) {
    console.error('Telefon erişimi durumu okunamadı.');
    return endProbe(1);
  }
  const originalEnabled = Boolean(before.value?.enabled);
  const devicesBefore = await invoke('phone_access_devices');
  const originalIds = new Set((devicesBefore.ok ? devicesBefore.value : []).map((d) => d.id));

  const createdItems = new Set();
  let collectionId = '';
  let collectionName = '';
  let mobileBrowser = null;
  let linkServer = null;
  let fixtureDir = '';

  const cleanup = async () => {
    try {
      const deviceList = await invoke('phone_access_devices');
      if (deviceList.ok) {
        for (const device of deviceList.value) {
          if (!originalIds.has(device.id)) await invoke('phone_access_revoke', { deviceId: device.id });
        }
      }
      if (collectionId) {
        await invoke('plugin:sql|execute', {
          db: 'sqlite:jointvault.db',
          query: 'DELETE FROM items WHERE collection_id = ?',
          values: [collectionId],
        });
        await invoke('plugin:sql|execute', {
          db: 'sqlite:jointvault.db',
          query: 'DELETE FROM collections WHERE id = ?',
          values: [collectionId],
        });
      }
      const rows = await sqlSelect("SELECT id FROM items WHERE local_path LIKE '%jv-phone-ui-%' OR source LIKE 'telefon:verify-phone-ui%'");
      for (const row of rows || []) createdItems.add(row.id);
      await invoke('plugin:sql|execute', {
        db: 'sqlite:jointvault.db',
        query: "DELETE FROM downloads WHERE filename LIKE 'jv-phone-ui-%' OR source LIKE 'telefon:verify-phone-ui%'",
        values: [],
      });
      await invoke('plugin:sql|execute', {
        db: 'sqlite:jointvault.db',
        query: "DELETE FROM items WHERE local_path LIKE '%jv-phone-ui-%' OR source LIKE 'telefon:verify-phone-ui%'",
        values: [],
      });
      for (const id of createdItems) {
        const thumb = join(process.env.APPDATA ?? '', 'com.joint.vault', 'phone_thumbs', `${sha(id)}.jpg`);
        try { rmSync(thumb, { force: true }); } catch { /* yoksa sorun değil */ }
      }
      if (existsSync(phoneDir)) {
        for (const name of readdirSync(phoneDir)) {
          if (name.startsWith(PREFIX) || name.startsWith(FILE_NAME)) {
            try { rmSync(join(phoneDir, name), { force: true }); } catch { /* kilitli */ }
          }
        }
      }
      if (fixtureDir) {
        try { rmSync(fixtureDir, { recursive: true, force: true }); } catch { /* yoksa */ }
      }
      if (mobileBrowser) {
        try { await mobileBrowser.close(); } catch { /* zaten kapalı */ }
      }
      if (linkServer) {
        try { linkServer.close(); } catch { /* zaten kapalı */ }
      }
      await invoke('phone_access_set_enabled', { enabled: originalEnabled });
    } catch (e) {
      console.error('temizlik hatası:', String(e?.message ?? e));
    }
  };

  /* --- 1) Ayarlar → Telefon erişimi, kapalı durum ----------------------- */
  await invoke('phone_access_set_enabled', { enabled: false });
  await sleep(700);

  try {
    await page.keyboard.press('Escape').catch(() => null);
    await page.getByRole('button', { name: 'Ayarlar' }).first().click();
    await sleep(900);
    await page.getByRole('button', { name: 'Telefon erişimi' }).first().click();
    await sleep(900);

    report(
      'kapalı bölüm açıklaması görünür',
      await page.getByText('Aynı ağdaki telefondan dosya gönderin').first().isVisible().catch(() => false),
    );
    report(
      'düz HTTP uyarısı görünür',
      await page.getByText('Düz HTTP; güvenilmeyen ağlarda kullanmayın.').first().isVisible().catch(() => false),
    );
    const toggle = page.getByRole('switch', { name: 'Telefon erişimi' });
    report('anahtar kapalı başlar', (await toggle.getAttribute('aria-checked')) === 'false');
    report(
      'kapalıyken eşleşme bölümü çizilmez',
      !(await page.getByText('Eşleşme kodu').isVisible().catch(() => false)),
    );
    report(
      'kapalıyken "Telefon erişimi nedir" rehberi görünür',
      await page.getByText('Telefon erişimi nedir?').first().isVisible().catch(() => false),
    );
    const guideCount = await page
      .locator('ol li')
      .filter({ hasText: /Wi-Fi|QR kodu|indirmeler doğrudan/ })
      .count()
      .catch(() => 0);
    report('rehber üç adımdır', guideCount === 3, `${guideCount} adım`);

    /* --- 2) Aç: QR + URL + kod + geri sayım ------------------------------ */
    await toggle.click();
    await sleep(1500);
    report('anahtar açık duruma geçti', (await toggle.getAttribute('aria-checked')) === 'true');

    const pair = await invoke('phone_access_pair_info');
    if (!pair.ok) {
      report('eşleşme bilgisi alındı', false, String(pair.error).slice(0, 120));
      return endProbe(1);
    }
    const pairInfo = pair.value;

    const liveStatus = await invoke('phone_access_status');
    const statusNow = liveStatus.ok ? liveStatus.value : {};
    const lanBase = String(statusNow.lanUrl ?? '').replace(/\/+$/, '');
    const mdnsHost = statusNow.mdnsHost || 'jointvault.local';
    const primaryUrl = pairInfo.mdns
      ? `http://${mdnsHost}:48120/pair#${pairInfo.code}`
      : lanBase
        ? `${lanBase}/pair#${pairInfo.code}`
        : pairInfo.url;
    const secondaryUrl = pairInfo.mdns
      ? lanBase
        ? `${lanBase}/pair#${pairInfo.code}`
        : null
      : statusNow.mdnsHost
        ? `http://${statusNow.mdnsHost}:48120/pair#${pairInfo.code}`
        : null;

    const qr = page.getByRole('img', { name: 'Eşleşme QR kodu' });
    const qrSrc = (await qr.getAttribute('src').catch(() => '')) ?? '';
    report('QR görseli çizildi', await qr.isVisible().catch(() => false));
    report('QR güvenli data: adresinden geldi', qrSrc.startsWith('data:image/svg+xml'));
    report(
      'eşleşme adresi görünür',
      await page.getByText(primaryUrl, { exact: true }).first().isVisible().catch(() => false),
      primaryUrl,
    );
    report(
      pairInfo.mdns ? 'mDNS adresi birincil' : 'IP adresi birincil (mDNS yok)',
      pairInfo.mdns
        ? primaryUrl.includes('jointvault.local')
        : Boolean(lanBase),
      pairInfo.mdns ? mdnsHost : lanBase || 'LAN adresi yok',
    );
    if (secondaryUrl && secondaryUrl !== primaryUrl) {
      report(
        'LAN IP ikincil adres görünür',
        await page.getByText(secondaryUrl, { exact: true }).first().isVisible().catch(() => false),
        secondaryUrl,
      );
    }
    const hintVisible = await page
      .getByText(/Android.*\.local çözülmezse IP adresini kullanın\./)
      .first()
      .isVisible()
      .catch(() => false);
    report('".local çözülmezse IP" ipucu görünür', pairInfo.mdns ? hintVisible : true);

    const primaryCopyLabel = pairInfo.mdns
      ? 'mDNS adresini kopyala'
      : 'IP adresini kopyala';
    const copyPrimary = page
      .getByRole('button', { name: primaryCopyLabel })
      .first();
    await copyPrimary.click();
    await sleep(400);
    const copyFeedback = ((await copyPrimary.textContent().catch(() => '')) ?? '').includes(
      'Kopyalandı',
    );
    const clipboard = await invoke('plugin:clipboard-manager|read_text');
    report(
      'kopyala düğmesi adresi panoya yazar',
      copyFeedback && clipboard.ok && clipboard.value === primaryUrl,
      copyFeedback ? String(clipboard.value ?? '').slice(0, 90) : 'geri bildirim yok',
    );
    if (statusNow.mdnsError) {
      report(
        'mDNS hatası kısa uyarıyla görünür',
        await page.getByText(/mDNS yayını kurulamadı/).first().isVisible().catch(() => false),
        statusNow.mdnsError,
      );
    } else {
      report('mDNS yayını etkin', Boolean(statusNow.mdnsHost), statusNow.mdnsHost ?? 'yok');
    }
    report(
      '8 haneli kod görünür',
      await page.getByText(pairInfo.code, { exact: true }).first().isVisible().catch(() => false),
    );

    const countdownText = async () => {
      const el = page.getByText(/^\d{2}:\d{2}$/).first();
      return (await el.textContent().catch(() => null))?.trim() ?? null;
    };
    const firstCount = await countdownText();
    await sleep(1400);
    const secondCount = await countdownText();
    report(
      'geri sayım ilerliyor',
      Boolean(firstCount && secondCount && firstCount !== secondCount),
      `${firstCount} → ${secondCount}`,
    );

    /* --- 3) Test cihazı eşleştir, listede gör, iptal et ------------------ */
    const pairRes = await fetch(`${BRIDGE}/phone/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: pairInfo.code, deviceName: DEVICE_NAME }),
    });
    const paired = pairRes.ok ? await pairRes.json() : null;
    report('test cihazı eşleşti', pairRes.ok && Boolean(paired?.token), `HTTP ${pairRes.status}`);

    await waitFor(
      () =>
        page
          .getByText(`Eşleşti: ${DEVICE_NAME}`, { exact: true })
          .first()
          .isVisible()
          .catch(() => false),
      12_000,
      400,
    );
    report(
      'eşleşme elle yenileme olmadan "Eşleşti" gösterdi',
      await page
        .getByText(`Eşleşti: ${DEVICE_NAME}`, { exact: true })
        .first()
        .isVisible()
        .catch(() => false),
    );
    const autoListed = await waitFor(
      () =>
        page
          .getByText(DEVICE_NAME, { exact: true })
          .first()
          .isVisible()
          .catch(() => false),
      8_000,
      400,
    );
    report('cihaz listesi kendiliğinden tazelendi', Boolean(autoListed));
    report(
      'son görülme yazılı',
      await page.getByText(/Son görülme:/).first().isVisible().catch(() => false),
    );

    /* Açık tema: aynı bölüm, token'larla; QR ve uyarı okunur kalmalı. */
    const isDark = () => page.evaluate(() => document.documentElement.classList.contains('dark'));
    const themeBtn = page.locator('button[aria-label*="tema"]').first();
    for (let i = 0; i < 3 && (await isDark()); i++) {
      await themeBtn.click();
      await sleep(300);
    }
    report(
      'açık temada QR ve uyarı görünür',
      !(await isDark()) &&
        (await page.getByRole('img', { name: 'Eşleşme QR kodu' }).isVisible().catch(() => false)) &&
        (await page.getByText('Düz HTTP; güvenilmeyen ağlarda kullanmayın.').first().isVisible().catch(() => false)),
    );

    ensureOutDir();
    await page.screenshot({ path: resolve(OUT_DIR, 'phone-access-settings-light.png'), fullPage: true });
    for (let i = 0; i < 3 && !(await isDark()); i++) {
      await themeBtn.click();
      await sleep(300);
    }
    await page.screenshot({ path: resolve(OUT_DIR, 'phone-access-settings.png'), fullPage: true });
    writeFileSync(
      resolve(OUT_DIR, 'phone-access-settings.json'),
      JSON.stringify({
        synthetic: false,
        capturedAt: new Date().toISOString(),
        pair: pairInfo.url,
        mdns: pairInfo.mdns,
        mdnsHost: statusNow.mdnsHost ?? null,
        lanUrl: statusNow.lanUrl ?? null,
        mdnsError: statusNow.mdnsError ?? null,
        results,
      }, null, 2),
      'utf8',
    );

    /* --- 4) Telefon yüklemesi → İndirme Yöneticisi kaynak etiketi --------- */
    let uploadedName = FILE_NAME;
    if (paired?.token) {
      const form = new FormData();
      form.append('file', new Blob([`phone-ui-evidence ${new Date().toISOString()}\n`]), FILE_NAME);
      const upRes = await fetch(`${BRIDGE}/phone/upload`, {
        method: 'POST',
        headers: { authorization: `Bearer ${paired.token}` },
        body: form,
      });
      const uploaded = upRes.ok ? await upRes.json() : null;
      uploadedName = uploaded?.[0]?.filename ?? FILE_NAME;
      report('telefon yüklemesi kaydedildi', upRes.ok && uploaded?.[0]?.status === 'completed', `HTTP ${upRes.status}`);
    } else {
      report('telefon yüklemesi kaydedildi', false, 'eşleşme token yok');
    }

    await page.getByRole('button', { name: 'Arşive Dön' }).click();
    await sleep(700);
    await page.getByRole('button', { name: 'İndirme Yöneticisi' }).first().click();
    await sleep(1800);
    report(
      'indirme satırı "Telefon · cihaz" etiketiyle görünür',
      await page.getByText(`Telefon · ${DEVICE_NAME}`, { exact: false }).first().isVisible().catch(() => false),
    );
    await page.screenshot({ path: resolve(OUT_DIR, 'phone-access-downloads.png'), fullPage: true });

    /* --- 5) Yeniden adlandırma + iptal onay akışı (yalnız bu sondanın cihazı) */
    await page.getByRole('button', { name: 'Ayarlar' }).first().click();
    await sleep(800);
    await page.getByRole('button', { name: 'Telefon erişimi' }).first().click();
    await sleep(1200);
    const testRow = page.locator('li').filter({ hasText: DEVICE_NAME }).first();
    await testRow.getByRole('button', { name: 'Yeniden adlandır', exact: true }).click();
    await sleep(300);
    report(
      'yeniden adlandırma satır içi girişe döndü',
      await page.getByRole('textbox', { name: 'Cihaz adı' }).isVisible().catch(() => false),
    );
    await page.getByRole('textbox', { name: 'Cihaz adı' }).fill(RENAMED_DEVICE);
    await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
    await sleep(800);
    report(
      'yeni ad listede göründü',
      await page.getByText(RENAMED_DEVICE, { exact: true }).first().isVisible().catch(() => false),
    );
    const renamed = await invoke('phone_access_devices');
    report(
      'yeni ad kalıcı',
      renamed.ok && renamed.value.some((device) => device.name === RENAMED_DEVICE),
      renamed.ok ? `${renamed.value.length} cihaz` : String(renamed.error),
    );

    const renamedRow = page.locator('li').filter({ hasText: RENAMED_DEVICE }).first();
    await renamedRow.getByRole('button', { name: 'İptal', exact: true }).click();
    await sleep(400);
    report(
      'iptal onay ister',
      await page.getByText('Erişim iptal edilsin mi?').first().isVisible().catch(() => false),
    );
    await page.getByRole('button', { name: 'İptal et' }).click();
    await sleep(1000);
    report(
      'cihaz iptalden sonra listeden düştü',
      !(await page.getByText(RENAMED_DEVICE, { exact: true }).first().isVisible().catch(() => false)),
    );

    /* --- 6) Kapat: erişim kapalı ------------------------------------------ */
    await toggle.click();
    await sleep(1000);
    report('anahtar kapandı', (await toggle.getAttribute('aria-checked')) === 'false');
    report(
      'kapalıyken eşleşme bölümü kalktı',
      !(await page.getByText('Eşleşme kodu').isVisible().catch(() => false)),
    );

    /* --- 7) Masaüstü test verisini temizle -------------------------------- */
    const del = await invoke('plugin:sql|execute', {
      db: 'sqlite:jointvault.db',
      query: `DELETE FROM downloads WHERE source = 'telefon:${DEVICE_NAME}'`,
      values: [],
    });
    report('test indirme kaydı silindi', del.ok, del.ok ? '' : String(del.error).slice(0, 120));

    const uploadedPath = join(phoneDir, uploadedName);
    let fileRemoved = true;
    if (existsSync(uploadedPath)) {
      try { rmSync(uploadedPath); } catch { fileRemoved = false; }
    }
    report('test dosyası diskten silindi', fileRemoved, uploadedPath);

    const devicesAfter = await invoke('phone_access_devices');
    report(
      'test cihazı listede kalmadı',
      devicesAfter.ok &&
        !devicesAfter.value.some(
          (d) => d.name === DEVICE_NAME || d.name === RENAMED_DEVICE,
        ),
      devicesAfter.ok ? `${devicesAfter.value.length} cihaz (kullanıcı cihazları korunur)` : String(devicesAfter.error),
    );

    /*
     * --- 8) Pencere davranışı: erişim açıkken kapatma tepsiye gizler ------
     * Bu adım en sonda: pencere gizlenir; Tauri komutları çalışmaya devam eder.
     */
    const originalClose = await invoke('get_close_behavior');
    await invoke('set_close_behavior', { mode: 'quit' });
    await invoke('phone_access_set_enabled', { enabled: true });
    await sleep(900);
    await windowCmd('plugin:window|close').catch(() => null);
    await sleep(1400);
    const visible = await windowCmd('plugin:window|is_visible').catch(() => null);
    report(
      'erişim açıkken kapatma pencereyi gizler (quit tercihine rağmen)',
      visible === false,
      `is_visible=${String(visible)}`,
    );
    await invoke('phone_access_set_enabled', { enabled: false });
    if (originalClose.ok) await invoke('set_close_behavior', { mode: originalClose.value });

    /* ====================================================================
     * MOBİL SAYFA (gerçek köprü, ayrı kanıt tarayıcısı, 360px)
     * ================================================================== */
    console.log('\n--- Mobil sayfa ---');
    await invoke('phone_access_set_enabled', { enabled: true });
    await sleep(1000);
    const served = await waitFor(async () => {
      const res = await fetch(`${BRIDGE}/pair`, { redirect: 'manual' });
      return res.status === 200;
    }, 10_000);
    report('mobil sayfa köprüden servis ediliyor', Boolean(served), `${BRIDGE}/pair`);

    /* Koleksiyon: sayfa açılmadan önce yazılmalı ki taksonomiye girsin. */
    collectionId = `verify-${STAMP}`;
    collectionName = `Doğrulama ${STAMP}`;
    const colIns = await invoke('plugin:sql|execute', {
      db: 'sqlite:jointvault.db',
      query: 'INSERT INTO collections (id, name) VALUES (?, ?)',
      values: [collectionId, collectionName],
    });
    report('test koleksiyonu oluşturuldu', colIns.ok, colIns.ok ? collectionName : String(colIns.error));

    /* Medya fixture'ları (dış ağ yok): görsel, ses, video, parçalı yükleme. */
    fixtureDir = mkdtempSync(join(tmpdir(), 'jv-phone-ui-'));
    const imagePath = join(fixtureDir, `${PREFIX}-gorsel.png`);
    const audioPath = join(fixtureDir, `${PREFIX}-ses.wav`);
    const videoPath = join(fixtureDir, `${PREFIX}-video.mp4`);
    const chunkPath = join(fixtureDir, `${PREFIX}-parca.bin`);
    const ffmpeg = process.env.JV_FFMPEG ?? 'ffmpeg';
    const ff = (args) => spawnSync(ffmpeg, args, { encoding: 'utf8' });
    const imgGen = ff(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=480x320:rate=1', '-frames:v', '1', imagePath]);
    const audGen = ff(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'pcm_s16le', audioPath]);
    const vidGen = ff(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=15', '-t', '1', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', videoPath]);
    const fixturesOk = [imgGen, audGen, vidGen].every((r) => r.status === 0) &&
      [imagePath, audioPath, videoPath].every((p) => existsSync(p));
    // 4 MB parça sınırının üstünde: ikinci PUT yarıda kesilip offset'ten sürer.
    const chunkBytes = 5 * 1024 * 1024 + 321;
    writeFileSync(chunkPath, Buffer.alloc(chunkBytes, 0x5a));
    report('medya fixture\'ları üretildi (ffmpeg)', fixturesOk, fixturesOk ? 'görsel + ses + video' : ffmpeg);

    const mobilePair = await invoke('phone_access_pair_info');
    if (!mobilePair.ok) {
      report('mobil eşleşme kodu alındı', false, String(mobilePair.error).slice(0, 120));
      return endProbe(1);
    }

    mobileBrowser = await launchEvidenceBrowser();
    ensureOutDir();

    /* --- 9) Elle eşleşme: form + etiketler + kilitli sekmeler ------------- */
    const manualCtx = await mobileBrowser.newContext({
      viewport: VIEW,
      deviceScaleFactor: 2,
      colorScheme: 'light',
      isMobile: true,
      hasTouch: true,
      acceptDownloads: true,
    });
    const manual = await manualCtx.newPage();
    await manual.goto(`${BRIDGE}/pair`, { waitUntil: 'load' });
    await manual.waitForSelector('#pairForm:not(.hidden)');
    report(
      'elle eşleşmede form görünür, sekmeler kilitli',
      (await manual.locator('#tabSendBtn').isDisabled()) &&
        (await manual.locator('#tabLibraryBtn').isDisabled()) &&
        (await manual.locator('#tabTransfersBtn').isDisabled()),
    );
    const labelCount = await manual.evaluate(() =>
      ['pairCode', 'pairName'].every((id) => document.getElementById(id)?.labels?.length === 1),
    );
    report('eşleşme alanlarının etiketleri bağlı', labelCount);
    await manual.screenshot({ path: resolve(OUT_DIR, 'phone-mobile-pair.png') });
    await manual.fill('#pairCode', mobilePair.value.code);
    await manual.fill('#pairName', MANUAL_DEVICE);
    await manual.click('#pairSubmit');
    const manualIn = await waitFor(
      () => manual.evaluate(() => !document.getElementById('panelSend').classList.contains('hidden')),
      15_000,
    );
    const manualToken = await manual.evaluate(() => localStorage.getItem('jv-phone-token') || '');
    report('elle eşleşme Gönder sekmesini açtı', Boolean(manualIn && manualToken), manualToken ? 'token var' : 'token yok');
    await manualCtx.close();

    /* --- 10) /pair#kod otomatik eşleşme ---------------------------------- */
    const autoPair = await invoke('phone_access_pair_info');
    if (!autoPair.ok) {
      report('otomatik eşleşme kodu alındı', false, String(autoPair.error).slice(0, 120));
      return endProbe(1);
    }
    const ctx = await mobileBrowser.newContext({
      viewport: VIEW,
      deviceScaleFactor: 2,
      colorScheme: 'light',
      isMobile: true,
      hasTouch: true,
      acceptDownloads: true,
    });
    const mobile = await ctx.newPage();
    await mobile.goto(`${BRIDGE}/pair#${autoPair.value.code}`, { waitUntil: 'load' });
    const autoIn = await waitFor(
      () => mobile.evaluate(() => !document.getElementById('panelSend').classList.contains('hidden')),
      15_000,
    );
    const autoToken = await mobile.evaluate(() => localStorage.getItem('jv-phone-token') || '');
    const autoDevice = await mobile.evaluate(() => localStorage.getItem('jv-phone-id') || '');
    const cleanUrl = await mobile.evaluate(() => location.pathname === '/' && !location.hash);
    report('hash\'li adres otomatik eşleşti', Boolean(autoIn && autoToken) && cleanUrl, `${BRIDGE}/pair#…`);
    const connected = await waitFor(
      () => mobile.evaluate(() => document.getElementById('pcStatusText')?.textContent === 'PC: bağlı'),
      10_000,
    );
    report('üst durum "PC: bağlı"', Boolean(connected));
    report(
      'eşleşince üç sekme de açık',
      !(await mobile.locator('#tabSendBtn').isDisabled()) &&
        !(await mobile.locator('#tabLibraryBtn').isDisabled()) &&
        !(await mobile.locator('#tabTransfersBtn').isDisabled()),
    );

    const auth = { authorization: `Bearer ${autoToken}` };

    /* --- 11) Gönder: koleksiyon + çoklu dosya, "Arşive eklendi" ---------- */
    await mobile.waitForFunction(
      (id) => Boolean(document.querySelector(`#collectionSelect option[value="${id}"]`)),
      collectionId,
      { timeout: 15_000 },
    );
    await mobile.selectOption('#collectionSelect', collectionId);
    await mobile.screenshot({ path: resolve(OUT_DIR, 'phone-mobile-send.png') });

    await mobile.setInputFiles('#fileInput', [imagePath, audioPath, videoPath]);
    const threeDone = await waitFor(
      () => mobile.evaluate(() =>
        [...document.querySelectorAll('#uploadList .file-line')]
          .filter((row) => /Arşive eklendi/.test(row.textContent)).length >= 3,
      ),
      120_000,
      400,
    );
    report('çoklu dosya sıralı yüklendi, "Arşive eklendi"', Boolean(threeDone));
    const rowDone = (name) => mobile.evaluate((n) => {
      const row = [...document.querySelectorAll('#uploadList .file-line')]
        .find((r) => r.textContent.includes(n));
      return Boolean(row && /Arşive eklendi/.test(row.textContent));
    }, name);

    /* Kesinti: yalnız parça dosyasında ikinci PUT aborted; HEAD ile sürmeli. */
    const readOffsets = [];
    let putCount = 0;
    const chunkName = `${PREFIX}-parca.bin`;
    await mobile.route('**/phone/upload/*', async (route) => {
      const req = route.request();
      if (req.method() === 'PUT') {
        putCount += 1;
        readOffsets.push(new URL(req.url()).searchParams.get('offset'));
        if (putCount === 2) {
          await route.abort('failed');
          return;
        }
      }
      await route.continue();
    });
    await mobile.setInputFiles('#fileInput', [chunkPath]);
    const chunkDone = await waitFor(() => rowDone(chunkName), 180_000, 500);
    report('parçalı yükleme tamamlandı (kesinti sonrası)', Boolean(chunkDone));
    const resumedOffsets = readOffsets.filter((o) => o === '4194304');
    report(
      'kopmada HEAD ile offset korundu',
      resumedOffsets.length >= 2,
      `PUT offset'leri: ${readOffsets.join(', ')}`,
    );
    await mobile.unroute('**/phone/upload/*');

    const doneIds = await mobile.$$eval('#uploadList [data-open-item]', (els) => els.map((e) => e.dataset.openItem));
    for (const id of doneIds) createdItems.add(id);
    const itemIds = await (async () => {
      const res = await fetch(`${BRIDGE}/phone/library?q=${encodeURIComponent(PREFIX)}&limit=100`, { headers: auth });
      return res.ok ? res.json() : [];
    })();
    for (const item of itemIds) createdItems.add(item.id);
    report('yükleme arşive kaydedildi (library q)', itemIds.length >= 4, `${itemIds.length} kayıt`);
    const colQuery = await fetch(`${BRIDGE}/phone/library?collectionId=${encodeURIComponent(collectionId)}&limit=100`, { headers: auth });
    const colItems = colQuery.ok ? await colQuery.json() : [];
    report('koleksiyonla yükleme arşiv kaydına işlendi',
      colQuery.ok && colItems.length >= 4 && colItems.every((it) => itemIds.some((x) => x.id === it.id)),
      `${colItems.length} kayıt`,
    );
    await waitFor(
      () => mobile.evaluate(() => document.getElementById('pcStatusText')?.textContent === 'PC: bağlı'),
      10_000,
    );
    await mobile.locator('#uploadList').scrollIntoViewIfNeeded();
    await sleep(300);
    await mobile.screenshot({ path: resolve(OUT_DIR, 'phone-mobile-upload.png') });

    /* --- 11b) Format sözleşmesi: "En iyi kalite (otomatik)" varsayılan -- */
    await mobile.route('**/phone/formats?url=*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { id: 'auto', label: 'En iyi kalite (otomatik)', filesize: null },
          { id: '720', label: '720p', filesize: 1234 },
        ]),
      }),
    );
    await mobile.fill('#urlInput', 'https://example.com/video');
    const autoDefault = await waitFor(
      () => mobile.evaluate(() =>
        document.getElementById('formatSelect')?.value === 'auto' &&
        document.getElementById('formatSelect').options.length === 2,
      ),
      10_000,
    );
    report('format listesinde "En iyi kalite (otomatik)" varsayılan', Boolean(autoDefault));
    await mobile.fill('#urlInput', '');
    await mobile.unroute('**/phone/formats?url=*');

    /* --- 11c) Gönder: düz dosya linki (yerel fixture, dış ağ yok) ------- */
    const linkName = `${PREFIX}-link.bin`;
    const linkBytes = Buffer.alloc(256 * 1024, 0x42);
    linkServer = createServer((req, res) => {
      const size = linkBytes.length;
      const head = {
        'content-type': 'application/octet-stream',
        'accept-ranges': 'bytes',
        'content-length': String(size),
      };
      if (req.method === 'HEAD') {
        res.writeHead(200, head);
        res.end();
        return;
      }
      const raw = req.headers.range;
      if (raw && /^bytes=\d*-\d*$/.test(raw)) {
        const [a, b] = raw.slice(6).split('-');
        const start = a === '' ? Math.max(0, size - Number(b)) : Number(a);
        const end = b === '' ? size - 1 : Math.min(Number(b), size - 1);
        const part = linkBytes.subarray(start, end + 1);
        res.writeHead(206, {
          ...head,
          'content-length': String(part.length),
          'content-range': `bytes ${start}-${end}/${size}`,
        });
        res.end(part);
        return;
      }
      res.writeHead(200, head);
      res.end(linkBytes);
    });
    await new Promise((done) => linkServer.listen(0, '127.0.0.1', done));
    const linkUrl = `http://127.0.0.1:${linkServer.address().port}/${linkName}`;
    await mobile.click('#tabSendBtn');
    await mobile.fill('#urlInput', linkUrl);
    const plainNote = await waitFor(
      () => mobile.evaluate(() => document.getElementById('formatNote').textContent.includes('Düz dosya')),
      20_000,
    );
    const sendReady = await mobile.evaluate(() => !document.getElementById('sendBtn').disabled);
    report('link: düz dosya notu ve Gönder hazır', Boolean(plainNote && sendReady));
    await mobile.click('#sendBtn');
    const linkQueued = await waitFor(
      () => mobile.evaluate((n) => [...document.querySelectorAll('#transferList .list-row')].some((r) => r.textContent.includes(n)), linkName),
      20_000,
    );
    const linkDone = await waitFor(
      () => mobile.evaluate((n) => {
        const row = [...document.querySelectorAll('#transferList .list-row')].find((r) => r.textContent.includes(n));
        return Boolean(row && row.textContent.includes('Tamamlandı'));
      }, linkName),
      60_000,
      500,
    );
    report('link PC kuyruğuna gönderildi', Boolean(linkQueued));
    report('link indirmesi PC\'de tamamlandı', Boolean(linkDone));

    /* --- 12) Kütüphane: arama, tür/kategori/koleksiyon, küçük resim ----- */
    const tileCount = () => mobile.$$eval('#libraryGrid .tile:not(.skeleton)', (els) => els.length);
    const tileLabels = () => mobile.$$eval('#libraryGrid .tile:not(.skeleton)', (els) => els.map((e) => e.getAttribute('aria-label') || ''));
    await mobile.click('#tabLibraryBtn');
    await mobile.waitForSelector('#panelLibrary:not(.hidden)');
    await mobile.fill('#libSearch', PREFIX);
    const searchLoaded = await waitFor(async () => {
      const labels = await tileLabels();
      return labels.length >= 4 && labels.every((label) => label.includes(PREFIX));
    }, 20_000);
    report('kütüphane araması sonuç verdi', Boolean(searchLoaded), `${PREFIX}`);

    await mobile.click('#typeChips button[data-type="image"]');
    const imageOnly = await waitFor(async () => {
      const labels = await tileLabels();
      return labels.length >= 1 && labels.every((l) => l.includes('Görsel'));
    }, 10_000);
    report('tür filtresi: Görsel', Boolean(imageOnly), `${await tileCount()} kutu`);
    await mobile.click('#typeChips button[data-type="audio"]');
    const audioOnly = await waitFor(async () => {
      const labels = await tileLabels();
      return labels.length >= 1 && labels.every((l) => l.includes('Ses'));
    }, 10_000);
    report('tür filtresi: Ses', Boolean(audioOnly), `${await tileCount()} kutu`);
    await mobile.click('#typeChips button[data-type="video"]');
    const videoOnly = await waitFor(async () => {
      const labels = await tileLabels();
      return labels.length >= 1 && labels.every((l) => l.includes('Video'));
    }, 10_000);
    report('tür filtresi: Video', Boolean(videoOnly), `${await tileCount()} kutu`);
    await mobile.click('#typeChips button[data-type=""]');

    const colChip = mobile.locator('#collectionChips .chip', { hasText: collectionName }).first();
    const hasColChip = await colChip.isVisible().catch(() => false);
    if (hasColChip) await colChip.click();
    const colTiles = await waitFor(async () => (await tileCount()) >= 4, 10_000);
    report('koleksiyon çipi kütüphaneyi süzdü', Boolean(hasColChip && colTiles), hasColChip ? `${await tileCount()} kutu` : 'çip yok');
    if (hasColChip) await colChip.click();

    const categoryChips = await mobile.$$('#categoryChips .chip');
    if (categoryChips.length > 1) {
      await categoryChips[1].click();
      const catPressed = await categoryChips[1].evaluate((el) => el.getAttribute('aria-pressed') === 'true');
      await sleep(800);
      report('kategori çipi seçildi', catPressed, `${categoryChips.length - 1} kategori`);
      await mobile.locator('#categoryChips .chip', { hasText: 'Tüm kategoriler' }).first().click();
    } else {
      report('kategori çipleri', true, 'kategori yok (boş bölüm çizilmez)');
    }

    const imageTile = mobile.locator('#libraryGrid .tile', { hasText: `${PREFIX}-gorsel` }).first();
    const audioTile = mobile.locator('#libraryGrid .tile', { hasText: `${PREFIX}-ses` }).first();
    const videoTile = mobile.locator('#libraryGrid .tile', { hasText: `${PREFIX}-video` }).first();
    const imageThumb = await waitFor(
      () => imageTile.locator('.thumb img').evaluate((img) => img.complete && img.naturalWidth > 0).catch(() => false),
      15_000,
    );
    report('görsel kapağı yüklendi', Boolean(imageThumb));
    await sleep(1000);
    const audioPlaceholder = await waitFor(() => audioTile.locator('.thumb img').count().then((n) => n === 0), 10_000);
    report('404 küçük resimde yer tutucu çizildi', Boolean(audioPlaceholder));
    await mobile.screenshot({ path: resolve(OUT_DIR, 'phone-mobile-library-light.png') });

    /* --- 13) Detay: görsel, ses, video + Range --------------------------- */
    await imageTile.click();
    await mobile.waitForSelector('#detail:not(.hidden)');
    const imageOpen = await waitFor(
      () => mobile.locator('#detailBody img').evaluate((img) => img.complete && img.naturalWidth > 0).catch(() => false),
      15_000,
    );
    const focusBack = await mobile.evaluate(() => document.activeElement?.id === 'detailBack');
    report('görsel detayı açıldı ve odak geri düğmesinde', Boolean(imageOpen && focusBack));
    const downloadHref = await mobile.locator('#detailBody a.btn').getAttribute('href').catch(() => '');
    report('detayda "Telefona indir" bağlantısı var', String(downloadHref).includes('token='), String(downloadHref).slice(0, 80));
    await mobile.screenshot({ path: resolve(OUT_DIR, 'phone-mobile-detail-image.png') });
    await mobile.keyboard.press('Escape');
    await mobile.waitForSelector('#detail.hidden', { state: 'attached' });
    const focusRestored = await mobile.evaluate(() => Boolean(document.activeElement?.dataset?.itemId));
    report('Escape detayı kapattı, odak kutuya döndü', focusRestored);

    await audioTile.click();
    await mobile.waitForSelector('#detailBody audio');
    const audioSrc = await mobile.locator('#detailBody audio').getAttribute('src');
    const audioRange = await mobile.evaluate(async (src) => {
      const res = await fetch(src, { headers: { range: 'bytes=0-9' } });
      return { status: res.status, range: res.headers.get('content-range'), len: (await res.arrayBuffer()).byteLength };
    }, audioSrc);
    report(
      'ses oynatıcı streamUrl + token kullanıyor',
      String(audioSrc).includes('/phone/media/') && String(audioSrc).includes('token='),
      String(audioSrc).slice(0, 80),
    );
    report(
      'medya Range 206 (başlıksız token sorgusu)',
      audioRange.status === 206 && audioRange.len === 10 && String(audioRange.range || '').startsWith('bytes 0-9/'),
      `HTTP ${audioRange.status} · ${audioRange.len} bayt`,
    );
    await mobile.screenshot({ path: resolve(OUT_DIR, 'phone-mobile-detail-audio.png') });
    await mobile.click('#detailBack');

    await videoTile.click();
    await mobile.waitForSelector('#detailBody video');
    const videoSrc = await mobile.locator('#detailBody video').getAttribute('src');
    const videoReady = await waitFor(
      () => mobile.locator('#detailBody video').evaluate((v) => v.readyState >= 1).catch(() => false),
      12_000,
    );
    const videoRange = await mobile.evaluate(async (src) => {
      const res = await fetch(src, { headers: { range: 'bytes=0-9' } });
      return { status: res.status, len: (await res.arrayBuffer()).byteLength };
    }, videoSrc);
    report('video oynatıcı meta veriyi yükledi', Boolean(videoReady), `readyState`);
    report('video Range 206', videoRange.status === 206 && videoRange.len === 10, `HTTP ${videoRange.status}`);
    await mobile.screenshot({ path: resolve(OUT_DIR, 'phone-mobile-detail-video.png') });
    await mobile.click('#detailBack');

    /* --- 14) Transferler: filtreler + telefona indirme ------------------- */
    await mobile.click('#tabTransfersBtn');
    await mobile.waitForSelector('#panelTransfers:not(.hidden)');
    await waitFor(() => mobile.evaluate(() => document.querySelectorAll('#transferList .list-row').length > 0), 15_000);
    const chipsVisible = await mobile.$$eval('#transferChips .chip', (els) => els.length === 3);
    report('transfer filtre çipleri (Tümü/Süren/Tamamlanan)', chipsVisible);

    await mobile.click('#transferChips button[data-filter="completed"]');
    await sleep(500);
    const completedRows = await mobile.$$eval('#transferList .list-row', (rows) => ({
      count: rows.length,
      allDone: rows.every((r) => r.textContent.includes('Tamamlandı')),
    }));
    report('Tamamlanan filtresi yalnız tamamlananları gösterdi', completedRows.count > 0 && completedRows.allDone, `${completedRows.count} satır`);

    const ourRow = mobile.locator('#transferList .list-row', { hasText: PREFIX }).first();
    const ourDownload = ourRow.locator('a.btn', { hasText: 'Telefona indir' }).first();
    let downloaded = null;
    try {
      const [dl] = await Promise.all([
        mobile.waitForEvent('download', { timeout: 20_000 }),
        ourDownload.click(),
      ]);
      downloaded = dl.suggestedFilename();
      await dl.cancel().catch(() => null);
    } catch {
      /* indirme olayı gelmedi */
    }
    report('tamamlanan transfer telefona indirildi', Boolean(downloaded), downloaded || 'indirme yok');

    await mobile.click('#transferChips button[data-filter="active"]');
    await sleep(500);
    const activeRows = await mobile.$$eval('#transferList .list-row', (rows) => rows.every((r) => !r.textContent.includes('Tamamlandı')));
    const activeEmpty = await mobile.locator('#transferEmpty').isVisible().catch(() => false);
    report('Süren filtresi tamamlananları gizledi', activeRows, activeEmpty ? 'boş durum' : 'süren satırlar');
    await mobile.click('#transferChips button[data-filter="all"]');
    await mobile.screenshot({ path: resolve(OUT_DIR, 'phone-mobile-transfers.png') });

    /* --- 15) Bağlantı bandı + 5 sn'lik yeniden deneme ------------------- */
    await mobile.click('#tabSendBtn');
    await ctx.setOffline(true);
    const bandShown = await waitFor(
      () => mobile.evaluate(() => !document.getElementById('offline').classList.contains('hidden')),
      12_000,
    );
    const offlineDisabled = await mobile.evaluate(() =>
      document.getElementById('filePick').disabled && document.getElementById('libSearch').disabled,
    );
    const statusOffline = await mobile.evaluate(() => document.getElementById('pcStatusText').textContent);
    report('çevrimdışı bandı çıktı', Boolean(bandShown), statusOffline);
    report('çevrimdışıyken eylemler pasif', offlineDisabled);
    await mobile.screenshot({ path: resolve(OUT_DIR, 'phone-mobile-offline.png') });

    await ctx.setOffline(false);
    const bandGone = await waitFor(
      () => mobile.evaluate(() => document.getElementById('offline').classList.contains('hidden')),
      14_000,
      500,
    );
    const statusOnline = await mobile.evaluate(() => document.getElementById('pcStatusText').textContent);
    report('bağlantı 5 sn içinde geri geldi', Boolean(bandGone) && statusOnline === 'PC: bağlı', statusOnline);

    /* --- 16) 360px taşma, tema, dokunma hedefleri ----------------------- */
    const tabs = [
      ['tabSendBtn', 'phone-mobile-send.png'],
      ['tabLibraryBtn', 'phone-mobile-library-light.png'],
      ['tabTransfersBtn', 'phone-mobile-transfers.png'],
    ];
    let overflowOk = true;
    const overflowDetails = [];
    for (const [tab, shot] of tabs) {
      await mobile.click(`#${tab}`);
      await sleep(400);
      const m = await mobile.evaluate(() => ({
        win: window.innerWidth,
        doc: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
      }));
      const ok = m.doc <= m.win && m.body <= m.win;
      overflowOk = overflowOk && ok;
      overflowDetails.push(`${tab}:${m.doc}/${m.win}`);
      if (shot) await mobile.screenshot({ path: resolve(OUT_DIR, shot) });
    }
    report('360px yatay taşma 0', overflowOk, overflowDetails.join(' '));

    const smallTargets = await mobile.evaluate(() =>
      [...document.querySelectorAll('#shell button, #shell a.btn, #shell input:not(.sr-only), #shell select')]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.height < 44;
        })
        .map((el) => (el.id || el.textContent || el.tagName).trim().slice(0, 24)),
    );
    report('dokunma hedefleri ≥44px', smallTargets.length === 0, smallTargets.join(', ') || 'hepsi uygun');

    const labelled = await mobile.evaluate(() =>
      ['urlInput', 'libSearch', 'collectionSelect', 'pairCode', 'pairName']
        .filter((id) => document.getElementById(id).labels?.length === 1).length === 5,
    );
    const liveRegions = await mobile.evaluate(() =>
      Boolean(document.getElementById('live')?.getAttribute('aria-live')) &&
      Boolean(document.getElementById('pcStatus')?.getAttribute('aria-live')),
    );
    report('etiketler ve aria-live bölgeleri bağlı', labelled && liveRegions);

    await mobile.emulateMedia({ colorScheme: 'light' });
    await mobile.click('#tabLibraryBtn');
    await sleep(400);
    const lightColors = await mobile.evaluate(() => {
      const s = getComputedStyle(document.body);
      return { bg: s.backgroundColor, fg: s.color };
    });
    await mobile.screenshot({ path: resolve(OUT_DIR, 'phone-mobile-library-light.png') });
    await mobile.emulateMedia({ colorScheme: 'dark' });
    await sleep(400);
    const darkColors = await mobile.evaluate(() => {
      const s = getComputedStyle(document.body);
      return { bg: s.backgroundColor, fg: s.color };
    });
    await mobile.screenshot({ path: resolve(OUT_DIR, 'phone-mobile-library-dark.png') });
    const lightContrast = contrast(lightColors.fg, lightColors.bg);
    const darkContrast = contrast(darkColors.fg, darkColors.bg);
    report(
      'açık/koyu tema ve metin kontrastı',
      lightColors.bg !== darkColors.bg && lightContrast >= 7 && darkContrast >= 7,
      `açık ${lightContrast.toFixed(1)}:1 · koyu ${darkContrast.toFixed(1)}:1`,
    );

    /* Detayda da taşma yok. */
    await mobile.emulateMedia({ colorScheme: 'light' });
    await imageTile.click();
    await mobile.waitForSelector('#detail:not(.hidden)');
    await sleep(400);
    const detailOverflow = await mobile.evaluate(() => ({
      win: window.innerWidth,
      doc: document.documentElement.scrollWidth,
    }));
    report('detayda yatay taşma 0', detailOverflow.doc <= detailOverflow.win, `${detailOverflow.doc}/${detailOverflow.win}`);
    await mobile.click('#detailBack');

    /* --- 17) Sonsuz kaydırma: ikinci sayfa ------------------------------ */
    await mobile.fill('#libSearch', '');
    await sleep(900);
    const allRes = await fetch(`${BRIDGE}/phone/library?limit=100`, { headers: auth });
    const allCount = allRes.ok ? (await allRes.json()).length : 0;
    let firstPage = await tileCount();
    if (allCount <= 24) {
      for (let i = 0; i < 26; i++) {
        const fd = new FormData();
        fd.append('file', new Blob([`sayfa ${i} ${STAMP}`]), `${PREFIX}-sayfa-${String(i).padStart(2, '0')}.bin`);
        await fetch(`${BRIDGE}/phone/upload`, { method: 'POST', headers: auth, body: fd });
      }
      await mobile.click('#typeChips button[data-type=""]');
      await waitFor(async () => (await tileCount()) >= 24, 20_000);
      firstPage = await tileCount();
    } else {
      await waitFor(async () => (await tileCount()) >= 24, 10_000);
      firstPage = await tileCount();
    }
    const moreVisible = await mobile.locator('#libraryMore').isVisible().catch(() => false);
    let pagination = false;
    let pageAfter = firstPage;
    if (moreVisible) {
      await mobile.locator('#libraryMore').scrollIntoViewIfNeeded();
      pagination = Boolean(await waitFor(async () => (await tileCount()) > firstPage, 20_000));
      pageAfter = await tileCount();
    }
    report('sonsuz kaydırma sonraki sayfayı yükledi', pagination, `${firstPage} → ${pageAfter}`);

    /* --- 18) Cihaz iptali: sayfa yeniden eşleşmeye döner ---------------- */
    if (autoDevice) await invoke('phone_access_revoke', { deviceId: autoDevice });
    const pairingBack = await waitFor(
      () => mobile.evaluate(() => !document.getElementById('pairing').classList.contains('hidden')),
      12_000,
      500,
    );
    const lockedAgain = await mobile.evaluate(() =>
      document.getElementById('tabSendBtn').disabled &&
      document.getElementById('tabLibraryBtn').disabled &&
      document.getElementById('tabTransfersBtn').disabled,
    );
    report('cihaz iptalinde sayfa eşleşmeye döndü, sekmeler kilitli', Boolean(pairingBack && lockedAgain));
  } finally {
    await cleanup();
  }

  ensureOutDir();
  writeFileSync(
    resolve(OUT_DIR, 'phone-access-ui-probe.json'),
    JSON.stringify({
      synthetic: false,
      capturedAt: new Date().toISOString(),
      appUrl: page.url(),
      mobile: { base: BRIDGE, viewport: VIEW, prefix: PREFIX, collection: collectionName, results },
      results,
    }, null, 2),
    'utf8',
  );

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} geçti`);
  return endProbe(failed === 0 ? 0 : 1);
};

function contrast(fg, bg) {
  const parse = (value) => {
    const m = String(value).match(/rgba?\(([^)]+)\)/);
    if (!m) return [0, 0, 0];
    return m[1].split(',').slice(0, 3).map((n) => Number(n.trim()));
  };
  const lum = ([r, g, b]) => {
    const f = (c) => {
      const x = c / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const a = lum(parse(fg));
  const b = lum(parse(bg));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

await main();
