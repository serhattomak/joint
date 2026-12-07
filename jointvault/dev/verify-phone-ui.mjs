/*
 * Telefon erişimi ARAYÜZ sondası — üretim kodu DEĞİL.
 *
 * NE KANITLAR:
 *   1. Ayarlar → Telefon erişimi bölümü kapalıyken açıklama + anahtar + uyarı çizer.
 *   2. Anahtar açılınca QR, adres, 8 haneli kod ve geri sayım gerçek uygulamada görünür.
 *   3. Eşleşen cihaz listede adıyla görünür; iptal onay ister ve cihaz listeden düşer.
 *   4. Telefon yüklemesi İndirme Yöneticisi'nde "Telefon · <cihaz>" kaynağıyla görünür.
 *   5. Telefon erişimi açıkken pencere kapatma (close_behavior=quit olsa bile) gizler.
 *
 *   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"
 *   npx tauri dev
 *   node dev/verify-phone-ui.mjs
 */
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { OUT_DIR, endProbe, ensureOutDir, findAppPage, waitForCdp } from './lib/browser.mjs';

const CDP = process.env.JV_CDP ?? 'http://127.0.0.1:9222';
const BRIDGE = 'http://127.0.0.1:48120';
const DEVICE_NAME = 'verify-phone-ui';
const FILE_NAME = 'verify-phone-ui.txt';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

  const downloadDir = await invoke('get_download_dir');
  if (!downloadDir.ok) {
    console.error('İndirme klasörü okunamadı.');
    return endProbe(1);
  }

  /* --- 1) Ayarlar → Telefon erişimi, kapalı durum ----------------------- */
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

  /* --- 2) Aç: QR + URL + kod + geri sayım -------------------------------- */
  await toggle.click();
  await sleep(1500);
  report('anahtar açık duruma geçti', (await toggle.getAttribute('aria-checked')) === 'true');

  const pair = await invoke('phone_access_pair_info');
  if (!pair.ok) {
    report('eşleşme bilgisi alındı', false, String(pair.error).slice(0, 120));
    return endProbe(1);
  }
  const pairInfo = pair.value;

  const qr = page.getByRole('img', { name: 'Eşleşme QR kodu' });
  const qrSrc = (await qr.getAttribute('src').catch(() => '')) ?? '';
  report('QR görseli çizildi', await qr.isVisible().catch(() => false));
  report('QR güvenli data: adresinden geldi', qrSrc.startsWith('data:image/svg+xml'));
  report(
    'eşleşme adresi görünür',
    await page.getByText(pairInfo.url).first().isVisible().catch(() => false),
  );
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

  /* --- 3) Test cihazı eşleştir, listede gör, iptal et -------------------- */
  const pairRes = await fetch(`${BRIDGE}/phone/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: pairInfo.code, deviceName: DEVICE_NAME }),
  });
  const paired = pairRes.ok ? await pairRes.json() : null;
  report('test cihazı eşleşti', pairRes.ok && Boolean(paired?.token), `HTTP ${pairRes.status}`);

  await page.getByRole('button', { name: 'Yenile' }).click();
  await sleep(1200);
  report(
    'cihaz listede görünüyor',
    await page.getByText(DEVICE_NAME, { exact: true }).first().isVisible().catch(() => false),
  );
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
    JSON.stringify({ synthetic: false, capturedAt: new Date().toISOString(), pair: pairInfo.url, results }, null, 2),
    'utf8',
  );

  /* --- 4) Telefon yüklemesi → İndirme Yöneticisi kaynak etiketi ---------- */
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

  /* --- 5) İptal onay akışı ---------------------------------------------- */
  await page.getByRole('button', { name: 'Ayarlar' }).first().click();
  await sleep(800);
  await page.getByRole('button', { name: 'Telefon erişimi' }).first().click();
  await sleep(1200);
  await page.getByRole('button', { name: 'İptal', exact: true }).first().click();
  await sleep(400);
  report(
    'iptal onay ister',
    await page.getByText('Erişim iptal edilsin mi?').first().isVisible().catch(() => false),
  );
  await page.getByRole('button', { name: 'İptal et' }).click();
  await sleep(1000);
  report(
    'cihaz iptalden sonra listeden düştü',
    !(await page.getByText(DEVICE_NAME, { exact: true }).first().isVisible().catch(() => false)),
  );

  /* --- 6) Kapat: erişim kapalı ------------------------------------------ */
  await toggle.click();
  await sleep(1000);
  report('anahtar kapandı', (await toggle.getAttribute('aria-checked')) === 'false');
  report(
    'kapalıyken eşleşme bölümü kalktı',
    !(await page.getByText('Eşleşme kodu').isVisible().catch(() => false)),
  );

  /* --- 7) Test verisini temizle ----------------------------------------- */
  const del = await invoke('plugin:sql|execute', {
    db: 'sqlite:jointvault.db',
    query: `DELETE FROM downloads WHERE source = 'telefon:${DEVICE_NAME}'`,
    values: [],
  });
  report('test indirme kaydı silindi', del.ok, del.ok ? '' : String(del.error).slice(0, 120));

  const uploadedPath = join(downloadDir.value, 'Telefon', uploadedName);
  let fileRemoved = true;
  if (existsSync(uploadedPath)) {
    try {
      rmSync(uploadedPath);
    } catch {
      fileRemoved = false;
    }
  }
  report('test dosyası diskten silindi', fileRemoved, uploadedPath);

  const leftovers = await invoke('phone_access_devices');
  if (leftovers.ok) {
    for (const device of leftovers.value) {
      await invoke('phone_access_revoke', { deviceId: device.id });
    }
  }
  const devicesAfter = await invoke('phone_access_devices');
  report('cihaz listesi temiz', devicesAfter.ok && devicesAfter.value.length === 0);

  /*
   * --- 8) Pencere davranışı: erişim açıkken kapatma tepsiye gizler -------
   * Bu adım EN SONDA: pencere gizlenir ve show izni (bilerek) yoktur.
   * Gizliyken Tauri komutları çalışmaya devam eder; ayar geri alınabilir.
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
  const finalStatus = await invoke('phone_access_status');
  report('erişim kapalı bırakıldı', finalStatus.ok && finalStatus.value.enabled === false);

  writeFileSync(
    resolve(OUT_DIR, 'phone-access-ui-probe.json'),
    JSON.stringify({ synthetic: false, capturedAt: new Date().toISOString(), appUrl: page.url(), results }, null, 2),
    'utf8',
  );

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} geçti`);
  return endProbe(failed === 0 ? 0 : 1);
};

await main();
